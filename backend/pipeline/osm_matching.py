"""Step 4 - OSM pedestrian network, barrier matching and segment scoring.

  download  downloads from Overpass the walkable streets of the Municipality of Treviso
            and splits them into segments from one junction to the next (the graph edges
            used for routing with pgRouting)
  match     matches photos and barriers to segments, computes the accessibility score
            of each segment (0-100) and the confirmed barriers (one per segment and category)
  export    writes data/export/segments.geojson and barriers.geojson (useful for the
            frontend to work straight away, before Supabase exists)
  stats     summary

Examples (from backend/):
  python pipeline/osm_matching.py download
  python pipeline/osm_matching.py match
  python pipeline/osm_matching.py export
  python pipeline/osm_matching.py stats

Barrier position: the photo's position and direction recomputed by Mapillary are used
(mapillary_download.py positions), with the original GPS as a fallback. Gemma says
whether the barrier is on the left, in the centre or on the right: the barrier is placed a few metres
in front of the camera, shifted sideways if needed, so a barrier "on the right" ends up
on the right-hand sidewalk if OSM maps it as a separate way.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import DATA_DIR, connect  # noqa: E402

OVERPASS_URL = "https://overpass-api.de/api/interpreter"
# The main server is often busy (502/504): attempts alternate with a mirror.
# Tried in December 2026 on the same query: overpass-api.de and maps.mail.ru give the same
# result with up-to-date data; kumi.systems (July data, 0 ways for the Vicenza area) and
# private.coffee (timeout) do not.
OVERPASS_MIRRORS = (OVERPASS_URL, "https://maps.mail.ru/osm/tools/overpass/api/interpreter")
OSM_DIR = DATA_DIR / "osm"
EXPORT_DIR = DATA_DIR / "export"

HIGHWAYS = ("primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|"
            "unclassified|residential|living_street|pedestrian|footway|path|steps|"
            "service|cycleway|track|corridor")
PEDESTRIAN_WAYS = {"footway", "pedestrian", "path", "steps", "living_street", "cycleway", "corridor"}
MAJOR_ROADS = {"primary", "primary_link", "secondary", "secondary_link", "tertiary", "tertiary_link"}

# Local (equirectangular) projection centred on the city (default Treviso; the OrangePI/
# runners pass the centre of their city): negligible error at urban scale.
LON0 = float(os.environ.get("VARCO_LON0") or 12.24)
LAT0 = float(os.environ.get("VARCO_LAT0") or 45.67)
M_LAT = 110_540.0
M_LON = 111_320.0 * math.cos(math.radians(LAT0))

IMAGE_RADIUS_M = 20      # maximum photo -> segment distance
BARRIER_RADIUS_M = 20    # maximum barrier -> segment distance
VIEW_RADIUS_M = 15       # a photo "frames" the segments within this distance of the point it looks at
LOOK_AHEAD_M = 6         # the barrier is assumed to be a few metres in front of the camera
SIDE_OFFSET_M = 4        # sideways shift for left/right barriers
PED_BONUS_M = 3          # at equal distance prefer sidewalks and pedestrian ways

# Penalty (points out of 100) by barrier severity.
PENALTY = {1: 3, 2: 8, 3: 18, 4: 35, 5: 60}
MIN_SHARE = 1 / 3        # a category counts if at least 1/3 of the photos framing the segment see it
DEFAULT_BASELINE = 80.0  # score of a "typical" segment if there are no photographed segments yet
# Barriers derived only from OSM become points on the map/route from this severity upwards
# (stairs, dirt, roads without a sidewalk). The minor ones (porphyry, cobblestones, compacted earth)
# describe the whole segment and are everywhere in the historic centre: they stay in the score and in the
# segment's summary (`segments.barriers`), but not as points, so as not to clutter the map.
OSM_MARKER_MIN_SEVERITY = 3

# Barriers that physically block a wheelchair (they make the segment impassable).
# no_sidewalk and difficult_crossing make a segment dangerous but not impassable:
# they weigh on the score, not on the block.
BLOCKING = {"stairs", "narrow_passage", "steep_slope", "high_curb", "missing_ramp",
            "obstacle", "damaged_surface"}
BLOCK_SEVERITY = 4.5     # average severity from which the segment is blocked
BLOCK_SHARE = 0.5        # ...if at least half of the photos see it (or OSM says so)

# "Obstacles" that are just people passing by (cyclists, pedestrians): they are not fixed barriers and
# the AI often reported them. Only the subject at the start of the description is checked, so
# "auto che ostruisce il passaggio pedonale" or "palo... per persone in carrozzina" stay.
# The pattern is in Italian on purpose: Gemma writes the descriptions in Italian (see analysis.py).
TRANSIENT_OBSTACLE = re.compile(
    r"^\W*(?:(?:un|una|uno|il|lo|la|i|gli|le|alcuni|alcune|due|tre|diversi|diverse|vari|varie|molti|"
    r"molte|numerosi|numerose|gruppo|gruppi|presenza|passaggio|transito|di|del|dello|della|dei|degli|"
    r"delle)\s+|un'\s*)*(?:ciclist|pedon|person|passant|motociclist|gente|bambin|turist|folla|corridor|"
    r"runner|uomo|donna|signor|anzian|utent)", re.I)


def is_transient(b) -> bool:
    return b["category"] == "obstacle" and bool(TRANSIENT_OBSTACLE.search(b["description"] or ""))


SURFACE_SEVERITY = {     # barriers inferred from OSM tags, even without photos
    "gravel": 3, "fine_gravel": 3, "pebblestone": 3, "dirt": 3, "earth": 3, "ground": 3,
    "grass": 3, "sand": 3, "mud": 3, "unpaved": 3, "woodchips": 3,
    "compacted": 2, "sett": 2, "cobblestone": 2, "unhewn_cobblestone": 3,
}
SURFACE_IT = {
    "gravel": "ghiaia", "fine_gravel": "ghiaino", "pebblestone": "ciottoli", "dirt": "sterrato",
    "earth": "sterrato", "ground": "sterrato", "grass": "erba", "sand": "sabbia", "mud": "fango",
    "unpaved": "non pavimentato", "woodchips": "trucioli", "compacted": "terra battuta",
    "sett": "cubetti di porfido o pietra", "cobblestone": "ciottoli", "unhewn_cobblestone": "ciottoli grezzi",
}
# Italian names of the OSM surfaces above: they end up in the barrier descriptions, which are
# Italian data shown by the frontend (like Gemma's descriptions).
SIDEWALK_KEYS = ("sidewalk", "sidewalk:both", "sidewalk:left", "sidewalk:right")
SIDEWALK_YES = {"yes", "both", "left", "right"}


# geometry

def to_xy(lon: float, lat: float) -> tuple[float, float]:
    return (lon - LON0) * M_LON, (lat - LAT0) * M_LAT


def from_xy(x: float, y: float) -> tuple[float, float]:
    return x / M_LON + LON0, y / M_LAT + LAT0


def offset(lon: float, lat: float, bearing: float, dist: float) -> tuple[float, float]:
    b = math.radians(bearing)
    return lon + math.sin(b) * dist / M_LON, lat + math.cos(b) * dist / M_LAT


def haversine(a, b) -> float:
    lon1, lat1, lon2, lat2 = map(math.radians, (*a, *b))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6_371_000 * math.asin(math.sqrt(h))


def closest_on_segment(p, a, b) -> tuple[float, tuple[float, float]]:
    (px, py), (ax, ay), (bx, by) = p, a, b
    dx, dy = bx - ax, by - ay
    L = dx * dx + dy * dy
    t = 0.0 if L == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L))
    q = (ax + t * dx, ay + t * dy)
    return math.hypot(px - q[0], py - q[1]), q


def point_segment_dist(p, a, b) -> float:
    return closest_on_segment(p, a, b)[0]


def project_on(seg: dict, lon: float, lat: float) -> tuple[float, float]:
    """Point of the segment closest to (lon, lat): barriers lie on the segment's line."""
    p = to_xy(lon, lat)
    _, q = min((closest_on_segment(p, a, b) for a, b in zip(seg["xy"], seg["xy"][1:])),
               key=lambda x: x[0])
    return from_xy(*q)


def midpoint(seg: dict) -> tuple[float, float]:
    pts = seg["xy"]
    lengths = [math.dist(a, b) for a, b in zip(pts, pts[1:])]
    half, walked = sum(lengths) / 2, 0.0
    for (a, b), L in zip(zip(pts, pts[1:]), lengths):
        if walked + L >= half and L > 0:
            t = (half - walked) / L
            return from_xy(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]))
        walked += L
    return from_xy(*pts[0])


class SegmentIndex:
    """Regular grid to find the segments near a point."""

    CELL = 25.0  # metres

    def __init__(self, segments: list[dict]):
        self.segments = {s["id"]: s for s in segments}
        self.grid: dict[tuple[int, int], set[int]] = defaultdict(set)
        for s in segments:
            s["xy"] = [to_xy(*c) for c in s["coords"]]
            for (ax, ay), (bx, by) in zip(s["xy"], s["xy"][1:]):
                for ix in range(int(min(ax, bx) // self.CELL), int(max(ax, bx) // self.CELL) + 1):
                    for iy in range(int(min(ay, by) // self.CELL), int(max(ay, by) // self.CELL) + 1):
                        self.grid[(ix, iy)].add(s["id"])

    def within(self, lon: float, lat: float, radius: float) -> dict[int, float]:
        """All the segments within `radius` metres: {segment id: distance}."""
        p = to_xy(lon, lat)
        r = int(math.ceil(radius / self.CELL))
        cx, cy = int(p[0] // self.CELL), int(p[1] // self.CELL)
        out, seen = {}, set()
        for ix in range(cx - r, cx + r + 1):
            for iy in range(cy - r, cy + r + 1):
                for sid in self.grid.get((ix, iy), ()):
                    if sid in seen:
                        continue
                    seen.add(sid)
                    s = self.segments[sid]
                    d = min(point_segment_dist(p, a, b) for a, b in zip(s["xy"], s["xy"][1:]))
                    if d <= radius:
                        out[sid] = d
        return out

    def nearest(self, lon: float, lat: float, radius: float) -> tuple[int | None, float | None]:
        """Closest segment within `radius` (at equal distance prefers pedestrian ways)."""
        best, best_cost, best_dist = None, float("inf"), None
        for sid, d in self.within(lon, lat, radius).items():
            cost = d - (PED_BONUS_M if self.segments[sid]["highway"] in PEDESTRIAN_WAYS else 0)
            if cost < best_cost:
                best, best_cost, best_dist = sid, cost, d
        return best, best_dist


# download

def overpass_query(area_name: str, bbox: tuple[float, float, float, float],
                   relation: int | None = None) -> str:
    # With --relation the area is exactly that municipality (area id = 3600000000 + relation id).
    # By name, the bbox avoids picking up namesake municipalities: there is also a Treviso in
    # Brazil, and there are 8 "Verona" municipalities with admin_level 8 in the United States.
    minlon, minlat, maxlon, maxlat = bbox
    area = (f"area(id:{3_600_000_000 + relation})->.a;" if relation else
            f'area["boundary"="administrative"]["admin_level"="8"]["name"="{area_name}"]->.a;')
    return f"""[out:json][timeout:300];
{area}
way(area.a)({minlat},{minlon},{maxlat},{maxlon})["highway"~"^({HIGHWAYS})$"]["foot"!~"^(no|private)$"]["access"!~"^(no|private)$"]["service"!~"^(parking_aisle|driveway|drive-through)$"];
out body geom;"""


def overpass_fetch(query: str, retries: int = 5) -> dict:
    """POST to Overpass with growing waits: the public server often answers 429/502/504
    when it is busy, and a server-side timeout arrives as a 200 with a 'remark' and no data.
    A response without ways also counts as an error: for a municipality it is never right (a mirror
    with outdated areas answers like that) and must not be cached."""
    payload = urllib.parse.urlencode({"data": query}).encode()
    for attempt in range(retries + 1):
        wait = 60 * 2 ** attempt  # 1, 2, 4, 8, 16 minutes
        url = OVERPASS_MIRRORS[attempt % len(OVERPASS_MIRRORS)]
        req = urllib.request.Request(url, data=payload,
                                     headers={"User-Agent": "wfeo-accessibility-pipeline/0.1"})
        try:
            with urllib.request.urlopen(req, timeout=400) as resp:
                data = json.load(resp)
            remark = data.get("remark", "")
            problem = (f"{remark[:200]}" if "runtime error" in remark.lower()
                       else "response without ways" if not data.get("elements") else "")
            if problem:  # partial or empty data: not cached
                if attempt < retries:
                    print(f"  Overpass ({url.split('/')[2]}): {problem} - retrying in {wait // 60} min")
                    time.sleep(wait)
                    continue
                raise RuntimeError(f"Overpass ({url.split('/')[2]}): {problem}")
            return data
        except urllib.error.HTTPError as e:
            if e.code in (429, 502, 503, 504) and attempt < retries:
                print(f"  Overpass busy ({url.split('/')[2]}: HTTP {e.code}) - retrying in {wait // 60} min")
                time.sleep(wait)
                continue
            raise
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            if attempt < retries:
                print(f"  Overpass unreachable ({url.split('/')[2]}: {e}) - retrying in {wait // 60} min")
                time.sleep(wait)
                continue
            raise
    raise RuntimeError("unreachable")


def parse_sidewalk(tags: dict) -> str | None:
    """Sidewalk according to OSM, looking at sidewalk, sidewalk:both, :left and :right together.

    'yes' = present on at least one side, 'separate' = mapped as a separate way,
    'no' = no side, None = not specified. E.g. left=no + right=yes -> 'yes'.
    """
    vals = [tags[k] for k in SIDEWALK_KEYS if k in tags]
    if any(v in SIDEWALK_YES for v in vals):
        return "yes"
    if "separate" in vals:
        return "separate"
    if vals and all(v in ("no", "none") for v in vals):
        return "no"
    return None


def cmd_download(args) -> None:
    OSM_DIR.mkdir(parents=True, exist_ok=True)
    raw_path = OSM_DIR / f"{args.area.lower()}_ways.json"
    data = None
    if raw_path.exists() and not args.refresh:
        data = json.loads(raw_path.read_text(encoding="utf-8"))
        if data.get("elements"):
            print(f"Using the data already downloaded in {raw_path.relative_to(DATA_DIR.parent)} (--refresh to download again)")
        else:
            print(f"{raw_path.name} contains no ways: downloading it again")
            data = None
    if data is None:
        print(f"Downloading the pedestrian network of {args.area} from Overpass (may take 1-2 minutes)...")
        query = overpass_query(args.area, args.bbox, args.relation)
        data = overpass_fetch(query)
        raw_path.write_text(json.dumps(data), encoding="utf-8")

    ways = [e for e in data.get("elements", []) if e["type"] == "way" and e.get("geometry")]
    if not ways:
        raise SystemExit(f"No ways found for '{args.area}': check the name of the municipality.")
    segments = split_ways(ways)

    conn = connect()
    conn.execute("DELETE FROM segments")
    conn.execute("DELETE FROM segment_barriers")
    conn.execute("UPDATE images SET segment_id = NULL, segment_dist = NULL")
    conn.execute("UPDATE barriers SET segment_id = NULL, segment_dist = NULL, lon = NULL, lat = NULL")
    conn.executemany(
        """INSERT INTO segments (id, osm_way_id, source, target, highway, name, surface, sidewalk,
           tags, length_m, coords) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        [(s["id"], s["osm_way_id"], s["source"], s["target"], s["highway"], s["name"], s["surface"],
          s["sidewalk"], json.dumps(s["tags"], ensure_ascii=False), round(s["length_m"], 2),
          json.dumps(s["coords"])) for s in segments])
    conn.commit()
    km = sum(s["length_m"] for s in segments) / 1000
    print(f"{len(ways)} OSM ways -> {len(segments)} segments, {km:.0f} km of network. Now run `match`.")


def split_ways(ways: list[dict]) -> list[dict]:
    """Splits the OSM ways at the nodes shared with other ways (junctions) and at the ends."""
    uses = Counter()
    for w in ways:
        uses.update(w["nodes"])
        uses[w["nodes"][0]] += 1
        uses[w["nodes"][-1]] += 1

    segments, next_id = [], 1
    for w in ways:
        nodes, geom, tags = w["nodes"], w["geometry"], w.get("tags", {})
        sidewalk = parse_sidewalk(tags)
        start = 0
        for i in range(1, len(nodes)):
            if uses[nodes[i]] < 2 and i < len(nodes) - 1:
                continue
            pts, src, tgt = geom[start:i + 1], nodes[start], nodes[i]
            start = i
            if any(g is None for g in pts):
                continue
            coords = [(round(g["lon"], 7), round(g["lat"], 7)) for g in pts]
            length = sum(haversine(a, b) for a, b in zip(coords, coords[1:]))
            if length <= 0:
                continue
            segments.append({
                "id": next_id, "osm_way_id": w["id"], "source": src, "target": tgt,
                "coords": coords, "length_m": length, "tags": tags,
                "highway": tags.get("highway"), "name": tags.get("name"),
                "surface": tags.get("surface"), "sidewalk": sidewalk,
            })
            next_id += 1
    return segments


# match

def osm_barriers(seg: dict) -> dict[str, int]:
    """Barriers that can be inferred from the OSM tags alone."""
    out = {}
    hw, tags = seg["highway"], seg["tags"]
    if hw == "steps":
        out["stairs"] = 5
    sev = SURFACE_SEVERITY.get(tags.get("surface") or "")
    if sev:
        out["damaged_surface"] = sev
    if parse_sidewalk(tags) == "no" and hw not in PEDESTRIAN_WAYS:
        out["no_sidewalk"] = 4 if hw in MAJOR_ROADS else 3
    if tags.get("kerb") == "raised":
        out["high_curb"] = 3
    return out


def osm_description(seg: dict, cat: str) -> str:
    # In Italian on purpose: stored as barrier description data, like Gemma's (see SURFACE_IT).
    tags = seg["tags"]
    if cat == "stairs":
        n = tags.get("step_count")
        return f"Scale{f' ({n} gradini)' if n else ''} senza rampa segnalata (OpenStreetMap)"
    if cat == "damaged_surface":
        surface = tags.get("surface", "")
        return f"Fondo: {SURFACE_IT.get(surface, surface)} (OpenStreetMap)"
    if cat == "no_sidewalk":
        return "Strada senza marciapiede (OpenStreetMap)"
    if cat == "high_curb":
        return "Cordolo rialzato (OpenStreetMap)"
    return f"{cat} (OpenStreetMap)"


def sidewalk_in_osm(seg: dict) -> bool:
    return seg["highway"] in PEDESTRIAN_WAYS or parse_sidewalk(seg["tags"]) in ("yes", "separate")


def summarize(seg: dict, n_viewers: int, detections: list[dict]) -> tuple[dict, dict]:
    """Barrier categories confirmed on a segment.

    A category detected by the AI counts if at least MIN_SHARE of the photos that
    frame the segment (n_viewers) see it, not only of those matched to it: this way an isolated
    model error carries no weight. The barriers from OSM tags are added to these.
    Returns (summary by category, detections by category and photo).
    """
    by_cat: dict[str, dict[str, dict]] = defaultdict(dict)
    for d in detections:  # for each category, the most severe detection of each photo
        prev = by_cat[d["category"]].get(d["image_id"])
        if prev is None or (d["severity"], d["confidence"] or 0) > (prev["severity"], prev["confidence"] or 0):
            by_cat[d["category"]][d["image_id"]] = d

    reporting = {img for per in by_cat.values() for img in per}
    n_seen = max(n_viewers, len(reporting))
    summary = {}
    for cat, per_image in by_cat.items():
        share = len(per_image) / n_seen
        if share >= MIN_SHARE or n_seen == 1:
            sc = [(d["severity"], d["confidence"] or 0.5) for d in per_image.values()]
            wsum = sum(c for _, c in sc)
            summary[cat] = {"severity": round(sum(s * c for s, c in sc) / wsum, 1), "share": round(share, 2),
                            "n_images": len(per_image), "source": "ai"}

    for cat, sev in osm_barriers(seg).items():
        cur = summary.get(cat)
        if cur is None:
            summary[cat] = {"severity": sev, "share": None, "n_images": 0, "source": "osm"}
        elif sev > cur["severity"]:  # e.g. gravel in OSM: minimum severity 3
            cur["severity"], cur["source"] = sev, "ai+osm"
    return summary, by_cat


def penalty(summary: dict) -> int:
    return sum(PENALTY[max(1, min(5, round(v["severity"])))] for v in summary.values())


def is_impassable(summary: dict) -> bool:
    return any(cat in BLOCKING and v["severity"] >= BLOCK_SEVERITY
               and (v["source"] != "ai" or v["share"] >= BLOCK_SHARE)
               for cat, v in summary.items())


def load_segments(conn) -> list[dict]:
    segs = []
    for r in conn.execute("SELECT id, source, target, highway, surface, sidewalk, tags, coords "
                          "FROM segments"):
        segs.append({"id": r["id"], "source": r["source"], "target": r["target"],
                     "highway": r["highway"], "surface": r["surface"],
                     "sidewalk": r["sidewalk"], "tags": json.loads(r["tags"]),
                     "coords": json.loads(r["coords"])})
    if not segs:
        raise SystemExit("No segments in the DB: run `download` first.")
    return segs


def largest_component(segments: list[dict]) -> tuple[set[int], int, int]:
    """Segments of the largest connected component (union-find on the nodes).

    Returns (segment ids, no. of nodes in the component, no. of components).
    """
    if not segments:
        return set(), 0, 0
    parent: dict[int, int] = {}

    def find(x: int) -> int:
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for s in segments:
        a, b = find(s["source"]), find(s["target"])
        if a != b:
            parent[a] = b
    sizes = Counter(find(n) for n in list(parent))
    root, n_nodes = sizes.most_common(1)[0]
    return {s["id"] for s in segments if find(s["source"]) == root}, n_nodes, len(sizes)


def cmd_match(_args) -> None:
    conn = connect()
    segments = load_segments(conn)
    index = SegmentIndex(segments)
    segs = index.segments
    print(f"Index on {len(segments)} segments ready, matching photos and barriers...")

    # Photos: main segment (the closest) and framed segments
    images = conn.execute(
        "SELECT id, COALESCE(computed_lon, lon) AS lon, COALESCE(computed_lat, lat) AS lat, "
        "COALESCE(computed_compass_angle, compass_angle, 0) AS heading, accessibility "
        "FROM images WHERE analysis_status = 'done'").fetchall()
    img_pose, img_updates = {}, []
    viewers: dict[int, set[str]] = defaultdict(set)
    imgs_per_seg: dict[int, list] = defaultdict(list)
    for im in images:
        look = offset(im["lon"], im["lat"], im["heading"], LOOK_AHEAD_M)
        sid, dist = index.nearest(*look, IMAGE_RADIUS_M)
        img_pose[im["id"]] = (im["lon"], im["lat"], im["heading"])
        img_updates.append((sid, round(dist, 1) if dist is not None else None, im["id"]))
        if sid is not None:
            imgs_per_seg[sid].append(im["accessibility"])
        for vsid in index.within(*look, VIEW_RADIUS_M):
            viewers[vsid].add(im["id"])
    conn.executemany("UPDATE images SET segment_id = ?, segment_dist = ? WHERE id = ?", img_updates)

    # Gemma's detections: estimated position and segment
    b_updates, conflicts, transient = [], 0, 0
    dets_per_seg: dict[int, list] = defaultdict(list)
    for b in conn.execute("SELECT id, image_id, category, severity, confidence, position, description "
                          "FROM barriers").fetchall():
        pose = img_pose.get(b["image_id"])
        if pose is None:
            continue
        lon0, lat0, heading = pose
        lon, lat = offset(lon0, lat0, heading, LOOK_AHEAD_M)
        if b["position"] in ("left", "right"):
            lon, lat = offset(lon, lat, heading + (-90 if b["position"] == "left" else 90), SIDE_OFFSET_M)
        sid, dist = index.nearest(lon, lat, BARRIER_RADIUS_M)
        conflict = int(sid is not None and b["category"] == "no_sidewalk" and sidewalk_in_osm(segs[sid]))
        conflicts += conflict
        b_updates.append((round(lon, 7), round(lat, 7), sid,
                          round(dist, 1) if dist is not None else None, conflict, b["id"]))
        if sid is not None and is_transient(b):
            transient += 1
        elif sid is not None and not conflict:
            dets_per_seg[sid].append(dict(b) | {"lon": lon, "lat": lat})
    conn.executemany("UPDATE barriers SET lon=?, lat=?, segment_id=?, segment_dist=?, osm_conflict=? "
                     "WHERE id=?", b_updates)

    # Score. Segments seen in photos: 100 - penalties of the confirmed barriers.
    # Segments known only from OSM: start from the "typical" segment (median of the photographed segments)
    # and subtract the penalties: unphotographed gravel is not worth more than any other street.
    # Segments without data: NULL (routing uses the same median).
    info = {}
    for s in segments:
        dets = dets_per_seg.get(s["id"], [])
        n_viewers = len(viewers.get(s["id"], set()) | {d["image_id"] for d in dets})
        summary, by_cat = summarize(s, n_viewers, dets)
        info[s["id"]] = (summary, by_cat)
    photographed_scores = [max(0, 100 - penalty(info[sid][0])) for sid in imgs_per_seg]
    baseline = statistics.median(photographed_scores) if photographed_scores else DEFAULT_BASELINE

    seg_updates, impassable = [], set()
    for s in segments:
        summary, _ = info[s["id"]]
        accs = imgs_per_seg.get(s["id"], [])
        seen = bool(accs) or any(v["source"] != "osm" for v in summary.values())
        if seen:
            score = max(0.0, 100.0 - penalty(summary))
        elif summary:
            score = max(0.0, baseline - penalty(summary))
        else:
            score = None
        if is_impassable(summary):
            impassable.add(s["id"])
        max_sev = max((v["severity"] for v in summary.values()), default=None)
        seg_updates.append((len(accs), round(score, 1) if score is not None else None,
                            round(max_sev) if max_sev is not None else None, int(s["id"] in impassable),
                            json.dumps(summary) if summary else None,
                            round(sum(accs) / len(accs), 2) if accs else None, parse_sidewalk(s["tags"]),
                            s["id"]))
    conn.executemany("UPDATE segments SET n_images=?, score=?, max_severity=?, impassable=?, "
                     "barriers_json=?, ai_rating=?, sidewalk=? WHERE id=?", seg_updates)

    # Networks: main (all connected segments) and wheelchair (without impassable segments)
    main_ids, main_nodes, n_components = largest_component(segments)
    wc_ids, _, _ = largest_component([s for s in segments if s["id"] in main_ids and s["id"] not in impassable])
    conn.executemany("UPDATE segments SET main_network=?, wheelchair_network=? WHERE id=?",
                     [(int(s["id"] in main_ids), int(s["id"] in wc_ids), s["id"]) for s in segments])

    # Confirmed barriers: one per segment and category, placed on the segment
    rows = []
    for s in segments:
        summary, by_cat = info[s["id"]]
        for cat in sorted(summary):
            v = summary[cat]
            sev = max(1, min(5, round(v["severity"])))
            if v["source"] == "osm":
                if sev < OSM_MARKER_MIN_SEVERITY:
                    continue
                lon, lat = midpoint(s)
                rows.append((s["id"], cat, sev, 1.0, 0, None, "osm", None, "[]",
                             osm_description(s, cat), lon, lat))
                continue
            per_image = sorted(by_cat[cat].values(), key=lambda d: (d["severity"], d["confidence"] or 0),
                               reverse=True)
            rep = per_image[0]
            lon, lat = project_on(s, rep["lon"], rep["lat"])
            desc = rep["description"] or ""
            if v["source"] == "ai+osm":
                desc = f"{desc} · {osm_description(s, cat)}".strip(" ·")
            conf = sum(d["confidence"] or 0.5 for d in per_image) / len(per_image)
            rows.append((s["id"], cat, sev, round(conf, 2), len(per_image), v["share"], v["source"],
                         rep["image_id"], json.dumps([d["image_id"] for d in per_image]), desc, lon, lat))
    conn.execute("DELETE FROM segment_barriers")
    conn.executemany(
        "INSERT INTO segment_barriers (id, segment_id, category, severity, confidence, n_images, share, "
        "source, image_id, image_ids, description, lon, lat) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [(i, *r[:10], round(r[10], 7), round(r[11], 7)) for i, r in enumerate(rows, 1)])
    conn.commit()

    matched_img = sum(1 for u in img_updates if u[0] is not None)
    matched_bar = sum(1 for u in b_updates if u[2] is not None)
    print(f"Photos matched: {matched_img}/{len(img_updates)}")
    print(f"Detections matched: {matched_bar}/{len(b_updates)} "
          f"({conflicts} 'no_sidewalk' ignored because OSM maps a sidewalk, "
          f"{transient} obstacles ignored because they are people passing by)")
    print(f"Confirmed barriers: {len(rows)} "
          f"({sum(1 for r in rows if r[6] == 'osm')} from OSM only)")
    print(f"Main network: {len(main_ids)}/{len(segments)} segments ({n_components - 1} disconnected pieces); "
          f"reachable by wheelchair: {len(wc_ids)}")
    print(f"Reference score for segments without data (median of the photographed ones): {baseline:.1f}")
    cmd_stats(None)


# export

def cmd_export(args) -> None:
    conn = connect()
    EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    where = "WHERE score IS NOT NULL" if args.only_scored else ""
    feats = []
    for r in conn.execute(f"SELECT id, osm_way_id, source, target, highway, name, surface, length_m, "
                          f"coords, n_images, score, ai_rating, max_severity, impassable, main_network, "
                          f"wheelchair_network, barriers_json FROM segments {where}"):
        feats.append({"type": "Feature", "id": r["id"],
                      "geometry": {"type": "LineString", "coordinates": json.loads(r["coords"])},
                      "properties": {
                          "id": r["id"], "osm_way_id": r["osm_way_id"], "source": r["source"],
                          "target": r["target"], "highway": r["highway"], "name": r["name"],
                          "surface": r["surface"], "length_m": r["length_m"], "n_images": r["n_images"],
                          "score": r["score"], "ai_rating": r["ai_rating"], "max_severity": r["max_severity"],
                          "impassable": bool(r["impassable"]),
                          "main_network": bool(r["main_network"]),
                          "wheelchair_network": bool(r["wheelchair_network"]),
                          "barriers": json.loads(r["barriers_json"]) if r["barriers_json"] else {}}})
    seg_path = EXPORT_DIR / "segments.geojson"
    seg_path.write_text(json.dumps({"type": "FeatureCollection", "features": feats},
                                   ensure_ascii=False), encoding="utf-8")

    bfeats = []
    for r in conn.execute("SELECT b.*, i.captured_at FROM segment_barriers b "
                          "LEFT JOIN images i ON i.id = b.image_id ORDER BY b.id"):
        bfeats.append({"type": "Feature", "id": r["id"],
                       "geometry": {"type": "Point", "coordinates": [r["lon"], r["lat"]]},
                       "properties": {
                           "id": r["id"], "category": r["category"], "severity": r["severity"],
                           "confidence": r["confidence"], "n_images": r["n_images"], "share": r["share"],
                           "source": r["source"], "description": r["description"],
                           "segment_id": r["segment_id"], "image_id": r["image_id"],
                           "image_ids": json.loads(r["image_ids"] or "[]"), "captured_at": r["captured_at"],
                           "mapillary_url": (f"https://www.mapillary.com/app/?pKey={r['image_id']}"
                                             if r["image_id"] else None)}})
    bar_path = EXPORT_DIR / "barriers.geojson"
    bar_path.write_text(json.dumps({"type": "FeatureCollection", "features": bfeats},
                                   ensure_ascii=False), encoding="utf-8")
    for p, n in ((seg_path, len(feats)), (bar_path, len(bfeats))):
        print(f"{p.relative_to(DATA_DIR.parent)}: {n} features, {p.stat().st_size / 1e6:.1f} MB")


def cmd_stats(_args) -> None:
    conn = connect()
    q = lambda sql: conn.execute(sql).fetchone()  # noqa: E731
    n, km = q("SELECT COUNT(*), SUM(length_m)/1000 FROM segments")
    print(f"Segments: {n} ({(km or 0):.0f} km)")
    n, km = q("SELECT COUNT(*), SUM(length_m)/1000 FROM segments WHERE n_images > 0")
    print(f"  with analysed photos: {n} ({(km or 0):.0f} km)")
    n, km = q("SELECT COUNT(*), SUM(length_m)/1000 FROM segments WHERE score IS NOT NULL")
    print(f"  with a score (photos or OSM tags): {n} ({(km or 0):.0f} km)")
    n, km = q("SELECT COUNT(*), SUM(length_m)/1000 FROM segments WHERE impassable = 1")
    print(f"  impassable by wheelchair: {n} ({(km or 0):.1f} km)")
    print("Score of the segments with data (km):")
    for lo, hi in ((0, 40), (40, 60), (60, 80), (80, 101)):
        km = q(f"SELECT SUM(length_m)/1000 FROM segments WHERE score >= {lo} AND score < {hi}")[0]
        print(f"  {lo:>3}-{min(hi, 100):<3}: {(km or 0):.1f} km")
    print("Confirmed barriers by category (n, average severity):")
    for cat, n, sev in conn.execute("SELECT category, COUNT(*), AVG(severity) FROM segment_barriers "
                                    "GROUP BY 1 ORDER BY 2 DESC"):
        print(f"  {cat:<19} {n:>5}  {sev:.1f}")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    sp = sub.add_parser("download", help="downloads the OSM network and creates the segments")
    sp.add_argument("--area", default="Treviso", help="name of the municipality in OSM (default Treviso)")
    sp.add_argument("--refresh", action="store_true", help="download again even if already present")
    sp.add_argument("--relation", type=int,
                    help="id of the municipality's OSM relation: uses exactly that boundary instead of the name")
    sp.add_argument("--bbox", type=lambda v: tuple(float(x) for x in v.split(",")),
                    default=(12.10, 45.58, 12.40, 45.76),
                    help="minlon,minlat,maxlon,maxlat within which to look for the municipality (default: Treviso, Italy)")
    sub.add_parser("match", help="matches photos and barriers and computes the scores")
    sp = sub.add_parser("export", help="exports GeoJSON to data/export/")
    sp.add_argument("--only-scored", action="store_true", help="only segments with a score")
    sub.add_parser("stats", help="summary")
    args = p.parse_args()
    {"download": cmd_download, "match": cmd_match, "export": cmd_export, "stats": cmd_stats}[args.cmd](args)


if __name__ == "__main__":
    main()
