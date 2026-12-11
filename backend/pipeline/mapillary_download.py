"""Downloads the Mapillary images of Treviso (step 1 of the pipeline).

Three phases, all resumable (if you interrupt with Ctrl+C, run it again and it picks up where it was):
(The commands below must be run from the backend/ folder.)

  fetch     queries the Mapillary Graph API tile by tile and saves the metadata
            (id, coordinates, date, direction) in data/pipeline.db
  sample    keeps at most one image per cell of N metres (the most recent,
            non-panoramic one), so as not to send the AIs hundreds of near-identical photos
  download  downloads the selected images to data/images/<id>.jpg
  --boundary confine.geojson  (fetch, sample, run) limits the work to the municipality's polygon:
            skips the tiles that do not touch it and does not select photos outside the boundary
  positions downloads the position and direction recomputed by Mapillary (more precise than the
            original GPS) for the analysed images: run it before osm_matching

Examples:
  python pipeline/mapillary_download.py run                 # everything, on Treviso
  python pipeline/mapillary_download.py fetch --bbox 12.236,45.662,12.250,45.672
  python pipeline/mapillary_download.py sample --cell 15 --since 2019-01-01
  python pipeline/mapillary_download.py download --limit 100
  python pipeline/mapillary_download.py stats
  python pipeline/mapillary_download.py positions
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import IMAGES_DIR, ROOT, connect, nearest_first, require_env  # noqa: E402

GRAPH_URL = "https://graph.mapillary.com"

# Rectangle containing the Municipality of Treviso (minlon, minlat, maxlon, maxlat).
# It includes a bit of the neighbouring municipalities: it can be clipped to the boundary with PostGIS.
TREVISO_BBOX = (12.17, 45.62, 12.31, 45.72)

TILE_DEG = 0.01          # initial tile ~0.8 x 1.1 km
MIN_TILE_DEG = 0.0005    # below this size it is not split any further (~40-55 m)
PAGE_LIMIT = 2000        # maximum results per Graph API call

SEARCH_FIELDS = ("id,geometry,captured_at,compass_angle,is_pano,sequence,thumb_1024_url,"
                 "computed_geometry,computed_compass_angle")
POSITION_FIELDS = "id,computed_geometry,computed_compass_angle"
POSITION_BATCH = 50  # ids per call to /images?image_ids=...


# http

def api_get(path: str, params: dict, token: str, retries: int = 4) -> dict:
    """GET on the Graph API with retry/backoff. The token goes in the header, not in the URL."""
    url = f"{GRAPH_URL}/{path}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(url, headers={"Authorization": f"OAuth {token}"})
    for attempt in range(retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.load(resp)
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")[:300]
            if e.code in (401, 403):
                raise SystemExit(f"Mapillary rejected the token ({e.code}): {body}")
            if e.code in (429, 500, 502, 503, 504) and attempt < retries:
                time.sleep(2 ** attempt * 2)
                continue
            raise RuntimeError(f"HTTP {e.code} on {path}: {body}") from e
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt < retries:
                time.sleep(2 ** attempt * 2)
                continue
            raise RuntimeError(f"Network error on {path}: {e}") from e
    raise RuntimeError("unreachable")


# municipal boundary (GeoJSON Polygon/MultiPolygon, also inside Feature/FeatureCollection)

class Boundary:
    """Municipal boundary with a horizontal strip index: each polygon edge lives in the
    strips it crosses, so the point-in-polygon test looks at a few dozen edges instead
    of thousands (full-resolution OSM boundaries reach ~5,000 vertices and a large city
    has hundreds of thousands of photos). Even-odd rule: handles holes and exclaves."""

    N_BANDS = 512

    def __init__(self, path: str):
        g = json.loads(Path(path).read_text(encoding="utf-8"))
        rings: list[list[tuple[float, float]]] = []

        def collect(obj):
            t = obj.get("type")
            if t == "FeatureCollection":
                for f in obj["features"]:
                    collect(f)
            elif t == "Feature":
                collect(obj["geometry"])
            elif t == "Polygon":
                rings.extend(obj["coordinates"])
            elif t == "MultiPolygon":
                for poly in obj["coordinates"]:
                    rings.extend(poly)

        collect(g)
        if not rings:
            raise SystemExit(f"No polygon in {path}")
        self.path = path
        self.edges = []
        for ring in rings:
            pts = [(float(v[0]), float(v[1])) for v in ring]
            if pts[0] != pts[-1]:
                pts.append(pts[0])
            self.edges += [(x1, y1, x2, y2) for (x1, y1), (x2, y2) in zip(pts, pts[1:])
                           if (x1, y1) != (x2, y2)]
        xs = [c for e in self.edges for c in (e[0], e[2])]
        ys = [c for e in self.edges for c in (e[1], e[3])]
        self.minx, self.maxx, self.miny, self.maxy = min(xs), max(xs), min(ys), max(ys)
        self.band_h = (self.maxy - self.miny) / self.N_BANDS or 1e-9
        self.bands: list[list[tuple]] = [[] for _ in range(self.N_BANDS)]
        for e in self.edges:
            for b in range(self._band(min(e[1], e[3])), self._band(max(e[1], e[3])) + 1):
                self.bands[b].append(e)

    def _band(self, y: float) -> int:
        return min(self.N_BANDS - 1, max(0, int((y - self.miny) / self.band_h)))

    def contains(self, x: float, y: float) -> bool:
        if not (self.minx <= x <= self.maxx and self.miny <= y <= self.maxy):
            return False
        inside = False
        for x1, y1, x2, y2 in self.bands[self._band(y)]:
            if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
                inside = not inside
        return inside

    def touches(self, rect) -> bool:
        """Does the rectangle (minx, miny, maxx, maxy) touch the municipality? True if one of its corners is
        inside or if a boundary edge crosses it (also covers a municipality entirely inside it)."""
        minx, miny, maxx, maxy = rect
        if maxx < self.minx or minx > self.maxx or maxy < self.miny or miny > self.maxy:
            return False
        if any(self.contains(x, y) for x, y in ((minx, miny), (maxx, miny), (minx, maxy), (maxx, maxy))):
            return True
        seen = set()
        for b in range(self._band(miny), self._band(maxy) + 1):
            for e in self.bands[b]:
                if e in seen:
                    continue
                seen.add(e)
                if (max(e[0], e[2]) >= minx and min(e[0], e[2]) <= maxx and
                        max(e[1], e[3]) >= miny and min(e[1], e[3]) <= maxy and
                        _segment_hits_rect((e[0], e[1]), (e[2], e[3]), rect)):
                    return True
        return False


def load_boundary(path: str | None) -> Boundary | None:
    return Boundary(path) if path else None


def _segment_hits_rect(a, b, rect) -> bool:
    """Liang-Barsky: does segment a-b cross the rectangle?"""
    minx, miny, maxx, maxy = rect
    t0, t1 = 0.0, 1.0
    dx, dy = b[0] - a[0], b[1] - a[1]
    for p, q in ((-dx, a[0] - minx), (dx, maxx - a[0]), (-dy, a[1] - miny), (dy, maxy - a[1])):
        if p == 0:
            if q < 0:
                return False
        else:
            t = q / p
            if p < 0:
                t0 = max(t0, t)
            else:
                t1 = min(t1, t)
            if t0 > t1:
                return False
    return True


# fetch

def tile_key(b: tuple[float, float, float, float]) -> str:
    return ",".join(f"{v:.6f}" for v in b)


def split_bbox(bbox, step):
    minx, miny, maxx, maxy = bbox
    x = minx
    while x < maxx - 1e-12:
        y = miny
        while y < maxy - 1e-12:
            yield (x, y, min(x + step, maxx), min(y + step, maxy))
            y += step
        x += step


def quarter(b):
    minx, miny, maxx, maxy = b
    mx, my = (minx + maxx) / 2, (miny + maxy) / 2
    return [(minx, miny, mx, my), (mx, miny, maxx, my),
            (minx, my, mx, maxy), (mx, my, maxx, maxy)]


def save_images(conn, items: list[dict]) -> None:
    rows = []
    for it in items:
        coords = (it.get("geometry") or {}).get("coordinates")
        if not coords:
            continue
        seq = it.get("sequence")
        if isinstance(seq, dict):
            seq = seq.get("id")
        ccoords = (it.get("computed_geometry") or {}).get("coordinates") or (None, None)
        rows.append((
            str(it["id"]), coords[0], coords[1], it.get("captured_at"),
            it.get("compass_angle"), 1 if it.get("is_pano") else 0,
            seq, it.get("thumb_1024_url"), ccoords[0], ccoords[1], it.get("computed_compass_angle"),
        ))
    # Upsert: updates metadata and URL but does not touch the selection/download state.
    conn.executemany(
        """INSERT INTO images (id, lon, lat, captured_at, compass_angle, is_pano, sequence_id, thumb_url,
                               computed_lon, computed_lat, computed_compass_angle)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET thumb_url = excluded.thumb_url,
               computed_lon = excluded.computed_lon, computed_lat = excluded.computed_lat,
               computed_compass_angle = excluded.computed_compass_angle""",
        rows,
    )


def cmd_fetch(args, token: str) -> None:
    conn = connect()
    done = {r[0] for r in conn.execute("SELECT tile_key FROM fetched_tiles")}
    queue = list(split_bbox(args.bbox, TILE_DEG))
    boundary = load_boundary(args.boundary)
    if boundary:
        n0 = len(queue)
        queue = [t for t in queue if boundary.touches(t)]
        print(f"Boundary {args.boundary}: {n0 - len(queue)} of {n0} tiles outside the municipality, skipped")
    total_new = 0
    processed = 0
    print(f"Fetching metadata on bbox {args.bbox}: {len(queue)} initial tiles")

    while queue:
        tile = queue.pop()
        key = tile_key(tile)
        if key in done:
            continue
        size = tile[2] - tile[0]
        try:
            data = api_get("images", {
                "bbox": key, "fields": SEARCH_FIELDS, "limit": PAGE_LIMIT,
            }, token).get("data", [])
        except RuntimeError as e:
            # Very dense tiles sometimes time out on Mapillary's side: split them.
            if size > MIN_TILE_DEG:
                queue.extend(quarter(tile))
                continue
            print(f"  ! tile {key} skipped: {e}")
            continue

        if len(data) >= PAGE_LIMIT and size > MIN_TILE_DEG:
            # Truncated results: split into 4 and retry at a finer level.
            queue.extend(quarter(tile))
            continue

        before = conn.total_changes
        save_images(conn, data)
        total_new += conn.total_changes - before
        conn.execute("INSERT OR REPLACE INTO fetched_tiles VALUES (?, ?)", (key, len(data)))
        conn.commit()
        done.add(key)
        processed += 1
        if processed % 10 == 0:
            n = conn.execute("SELECT COUNT(*) FROM images").fetchone()[0]
            print(f"  {processed} tiles completed, {len(queue)} queued, {n} images in DB")

    n = conn.execute("SELECT COUNT(*) FROM images").fetchone()[0]
    print(f"Fetch completed: {n} total images in DB")


# sample

def cmd_sample(args) -> None:
    """One image per grid cell of `cell` metres: prefers non-pano and more recent ones."""
    conn = connect()
    minx, miny, maxx, maxy = args.bbox
    lat0 = (miny + maxy) / 2
    m_per_deg_lat = 110_540.0
    m_per_deg_lon = 111_320.0 * math.cos(math.radians(lat0))

    since_ms = None
    if args.since:
        since_ms = int(datetime.strptime(args.since, "%Y-%m-%d")
                       .replace(tzinfo=timezone.utc).timestamp() * 1000)

    area = "lon BETWEEN ? AND ? AND lat BETWEEN ? AND ?"
    params = [minx, maxx, miny, maxy]
    n_area = conn.execute(f"SELECT COUNT(*) FROM images WHERE {area}", params).fetchone()[0]

    # Rows read one at a time (no fetchall) and pano/date filters done by SQLite: with almost
    # a million photos (Padova) loading them all into RAM froze a 2 GB Orange Pi.
    where = area
    if not args.include_pano:
        where += " AND is_pano = 0"
    if since_ms:
        where += " AND captured_at >= ?"
        params.append(since_ms)
    cur = conn.cursor()
    cur.row_factory = None  # plain tuples: much less memory than sqlite3.Row
    cur.execute(f"SELECT id, lon, lat, captured_at, is_pano FROM images WHERE {where}", params)

    boundary = load_boundary(args.boundary)
    best: dict[tuple[int, int], tuple] = {}
    outside = 0
    for image_id, lon, lat, captured_at, is_pano in cur:
        if boundary and not boundary.contains(lon, lat):
            outside += 1
            continue
        cx = int((lon - minx) * m_per_deg_lon // args.cell)
        cy = int((lat - miny) * m_per_deg_lat // args.cell)
        score = (0 if is_pano else 1, captured_at or 0)
        old = best.get((cx, cy))
        if old is None or score > old[0]:
            best[(cx, cy)] = (score, image_id)

    selected = [(v[1],) for v in best.values()]
    best.clear()
    # Only the selected rows are reset (not all of them): fewer disk writes.
    conn.execute("UPDATE images SET selected = 0 WHERE selected = 1")
    conn.executemany("UPDATE images SET selected = 1 WHERE id = ?", selected)
    conn.commit()
    print(f"Sampling: {n_area} images in the area -> {len(selected)} selected "
          f"(cell {args.cell} m{', from ' + args.since if args.since else ''}"
          f"{f', {outside} outside the boundary discarded' if boundary else ''}"
          f"{', pano included' if args.include_pano else ', pano excluded'})")


# download

def refresh_thumb_url(image_id: str, field: str, token: str) -> str | None:
    data = api_get(image_id, {"fields": field}, token)
    return data.get(field)


def download_one(image_id: str, url: str | None, field: str, token: str) -> tuple[str, str | None, str | None]:
    """Returns (id, file_path, error). Runs in the threads: no DB access here."""
    dest = IMAGES_DIR / f"{image_id}.jpg"
    if dest.exists() and dest.stat().st_size > 0:
        return image_id, str(dest), None
    tmp = dest.with_suffix(".part")
    for attempt in range(3):
        try:
            if not url or attempt > 0:
                url = refresh_thumb_url(image_id, field, token)  # signed URLs expire
            if not url:
                return image_id, None, "no URL available"
            with urllib.request.urlopen(url, timeout=60) as resp, open(tmp, "wb") as f:
                while chunk := resp.read(65536):
                    f.write(chunk)
            tmp.replace(dest)
            return image_id, str(dest), None
        except Exception as e:  # noqa: BLE001 - any error -> retry and then 'failed'
            err = str(e)
            time.sleep(1 + attempt * 2)
    tmp.unlink(missing_ok=True)
    return image_id, None, err


def cmd_download(args, token: str) -> None:
    conn = connect()
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    field = f"thumb_{args.size}_url"
    status_filter = "('pending','failed')" if args.retry_failed else "('pending')"
    q = (f"SELECT id, thumb_url FROM images WHERE selected = 1 "
         f"AND download_status IN {status_filter} ORDER BY {nearest_first('rowid')}")
    if args.limit:
        q += f" LIMIT {int(args.limit)}"
    todo = conn.execute(q).fetchall()
    print(f"Downloading {len(todo)} images ({args.size}px, {args.workers} threads)...")

    # The URL saved by fetch is at 1024px: for other resolutions it must be requested again.
    ok = failed = 0
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = [pool.submit(download_one, r["id"],
                               r["thumb_url"] if args.size == 1024 else None, field, token)
                   for r in todo]
        for i, fut in enumerate(as_completed(futures), 1):
            image_id, path, err = fut.result()
            if path:
                ok += 1
                rel = str(Path(path).relative_to(ROOT)).replace("\\", "/")
                conn.execute("UPDATE images SET download_status='downloaded', file_path=?, error=NULL "
                             "WHERE id=?", (rel, image_id))
            else:
                failed += 1
                conn.execute("UPDATE images SET download_status='failed', error=? WHERE id=?",
                             (err, image_id))
            if i % 50 == 0:
                conn.commit()
                print(f"  {i}/{len(todo)} (ok {ok}, failed {failed})")
    conn.commit()
    print(f"Download completed: {ok} ok, {failed} failed")
    if failed:
        print("  Run again with --retry-failed to retry the failed ones.")


# positions

def cmd_positions(args, token: str) -> None:
    """Downloads the position and direction recomputed by Mapillary (computed_geometry,
    computed_compass_angle): the phone's GPS and compass are often off by metres and
    by tens of degrees, especially among the buildings of the historic centre. They are needed to put
    the barriers on the right segment. No AI calls."""
    conn = connect()
    where = ("selected = 1 AND download_status = 'downloaded'" if args.all
             else "analysis_status = 'done'")
    if args.missing:
        # fetch already saves computed_geometry: here we only need to complete the photos that lacked it.
        where += " AND computed_lon IS NULL"
    ids = [r[0] for r in conn.execute(f"SELECT id FROM images WHERE {where} ORDER BY id")]
    print(f"Recomputed positions for {len(ids)} images ({POSITION_BATCH} per call)...")
    got = 0
    for i in range(0, len(ids), POSITION_BATCH):
        batch = ids[i:i + POSITION_BATCH]
        data = api_get("images", {"image_ids": ",".join(batch), "fields": POSITION_FIELDS},
                       token).get("data", [])
        rows = []
        for d in data:
            c = (d.get("computed_geometry") or {}).get("coordinates") or (None, None)
            rows.append((c[0], c[1], d.get("computed_compass_angle"), str(d["id"])))
            got += c[0] is not None
        conn.executemany("UPDATE images SET computed_lon=?, computed_lat=?, computed_compass_angle=? "
                         "WHERE id=?", rows)
        conn.commit()
        print(f"  {min(i + POSITION_BATCH, len(ids))}/{len(ids)}", end="\r")
    print(f"Done: {got}/{len(ids)} images with a recomputed position "
          f"(the others will use the original GPS).")
    rows = conn.execute(f"SELECT lon, lat, compass_angle, computed_lon, computed_lat, "
                        f"computed_compass_angle FROM images WHERE {where} "
                        f"AND computed_lon IS NOT NULL").fetchall()
    if rows:
        lat0 = math.radians(rows[0][1])
        shift = sorted(math.hypot((r[3] - r[0]) * 111_320 * math.cos(lat0), (r[4] - r[1]) * 110_540)
                       for r in rows)
        turn = sorted(abs((r[2] - r[5] + 180) % 360 - 180) for r in rows
                      if r[2] is not None and r[5] is not None)
        pct = lambda v, p: v[int(p * (len(v) - 1))]  # noqa: E731
        print(f"  shift: median {pct(shift, .5):.1f} m, 90% below {pct(shift, .9):.1f} m; "
              f"direction: median {pct(turn, .5):.0f}°, 90% below {pct(turn, .9):.0f}°")


# stats

def cmd_stats(_args) -> None:
    conn = connect()
    q = lambda sql: conn.execute(sql).fetchone()[0]  # noqa: E731
    print(f"Tiles fetched      : {q('SELECT COUNT(*) FROM fetched_tiles')}")
    print(f"Total images       : {q('SELECT COUNT(*) FROM images')}")
    print(f"  of which panoramic: {q('SELECT COUNT(*) FROM images WHERE is_pano = 1')}")
    print(f"Selected           : {q('SELECT COUNT(*) FROM images WHERE selected = 1')}")
    for status, n in conn.execute(
            "SELECT download_status, COUNT(*) FROM images WHERE selected = 1 GROUP BY 1"):
        print(f"  {status:<17}: {n}")
    rng = conn.execute("SELECT MIN(captured_at), MAX(captured_at) FROM images").fetchone()
    if rng[0]:
        fmt = lambda ms: datetime.fromtimestamp(ms / 1000, timezone.utc).date()  # noqa: E731
        print(f"Capture dates      : {fmt(rng[0])} -> {fmt(rng[1])}")


# main

def parse_bbox(s: str):
    parts = [float(p) for p in s.split(",")]
    if len(parts) != 4 or parts[0] >= parts[2] or parts[1] >= parts[3]:
        raise argparse.ArgumentTypeError("bbox: minlon,minlat,maxlon,maxlat")
    return tuple(parts)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    def add_bbox(sp):
        sp.add_argument("--bbox", type=parse_bbox, default=TREVISO_BBOX,
                        help="minlon,minlat,maxlon,maxlat (default: Treviso)")
        sp.add_argument("--boundary", help="GeoJSON of the municipal boundary: work only inside it")

    def add_sample(sp):
        sp.add_argument("--cell", type=float, default=12.0, help="cell side in metres (default 12)")
        sp.add_argument("--since", help="discard images older than YYYY-MM-DD")
        sp.add_argument("--include-pano", action="store_true", help="keep the 360° ones too")

    def add_download(sp):
        sp.add_argument("--size", type=int, choices=[256, 1024, 2048], default=1024)
        sp.add_argument("--workers", type=int, default=8)
        sp.add_argument("--limit", type=int, help="download at most N images")
        sp.add_argument("--retry-failed", action="store_true")

    add_bbox(sub.add_parser("fetch", help="downloads the metadata"))
    sp = sub.add_parser("sample", help="samples the images"); add_bbox(sp); add_sample(sp)
    add_download(sub.add_parser("download", help="downloads the selected images"))
    sub.add_parser("stats", help="shows the state")
    sp = sub.add_parser("run", help="fetch + sample + download")
    add_bbox(sp); add_sample(sp); add_download(sp)
    sp = sub.add_parser("positions", help="position/direction recomputed by Mapillary")
    sp.add_argument("--all", action="store_true",
                    help="all downloaded images (default: only the ones analysed by Gemma)")
    sp.add_argument("--missing", action="store_true",
                    help="only the images still without a recomputed position")

    args = p.parse_args()
    if args.cmd == "stats":
        return cmd_stats(args)
    if args.cmd == "sample":
        return cmd_sample(args)

    token = require_env("MAPILLARY_TOKEN")
    try:
        if args.cmd == "positions":
            return cmd_positions(args, token)
        if args.cmd in ("fetch", "run"):
            cmd_fetch(args, token)
        if args.cmd == "run":
            cmd_sample(args)
        if args.cmd in ("download", "run"):
            cmd_download(args, token)
    except KeyboardInterrupt:
        print("\nInterrupted: run the same command again to resume.")


if __name__ == "__main__":
    main()
