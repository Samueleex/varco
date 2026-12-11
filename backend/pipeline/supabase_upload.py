"""Step 5 - Uploads segments, photos and barriers from the local DBs to Supabase, one city at a time.

Before using it, run in order in the Supabase SQL Editor the files in
backend/supabase/migrations/ (tables, PostGIS, pgRouting, routing functions; 0005 puts
several cities in the same tables).

Keys in backend/.env:
  URLSUPABASE=https://<project>.supabase.co
  SECRETKEYSUPABASE=sb_secret_...   (needed to write; never goes in the frontend)

Each city is reloaded in full without touching the others: its rows are deleted
(city column) and those from its DB are uploaded. A plain update would leave old
rows behind, because segment ids change with every new OSM download and barriers are
recomputed at every match.

In the local DBs the ids of segments and barriers start from 1 in each city. On Supabase they become
ISTAT code x 1,000,000 + local id (Rovigo, ISTAT 029041: 29041000001, 29041000002, ...),
so they are unique and tell which city they belong to. Photo ids are the Mapillary ones, already
unique.

Examples (from backend/):
  python pipeline/supabase_upload.py upload                  # the city in data/ (Treviso)
  python pipeline/supabase_upload.py upload rovigo venezia   # DBs in OrangePI/<n>/<city>/data/
  python pipeline/supabase_upload.py upload --orangepi       # all the cities in OrangePI/
  python pipeline/supabase_upload.py upload --orangepi --db-base /path/varco-db
                                                             # DBs copied to <base>/<n>/<city>/
  python pipeline/supabase_upload.py upload --orangepi --dry-run   # checks only
  python pipeline/supabase_upload.py check         # counts per city + test route
  python pipeline/supabase_upload.py test-routes   # routing regression
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import CITY, DB_PATH, load_env  # noqa: E402

BATCH = 500
BACKEND = Path(__file__).resolve().parent.parent
ORANGEPI = BACKEND / "OrangePI"
TABLES = ("segments", "images", "barriers")
LABELS = {"segments": "segments", "images": "photos", "barriers": "barriers"}
# Id on Supabase = the municipality's ISTAT code x ID_BLOCK + local id (see above).
ID_BLOCK = 1_000_000
# Treviso, the first city, is not in OrangePI/: its DB is backend/data/pipeline.db.
TREVISO = {"name": "Treviso", "slug": "treviso", "istat": "026086"}


def env_first(*names: str) -> str:
    load_env()
    load_env(BACKEND / ".env")  # even if VARCO_ROOT points to a city's folder
    for n in names:
        v = os.environ.get(n, "").strip()
        if v:
            return v
    return ""


def settings(need_secret: bool) -> tuple[str, str]:
    url = env_first("URLSUPABASE", "SUPABASE_URL").rstrip("/")
    secret = env_first("SECRETKEYSUPABASE", "SUPABASE_SECRET_KEY")
    if not secret and env_first("KEYSUPABASE").startswith("sb_secret_"):
        secret = env_first("KEYSUPABASE")
    key = secret or env_first("KEYSUPABASE", "SUPABASE_ANON_KEY")
    if not url:
        raise SystemExit("URLSUPABASE missing in backend/.env")
    if need_secret and not secret:
        raise SystemExit("The secret key (sb_secret_...) is needed in backend/.env as SECRETKEYSUPABASE.\n"
                         "You can find it in Supabase: Project Settings > API Keys > Secret keys.")
    if not key:
        raise SystemExit("No Supabase key in backend/.env")
    return url, key


def headers(key: str) -> dict:
    h = {"apikey": key, "Content-Type": "application/json"}
    if key.startswith("eyJ"):  # old JWT keys: they also go in Authorization
        h["Authorization"] = f"Bearer {key}"
    return h


def request(method: str, url: str, key: str, body=None, extra: dict | None = None, retries: int = 3):
    data = json.dumps(body).encode() if body is not None else None
    h = headers(key) | (extra or {})
    for attempt in range(retries + 1):
        req = urllib.request.Request(url, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                raw = resp.read()
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as e:
            msg = e.read().decode("utf-8", "replace")[:600]
            if e.code in (500, 502, 503, 504) and attempt < retries:
                time.sleep(2 ** attempt * 2)
                continue
            raise RuntimeError(f"{method} {url.split('/rest/v1/')[-1]} -> HTTP {e.code}: {msg}") from e
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt < retries:
                time.sleep(2 ** attempt * 2)
                continue
            raise RuntimeError(f"Network error: {e}") from e


def ewkt_line(coords) -> str:
    return "SRID=4326;LINESTRING(" + ",".join(f"{x} {y}" for x, y in coords) + ")"


def ewkt_point(lon, lat) -> str:
    return f"SRID=4326;POINT({lon} {lat})"


# ---------------------------------------------------------------- cities

def known_cities(db_base: Path | None = None) -> dict[str, dict]:
    """Treviso and the cities in OrangePI/*/citta.json, each with its own DB: the runner's
    (OrangePI/<n>/<city>/data/) or, with db_base, <db_base>/<n>/<city>/ as
    VARCO_DB_BASE does on the Orange Pi."""
    cities = {"treviso": TREVISO | {"db": BACKEND / "data" / "pipeline.db"}}
    for cfg in sorted(ORANGEPI.glob("*/citta.json")):
        team = cfg.parent
        for c in json.loads(cfg.read_text(encoding="utf-8"))["cities"]:
            folder = db_base / team.name / c["slug"] if db_base else team / c["slug"] / "data"
            cities[c["slug"]] = {"name": c["name"], "slug": c["slug"], "istat": c["istat"],
                                 "db": folder / "pipeline.db"}
    for c in cities.values():
        c["offset"] = int(c["istat"]) * ID_BLOCK
    return cities


def pick_cities(args) -> list[dict]:
    if args.orangepi and args.cities:
        raise SystemExit("Give the cities or --orangepi, not both.")
    known = known_cities(Path(args.db_base) if args.db_base else None)
    if args.orangepi:
        return [c for slug, c in known.items() if slug != "treviso"]
    if args.cities:
        slugs = list(dict.fromkeys(s.lower() for s in args.cities))
        unknown = [s for s in slugs if s not in known]
        if unknown:
            raise SystemExit(f"Unknown cities: {', '.join(unknown)}. Known ones: {', '.join(known)}")
        return [known[s] for s in slugs]
    # No city given: the default DB, as for the other pipeline scripts
    # (VARCO_CITY and VARCO_ROOT / VARCO_DB_DIR; without variables, Treviso in backend/data/).
    slug = CITY.strip().lower()
    if slug not in known:
        raise SystemExit(f"Unknown city {CITY}: add it to the citta.json of an OrangePI/ folder")
    return [known[slug] | {"db": DB_PATH}]


def open_db(city: dict) -> sqlite3.Connection:
    db = city["db"]
    if not db.is_file() or db.stat().st_size == 0:
        raise SystemExit(f"{city['name']}: DB not found in {db}")
    conn = sqlite3.connect(db, timeout=60)  # reads only
    conn.row_factory = sqlite3.Row
    return conn


def city_problems(conn: sqlite3.Connection) -> list[str]:
    """What would make the upload fail halfway: it is checked on all the DBs before
    touching Supabase."""
    def q(sql: str) -> int:
        return conn.execute(sql).fetchone()[0] or 0
    try:
        if q("SELECT COUNT(*) FROM segments") == 0:
            return ["no segments: run osm_matching.py download and match first"]
        if q("SELECT COUNT(*) FROM segments WHERE main_network = 1") == 0:
            return ["networks not computed: run osm_matching.py match first"]
        problems = []
        top = max(q("SELECT MAX(id) FROM segments"), q("SELECT MAX(id) FROM segment_barriers"))
        if top >= ID_BLOCK:
            problems.append(f"local ids up to {top}: beyond the {ID_BLOCK} ids reserved for each city")
        # Supabase foreign keys: photo -> segment, barrier -> segment, barrier -> photo.
        orphans = (q("SELECT COUNT(*) FROM images WHERE analysis_status = 'done' AND segment_id IS NOT NULL "
                     "AND segment_id NOT IN (SELECT id FROM segments)")
                   + q("SELECT COUNT(*) FROM segment_barriers WHERE segment_id NOT IN (SELECT id FROM segments)")
                   + q("SELECT COUNT(*) FROM segment_barriers WHERE image_id IS NOT NULL AND image_id NOT IN "
                       "(SELECT id FROM images WHERE analysis_status = 'done')"))
        if orphans:
            problems.append(f"{orphans} photos or barriers point to segments or photos that do not exist: "
                            "run osm_matching.py match again")
        return problems
    except sqlite3.OperationalError as e:  # missing tables or columns: DB never went through match
        return [f"Incomplete DB ({e}): run osm_matching.py download and match"]


def shared_images(conns) -> int:
    """Photos present in more than one city (should not happen: each city keeps only the photos
    inside its boundary). On Supabase one would overwrite the other."""
    seen: set[str] = set()
    shared = 0
    for conn in conns:
        ids = {r[0] for r in conn.execute("SELECT id FROM images WHERE analysis_status = 'done'")}
        shared += len(ids & seen)
        seen |= ids
    return shared


# ---------------------------------------------------------------- rows

def segment_rows(conn, city: dict):
    off, slug = city["offset"], city["slug"]
    for r in conn.execute("SELECT * FROM segments"):
        yield {
            "id": off + r["id"], "city": slug,
            "osm_way_id": r["osm_way_id"], "source": r["source"], "target": r["target"],
            "highway": r["highway"], "name": r["name"], "surface": r["surface"],
            "sidewalk": r["sidewalk"], "length_m": r["length_m"], "n_images": r["n_images"],
            "score": r["score"], "ai_rating": r["ai_rating"], "max_severity": r["max_severity"],
            "impassable": bool(r["impassable"]),
            "main_network": bool(r["main_network"]),
            "wheelchair_network": bool(r["wheelchair_network"]),
            "barriers": json.loads(r["barriers_json"]) if r["barriers_json"] else {},
            "geom": ewkt_line(json.loads(r["coords"])),
        }


def image_rows(conn, city: dict):
    off, slug = city["offset"], city["slug"]
    # Position and direction recomputed by Mapillary when available.
    for r in conn.execute("SELECT id, COALESCE(computed_lon, lon) AS lon, COALESCE(computed_lat, lat) AS lat, "
                          "captured_at, COALESCE(computed_compass_angle, compass_angle) AS compass_angle, "
                          "route_type, accessibility, n_barriers, analysis_summary, segment_id FROM images "
                          "WHERE analysis_status = 'done'"):
        ts, sid = r["captured_at"], r["segment_id"]
        yield {
            "id": r["id"], "city": slug,
            "captured_at": datetime.fromtimestamp(ts / 1000, timezone.utc).isoformat() if ts else None,
            "compass_angle": r["compass_angle"], "route_type": r["route_type"],
            "accessibility": r["accessibility"], "n_barriers": r["n_barriers"],
            "summary": r["analysis_summary"], "segment_id": off + sid if sid is not None else None,
            "geom": ewkt_point(r["lon"], r["lat"]),
        }


def barrier_rows(conn, city: dict):
    off, slug = city["offset"], city["slug"]
    # Confirmed barriers (one per segment and category), computed by osm_matching.py match.
    for r in conn.execute("SELECT * FROM segment_barriers ORDER BY id"):
        sid = r["segment_id"]
        yield {
            "id": off + r["id"], "city": slug,
            "image_id": r["image_id"], "segment_id": off + sid if sid is not None else None,
            "category": r["category"], "severity": r["severity"], "confidence": r["confidence"],
            "n_images": r["n_images"], "share": r["share"], "source": r["source"],
            "image_ids": json.loads(r["image_ids"] or "[]"), "position": None,
            "description": r["description"], "geom": ewkt_point(r["lon"], r["lat"]),
        }


# ------------------------------------------------------------- commands

def batches(rows, size: int = BATCH):
    batch = []
    for row in rows:
        batch.append(row)
        if len(batch) >= size:
            yield batch
            batch = []
    if batch:
        yield batch


def upsert(url: str, key: str, table: str, rows, dry_run: bool = False) -> tuple[int, int]:
    """Uploads the rows in batches; returns (rows, bytes of JSON). With dry_run nothing is sent."""
    endpoint = f"{url}/rest/v1/{table}?on_conflict=id"
    prefer = {"Prefer": "resolution=merge-duplicates,return=minimal"}
    total = size = 0
    for batch in batches(rows):
        size += len(json.dumps(batch))
        if not dry_run:
            request("POST", endpoint, key, batch, prefer)
        total += len(batch)
        print(f"  {LABELS[table]}: {total}", end="\r", flush=True)
    return total, size


def require_city_column(url: str, key: str) -> None:
    """The city column comes with 0005_multi_city.sql: without it, a city cannot be deleted
    on its own (and the old upload emptied everything)."""
    for table in TABLES:
        try:
            request("GET", f"{url}/rest/v1/{table}?select=city&limit=1", key, retries=0)
        except RuntimeError as e:
            if "city" in str(e):
                raise SystemExit("The city column is missing on Supabase: first run in the SQL Editor "
                                 "backend/supabase/migrations/0005_multi_city.sql") from None
            raise


def cmd_upload(args) -> None:
    cities = pick_cities(args)
    conns = {c["slug"]: open_db(c) for c in cities}
    # All the checks first: an error halfway would leave a city half-uploaded on Supabase.
    bad = {c["name"]: p for c in cities if (p := city_problems(conns[c["slug"]]))}
    for name, problems in bad.items():
        print(f"{name}: " + "; ".join(problems))
    if bad:
        raise SystemExit("Nothing uploaded: fix the DBs listed above first.")
    shared = shared_images(conns.values())
    if shared:
        raise SystemExit(f"{shared} photos appear in more than one city: nothing uploaded.")

    if args.dry_run:
        url = key = ""
        print("Dry run: preparing the rows without touching Supabase.")
    else:
        url, key = settings(need_secret=True)
        require_city_column(url, key)
        print(f"Uploading to {url.split('//')[-1]}: {', '.join(c['name'] for c in cities)}")
    done, total_size = [], 0
    for city in cities:
        conn, slug = conns[city["slug"]], city["slug"]
        print(f"{city['name']} (ids from {city['offset'] + 1}):")
        try:
            if not args.dry_run:
                for table in reversed(TABLES):  # barriers, photos, segments: foreign key order
                    request("DELETE", f"{url}/rest/v1/{table}?city=eq.{urllib.parse.quote(slug)}", key)
            counts = []
            for table, rows in (("segments", segment_rows(conn, city)), ("images", image_rows(conn, city)),
                                ("barriers", barrier_rows(conn, city))):
                n, size = upsert(url, key, table, rows, args.dry_run)
                counts.append(f"{n} {LABELS[table]}")
                total_size += size
        except RuntimeError as e:
            todo = " ".join(c["slug"] for c in cities[len(done):])
            base = f' --db-base "{args.db_base}"' if args.db_base else ""
            raise SystemExit(f"\nError on {city['name']}: {e}\n"
                             + (f"Already uploaded: {', '.join(done)}.\n" if done else "")
                             + f"Run again: python pipeline/supabase_upload.py upload {todo}{base}") from None
        print(f"  {', '.join(counts)}" + " " * 20)
        done.append(slug)
    if args.dry_run:
        print(f"Dry run succeeded: {total_size / 1e6:.0f} MB of data to upload. Supabase was not touched.")
    else:
        print(f"Done ({total_size / 1e6:.0f} MB). Check with: python pipeline/supabase_upload.py check")


def count(url: str, key: str, table: str, city: str | None = None) -> str:
    q = f"{url}/rest/v1/{table}?select=id&limit=1" + (f"&city=eq.{urllib.parse.quote(city)}" if city else "")
    req = urllib.request.Request(q, headers=headers(key) | {"Prefer": "count=exact"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.headers.get("Content-Range", "?").split("/")[-1]


def cmd_check(args) -> None:
    url, key = settings(need_secret=False)
    for t in TABLES:
        print(f"{t:<9}: {count(url, key, t)} rows")
    try:
        for c in known_cities().values():
            n = [count(url, key, t, c["slug"]) for t in TABLES]
            if any(v != "0" for v in n):
                print(f"  {c['name']:<9}: " + ", ".join(f"{v} {LABELS[t]}" for v, t in zip(n, TABLES)))
    except urllib.error.HTTPError:
        print("  (no counts per city: the city column is missing, run 0005_multi_city.sql)")
    # Test route in the centre of Treviso: Piazza dei Signori -> station.
    params = {"start_lon": args.start[0], "start_lat": args.start[1],
              "end_lon": args.end[0], "end_lat": args.end[1]}
    for profile in ("shortest", "wheelchair"):
        res = request("POST", f"{url}/rest/v1/rpc/accessible_route", key, params | {"profile": profile})
        p = res["properties"]
        if not p.get("found"):
            print(f"Route {profile:<10}: not found ({p.get('reason')})")
            continue
        print(f"Route {profile:<10}: {p['length_m']:.0f} m, {len(res['features'])} segments, "
              f"average score {p['avg_score']}, {p['unknown_length_m']:.0f} m without data "
              f"(rated {p['unknown_score']}), {len(p['barriers']['features'])} barriers, "
              f"{p['impassable_segments']} impassable segments")


# Pairs of points that caused problems in the past: they must always give a route.
REGRESSION_ROUTES = [
    # The demo pair: the shortest goes down the steps of Piazza del Duomo.
    ("Gallerie delle Prigioni", (12.2421599, 45.6665887), "Chiesa di San Leonardo", (12.2488036, 45.6657587)),
    ("Porta San Tomaso", (12.251025, 45.67026), "Porta Santi Quaranta", (12.234945, 45.66702)),
    ("Porta Altinia", (12.246897, 45.661436), "Chiesa di San Francesco", (12.247675, 45.668314)),
    ("Chiesa di San Nicolo'", (12.239734, 45.663248), "Chiesa di San Francesco", (12.247675, 45.668314)),
    ("Chiesa di San Francesco", (12.247675, 45.668314), "Chiesa di San Nicolo'", (12.239734, 45.663248)),
    # Paths reachable only by stairs: by wheelchair it snaps to the closest reachable point
    # instead of returning an empty route.
    ("Path reachable only by stairs", (12.2453781, 45.6598884), "Piazza dei Signori", (12.2434, 45.6664)),
]


def cmd_test_routes(_args) -> None:
    """For each pair and profile: a non-empty, continuous route that starts and ends at the
    snapped point (distance from the requested point ~ snap distance), with no
    repeated barriers (one per segment and category)."""
    import math
    url, key = settings(need_secret=False)

    def meters(p, q):
        return math.hypot((p[0] - q[0]) * 111_320 * math.cos(math.radians(q[1])), (p[1] - q[1]) * 110_540)

    failures = 0
    for a_name, a, b_name, b in REGRESSION_ROUTES:
        for profile in ("shortest", "wheelchair"):
            res = request("POST", f"{url}/rest/v1/rpc/accessible_route", key,
                          {"start_lon": a[0], "start_lat": a[1], "end_lon": b[0], "end_lat": b[1],
                           "profile": profile})
            feats, p = res["features"], res["properties"]
            problems = []
            if not feats:
                problems.append(f"empty route ({p.get('reason')})")
            else:
                bars = p["barriers"]["features"]
                keys = [(x["properties"]["segment_id"], x["properties"]["category"]) for x in bars]
                if len(keys) != len(set(keys)):
                    problems.append(f"{len(keys) - len(set(keys))} repeated barriers")
                first, last = feats[0]["geometry"]["coordinates"][0], feats[-1]["geometry"]["coordinates"][-1]
                if abs(meters(first, a) - p["start"]["distance_m"]) > 2:
                    problems.append(f"start at {meters(first, a):.0f} m, snap at {p['start']['distance_m']} m")
                if abs(meters(last, b) - p["end"]["distance_m"]) > 2:
                    problems.append(f"end at {meters(last, b):.0f} m, snap at {p['end']['distance_m']} m")
                gaps = sum(1 for x, y in zip(feats, feats[1:])
                           if meters(x["geometry"]["coordinates"][-1], y["geometry"]["coordinates"][0]) > 0.5)
                if gaps:
                    problems.append(f"{gaps} gaps")
            failures += bool(problems)
            status = "FAILED: " + "; ".join(problems) if problems else "ok"
            n_bar = len(p.get("barriers", {}).get("features", []))
            print(f"{a_name} -> {b_name} [{profile}]: {p.get('length_m', 0):.0f} m, "
                  f"{len(feats)} segments, {n_bar} barriers, snap "
                  f"{(p.get('start') or {}).get('distance_m')}/{(p.get('end') or {}).get('distance_m')} m - {status}")
    if failures:
        raise SystemExit(f"{failures} routes with problems")
    print("All the test routes are ok.")


def parse_point(s: str):
    lon, lat = (float(v) for v in s.split(","))
    return lon, lat


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    sp = sub.add_parser("upload", help="reloads one or more cities (the others stay as they are)")
    sp.add_argument("cities", nargs="*", metavar="city",
                    help="city slugs (treviso, rovigo, ...); without: the city in data/")
    sp.add_argument("--orangepi", action="store_true", help="all the cities in the OrangePI/ folders")
    sp.add_argument("--db-base", default=os.environ.get("VARCO_DB_BASE"),
                    help="folder with the DBs in <base>/<n>/<city>/pipeline.db (default: VARCO_DB_BASE, "
                         "otherwise OrangePI/<n>/<city>/data/)")
    sp.add_argument("--dry-run", action="store_true",
                    help="checks the DBs and prepares the rows without touching Supabase")
    sp.add_argument("--replace", action="store_true", help=argparse.SUPPRESS)  # old option
    sp = sub.add_parser("check", help="counts per city and a test route")
    sp.add_argument("--start", type=parse_point, default=(12.2434, 45.6664), help="lon,lat")
    sp.add_argument("--end", type=parse_point, default=(12.2430, 45.6581), help="lon,lat")
    sub.add_parser("test-routes", help="routing regression test on known pairs of points")
    args = p.parse_args()
    {"upload": cmd_upload, "check": cmd_check, "test-routes": cmd_test_routes}[args.cmd](args)


if __name__ == "__main__":
    main()
