"""Shared runner for the folders OrangePI/1, OrangePI/2, OrangePI/3.

Each folder is assigned to a team member and handles two provincial capitals with that
member's Google key. It is not launched directly: use the run.py of your own folder.

For each city the backend/pipeline/ scripts run with:
  VARCO_ROOT = OrangePI/<n>/<city>    -> DB, images, OSM and export in <city>/data/
  VARCO_CITY = name of the city       -> used in the AI prompts
  VARCO_LON0/LAT0 = bbox centre       -> local projection for the OSM matching
  VARCO_CENTER = town hall (OSM)      -> download and AI proceed from the centre outwards
so the cities never get mixed with each other or with Treviso (backend/data/).

Steps (all resumable):
  check      checks the Google key and the Mapillary token (no quota used)
  download   Mapillary: metadata -> sampling (only inside the boundary) -> images
  screening  AI 1 (gemini-decision-1)
  analysis   AI 2 (Gemma)
  finish     missing positions + the municipality's OSM network + matching + GeoJSON export
  all        one full pass: download, screening, analysis, finish
  loop       full passes without stopping (24/7): when the quota runs out it waits for Google's
             daily reset (midnight Pacific time) and starts again; exits when the work is done
  stats      summary per city and AI requests used today

Daily caps: today's requests are counted from the two cities' DBs (screened_at,
analyzed_at) and each AI step gets --limit with the remaining budget, so the folder never
exceeds the cap even if it is restarted.
"""

from __future__ import annotations

import argparse
import faulthandler
import json
import os
import shutil
import signal
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
PIPELINE = BACKEND / "pipeline"
sys.path.insert(0, str(PIPELINE))
from analysis import DEFAULT_MODEL as GEMMA_MODEL  # noqa: E402
from screening import EXIT_FATAL, EXIT_QUOTA, EXIT_UNAVAILABLE  # noqa: E402
from screening import MODEL as SCREENING_MODEL  # noqa: E402

# Requests per day per key, for the two cities together. Screening API limit:
# 10,000/day; the same is assumed for Gemma. We stay at 80% to keep a margin
# (attempts repeated after errors, clocks out of sync).
DAILY_CAP = {"screening": 8_000, "analysis": 8_000, "lite": 450, "live": 6_000}
DAY_COLUMN = {"screening": "screened_at", "analysis": "analyzed_at", "lite": "analyzed_at",
              "live": "analyzed_at"}
# Second analysis AI, in parallel with Gemma (often in 503 "high demand"): a separate free
# quota of 500 requests/day and 15/min per project, here 450 and 10/min. It takes the photos
# from the outside towards the centre, Gemma from the centre outwards: they don't get in each other's way.
LITE_MODEL = "gemini-3.1-flash-lite"
# Third analysis AI: Live model (WebSocket, transcribed audio response), unlimited requests per
# minute and per day. See pipeline/analysis_live.py; needs python3-websockets.
LIVE_MODEL = "gemini-4-live"
OTHER_MODELS = {"lite": LITE_MODEL, "live": LIVE_MODEL}
# Folder of the key in use. With --aiuta N the key of this folder works on the cities
# of folder N (which already has its own key): HELPER = True and the daily caps count
# only the photos done by this key (columns screen_worker / analysis_worker).
WORKER = ""
HELPER = False
MIN_FREE_GB = 2.0        # below this free space no more images are downloaded
ERROR_PAUSE_S = 30 * 60  # pause after an error (network, Overpass busy...) in loop mode
RESET_MARGIN_S = 10 * 60
LANE_RETRY_S = 10 * 60   # analysis suspended while screening runs: retry after this


def log(msg: str) -> None:
    print(f"[{datetime.now():%Y-%m-%d %H:%M:%S}] {msg}", flush=True)


# keys

def read_env(path: Path) -> dict[str, str]:
    env: dict[str, str] = {}
    if not path.exists():
        return env
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip().strip('"').strip("'")
        if value:
            env[key.strip()] = value
    return env


def gemini_key(team_dir: Path) -> str | None:
    """Key of folder n: GEMINI_API_KEY (or GEMINI_API_KEY<n>) in its .env, otherwise
    GEMINI_API_KEY<n> in backend/.env. Never the generic GEMINI_API_KEY of backend/.env: that
    would end up consuming another member's quota."""
    own = read_env(team_dir / ".env")
    n = team_dir.name
    return (own.get("GEMINI_API_KEY") or own.get(f"GEMINI_API_KEY{n}")
            or read_env(BACKEND / ".env").get(f"GEMINI_API_KEY{n}"))


def team_keys(team_dir: Path, need_gemini: bool, need_mapillary: bool) -> dict[str, str]:
    keys = {}
    key = gemini_key(team_dir)
    if key:
        keys["GEMINI_API_KEY"] = key
    elif need_gemini:
        raise SystemExit(f"Missing Google key for folder {team_dir.name}: put "
                         f"GEMINI_API_KEY{team_dir.name}=... in backend/.env or "
                         f"GEMINI_API_KEY=... in {team_dir / '.env'}")
    token = (read_env(team_dir / ".env").get("MAPILLARY_TOKEN")
             or read_env(BACKEND / ".env").get("MAPILLARY_TOKEN"))
    if token:
        keys["MAPILLARY_TOKEN"] = token
    elif need_mapillary:
        raise SystemExit("MAPILLARY_TOKEN missing: put it in the folder's .env or in backend/.env")
    return keys


# cities and state

def load_cities(team_dir: Path) -> list[dict]:
    return json.loads((team_dir / "citta.json").read_text(encoding="utf-8"))["cities"]


def data_dir(team_dir: Path, city: dict) -> Path:
    return team_dir / city["slug"] / "data"


def db_dir(team_dir: Path, city: dict) -> Path:
    """The city's database folder. With VARCO_DB_BASE (e.g. on the SD card) the DBs live in
    <base>/<folder>/<city>/, while images and the rest stay in data/ (e.g. on the USB stick)."""
    base = os.environ.get("VARCO_DB_BASE")
    return Path(base) / team_dir.name / city["slug"] if base else data_dir(team_dir, city)


def query_city(team_dir: Path, city: dict, sql: str, params=()) -> int:
    """Read-only count on the city's DB (0 if the DB or the column does not exist)."""
    db = db_dir(team_dir, city) / "pipeline.db"
    if not db.exists():
        return 0
    # Normal connection, not mode=ro: in WAL a read-only connection cannot recreate
    # the -wal/-shm files, which SQLite deletes when the last process closes the DB (e.g. after
    # the services are stopped). The query failed and the count was 0: "nothing to do".
    try:
        with closing(sqlite3.connect(db, timeout=60)) as conn:
            return conn.execute(sql, params).fetchone()[0] or 0
    except sqlite3.OperationalError as e:
        if "no such column" in str(e):  # DB not migrated yet (the scripts do it): 0 is correct
            return 0
        log(f"{city['name']}: error reading the DB ({e}), retrying in 30 s")
        time.sleep(30)
        with closing(sqlite3.connect(db, timeout=120)) as conn:
            return conn.execute(sql, params).fetchone()[0] or 0


PENDING_SQL = {
    "download": "SELECT COUNT(*) FROM images WHERE selected = 1 AND download_status = 'pending'",
    "screening": "SELECT COUNT(*) FROM images WHERE selected = 1 AND download_status = 'downloaded' "
                 "AND screen_status = 'pending'",
    "analysis": "SELECT COUNT(*) FROM images WHERE screen_status = 'done' "
                "AND screen_decision IN ('relevant','uncertain') AND analysis_status = 'pending'",
}
# The analyses always do the "relevant" photos first (ORDER BY in the scripts) and then the "uncertain" ones.
# With --only-relevant the "uncertain" ones are skipped entirely.
PENDING_RELEVANT_SQL = PENDING_SQL["analysis"].replace("('relevant','uncertain')", "('relevant')")


def pending_sql(kind: str, a) -> str:
    if kind in OTHER_MODELS:
        kind = "analysis"
    if kind == "analysis" and getattr(a, "only_relevant", False):
        return PENDING_RELEVANT_SQL
    return PENDING_SQL[kind]
FAILED_SQL = ("SELECT COUNT(*) FROM images WHERE screen_status = 'failed' "
              "OR analysis_status = 'failed' OR (selected = 1 AND download_status = 'failed')")
ANALYZED_SQL = "SELECT COUNT(*) FROM images WHERE analysis_status = 'done'"


def quota_day_start(now: datetime) -> datetime:
    """Start (in UTC) of the Google quota day: daily quotas reset at
    midnight Pacific time."""
    try:
        from zoneinfo import ZoneInfo
        local = now.astimezone(ZoneInfo("America/Los_Angeles"))
        return local.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)
    except Exception:  # noqa: BLE001 - no tzdata (e.g. Windows): midnight PST = 08:00 UTC
        start = now.astimezone(timezone.utc).replace(hour=8, minute=0, second=0, microsecond=0)
        return start if start <= now else start - timedelta(days=1)


def next_reset(now: datetime) -> datetime:
    # +25 h always falls on the next day, even on 23- or 25-hour days (daylight saving time).
    return quota_day_start(quota_day_start(now) + timedelta(hours=25))


def used_today(team_dir: Path, cities: list[dict], kind: str) -> int:
    since = quota_day_start(datetime.now(timezone.utc)).isoformat(timespec="seconds")
    col = DAY_COLUMN[kind]
    sql, params = f"SELECT COUNT(*) FROM images WHERE {col} >= ?", [since]
    if kind in OTHER_MODELS:
        sql += " AND analysis_model = ?"
        params.append(OTHER_MODELS[kind])
    elif kind == "analysis":  # Flash-Lite and Live have separate quotas
        sql += " AND (analysis_model IS NULL OR analysis_model NOT IN (?, ?))"
        params += [LITE_MODEL, LIVE_MODEL]
    if WORKER:
        wcol = "screen_worker" if kind == "screening" else "analysis_worker"
        # Photos without a worker date from before --aiuta: the city's own key did them.
        sql += f" AND ({wcol} = ?" + (")" if HELPER else f" OR {wcol} IS NULL)")
        params.append(WORKER)
    return sum(query_city(team_dir, c, sql, tuple(params)) for c in cities)


# running the pipeline scripts

def run(script: str, args: list[str], team_dir: Path, city: dict, keys: dict) -> str:
    """Runs a script for the city. Returns ok | quota | fatal | error."""
    env = {**os.environ, **keys,
           "VARCO_ROOT": str(team_dir / city["slug"]),
           "VARCO_CITY": city["name"],
           "VARCO_LON0": str(city["center"][0]),
           "VARCO_LAT0": str(city["center"][1]),
           "VARCO_CENTER": ",".join(map(str, city["centro"])),
           "VARCO_DB_DIR": str(db_dir(team_dir, city)),
           "VARCO_WORKER": WORKER,
           "PYTHONIOENCODING": "utf-8",
           "PYTHONUNBUFFERED": "1"}
    log(f"{city['name']}: {script} {' '.join(args)}")
    code = subprocess.call([sys.executable, str(PIPELINE / script), *args], cwd=BACKEND, env=env)
    if code == 0:
        return "ok"
    if code == EXIT_QUOTA:
        return "quota"
    if code == EXIT_FATAL:
        log(f"{city['name']}: {script} stopped, key rejected or without quota for the model")
        return "fatal"
    if code == EXIT_UNAVAILABLE:
        log(f"{city['name']}: {script} suspended, model overloaded or network unavailable")
        return "error"
    log(f"{city['name']}: {script} ended with an error (code {code})")
    return "error"


def step_download(team_dir, city, keys, a, cities) -> str:
    free_gb = shutil.disk_usage(team_dir).free / 1e9
    if free_gb < MIN_FREE_GB:
        log(f"{city['name']}: only {free_gb:.1f} GB free, download skipped")
        return "error"
    marker = data_dir(team_dir, city) / ".fetch_ok"
    common = []
    if a.limit:
        common += ["--limit", str(a.limit)]
    if marker.exists() and not a.refetch:
        # Metadata and sampling already done: only the missing images (and the failed ones).
        return run("mapillary_download.py", ["download", "--retry-failed", *common],
                   team_dir, city, keys)
    args = ["run", "--bbox", ",".join(map(str, city["bbox"])),
            "--boundary", str(team_dir / city["boundary"]), "--cell", str(a.cell), *common]
    if a.since:
        args += ["--since", a.since]
    status = run("mapillary_download.py", args, team_dir, city, keys)
    if status == "ok":
        marker.write_text(datetime.now(timezone.utc).isoformat(timespec="seconds"), encoding="utf-8")
    return status


def day_cap(kind: str, a) -> int:
    return {"screening": a.screening_per_day, "analysis": a.analysis_per_day,
            "lite": a.lite_per_day, "live": a.live_per_day}[kind]


def live_available() -> bool:
    import importlib.util  # noqa: PLC0415
    return importlib.util.find_spec("websockets") is not None


def step_ai(kind: str, team_dir, city, keys, a, cities) -> str:
    cap = day_cap(kind, a)
    used = used_today(team_dir, cities, kind)
    left = cap - used
    if left <= 0:
        log(f"{city['name']}: {kind} - daily cap reached ({used}/{cap})")
        return "quota"
    if query_city(team_dir, city, pending_sql(kind, a)) == 0 and not a.retry_failed:
        return "ok"
    n = min(left, a.limit) if a.limit else left
    args = ["run", "--limit", str(n)]
    if kind == "analysis" and a.model:
        args += ["--model", a.model]
    if kind == "lite":
        args += ["--model", LITE_MODEL, "--rpm", "10", "--tpm", "0", "--workers", "2"]
    # Opposite fronts: the city's key does screening and Gemma from the centre and Flash-Lite from the
    # outskirts; the helping key (--aiuta) the other way round. Live goes in random order.
    if (kind == "lite") != HELPER and kind in ("screening", "analysis", "lite"):
        args.append("--farthest-first")
    if kind in ("analysis", "lite", "live") and a.only_relevant:
        args.append("--only-relevant")
    if a.retry_failed:
        args.append("--retry-failed")
    script = {"screening": "screening.py", "live": "analysis_live.py"}.get(kind, "analysis.py")
    status = run(script, args, team_dir, city, keys)
    if status == "ok" and used_today(team_dir, cities, kind) >= cap:
        return "quota"
    return status


def step_screening(team_dir, city, keys, a, cities) -> str:
    return step_ai("screening", team_dir, city, keys, a, cities)


def step_analysis(team_dir, city, keys, a, cities) -> str:
    return step_ai("analysis", team_dir, city, keys, a, cities)


def step_finish(team_dir, city, keys, a, cities, only_if_new: bool = False) -> str:
    analyzed = query_city(team_dir, city, ANALYZED_SQL)
    marker = data_dir(team_dir, city) / ".finish_count"
    if only_if_new and (analyzed == 0 or (marker.exists() and marker.read_text().strip() == str(analyzed))):
        return "ok"
    for script, args in (
        ("mapillary_download.py", ["positions", "--missing"]),
        # OSM area by relation id: exactly the boundary in confini/ (no namesakes).
        ("osm_matching.py", ["download", "--area", city["name"], "--relation", str(city["osm_relation"]),
                             "--bbox", ",".join(map(str, city["bbox"]))]),
        ("osm_matching.py", ["match"]),
        ("osm_matching.py", ["export"]),
    ):
        status = run(script, args, team_dir, city, keys)
        if status != "ok":
            return status
    marker.write_text(str(analyzed), encoding="utf-8")
    return "ok"


def step_stats(team_dir, city, keys, a, cities) -> str:
    for script in ("mapillary_download.py", "screening.py", "analysis.py"):
        run(script, ["stats"], team_dir, city, keys)
    return "ok"


STEPS = {"download": step_download, "screening": step_screening, "analysis": step_analysis,
         "finish": step_finish, "stats": step_stats}


# check

def http_status(url: str, headers: dict) -> tuple[int, str]:
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=30) as r:
            return r.status, ""
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")[:200]
    except (urllib.error.URLError, TimeoutError) as e:
        return 0, str(e)


def cmd_check(team_dir: Path, cities: list[dict], a) -> int:
    ok = True
    key = gemini_key(team_dir.parent / WORKER if WORKER else team_dir)  # with --aiuta: the key in use
    if not key:
        log(f"Google key: MISSING (GEMINI_API_KEY{team_dir.name} in backend/.env)")
        ok = False
    else:
        others = {n: gemini_key(team_dir.parent / n) for n in sorted(d.name for d in team_dir.parent.iterdir()
                                if (d / "citta.json").exists()) if n not in (team_dir.name, WORKER)}
        same = [n for n, k in others.items() if k == key]
        if same:
            log(f"WARNING: folder {team_dir.name} uses the same key as folder "
                f"{', '.join(same)}: the quota would be shared")
        for model in (SCREENING_MODEL, a.model or GEMMA_MODEL, LITE_MODEL):
            code, body = http_status(f"https://generativelanguage.googleapis.com/v1beta/models/{model}",
                                     {"x-goog-api-key": key})
            log(f"Google key, model {model}: "
                f"{'OK' if code == 200 else f'HTTP {code} {body}'}")
            ok &= code == 200
    if a.live_per_day > 0:
        log(f"Live ({LIVE_MODEL}): websockets library "
            f"{'OK' if live_available() else 'MISSING (sudo apt install python3-websockets)'}")
    token = team_keys(team_dir, False, False).get("MAPILLARY_TOKEN")
    if not token:
        log("Mapillary token: MISSING")
        ok = False
    else:
        lon, lat = cities[0]["center"]
        bbox = f"{lon - 0.001},{lat - 0.001},{lon + 0.001},{lat + 0.001}"
        code, body = http_status("https://graph.mapillary.com/images?" + urllib.parse.urlencode(
            {"bbox": bbox, "fields": "id", "limit": 1}), {"Authorization": f"OAuth {token}"})
        log(f"Mapillary token: {'OK' if code == 200 else f'HTTP {code} {body}'}")
        ok &= code == 200
    free_gb = shutil.disk_usage(team_dir).free / 1e9
    log(f"Free space: {free_gb:.1f} GB (images take ~100 KB each)")
    for kind in DAILY_CAP:
        cap = day_cap(kind, a)
        log(f"{kind}: {used_today(team_dir, load_cities(team_dir), kind)}/{cap} requests today "
            f"(reset {next_reset(datetime.now(timezone.utc)).astimezone():%d/%m %H:%M} local time)")
    return 0 if ok else EXIT_FATAL


# full pass and loop

def pending(team_dir: Path, cities: list[dict], a=None) -> dict[str, int]:
    return {k: sum(query_city(team_dir, c, pending_sql(k, a)) for c in cities) for k in PENDING_SQL}


def cycle(team_dir: Path, cities: list[dict], all_cities: list[dict], keys: dict, a) -> str:
    """One full pass. Returns done (nothing to do), quota (wait for the reset), error
    (retry later), partial (work left because of --limit) or fatal."""
    # When helping (--aiuta) download and OSM network stay with the city's folder.
    results = [] if HELPER else [step_download(team_dir, c, keys, a, all_cities) for c in cities]
    # Screening and analysis in parallel: they are separate quotas and models. In series Gemma sat
    # idle every morning for hours, until screening reached its daily cap.
    # The analysis takes the photos that have already been screened; new ones on the next pass.
    kinds = ["screening", "analysis"] + (["lite"] if a.lite_per_day > 0 else [])
    if a.live_per_day > 0:
        if live_available():
            kinds.append("live")
        else:
            log("Live skipped: python3-websockets missing (sudo apt install python3-websockets)")
    busy: set[str] = set()   # steps that are working right now (not waiting)
    lock = threading.Lock()

    def lane(kind: str) -> list[str]:
        # The pass ends when all the steps have finished: screening lasts hours and a
        # Live pass even longer. An analysis that is suspended (503, network) or finishes
        # its list does not sit idle until then: it retries every 10 minutes while another
        # step is working, and also takes the photos that have just been screened.
        while True:
            with lock:
                busy.add(kind)
            try:
                res = [step_ai(kind, team_dir, c, keys, a, all_cities) for c in cities]
            finally:
                with lock:
                    busy.discard(kind)
            if kind == "screening" or "fatal" in res or "quota" in res or a.limit:
                return res
            time.sleep(LANE_RETRY_S)
            with lock:
                if not busy:  # nobody else is working: the pass is closed
                    return res

    with ThreadPoolExecutor(max_workers=len(kinds)) as pool:
        futs = [pool.submit(lane, kind) for kind in kinds]
        for f in futs:
            results += f.result()
    if "fatal" in results:
        return "fatal"
    if not HELPER:
        results += [step_finish(team_dir, c, keys, a, all_cities, only_if_new=True) for c in cities]
    left = pending(team_dir, cities, a)
    log(f"To do: {left['download']} download, {left['screening']} screening, "
        f"{left['analysis']} analysis")
    if not any(left.values()):
        return "done"
    # "error" before "quota": if screening has used up its quota but the analysis is only suspended
    # (Gemma overloaded), retry in 30 minutes instead of sleeping until tomorrow's reset.
    # The next pass immediately skips the steps already at their cap, so it wastes no requests.
    if "error" in results:
        return "error"
    return "quota" if "quota" in results else "partial"


def sleep_until(when: datetime) -> None:
    log(f"Pausing until {when.astimezone():%d/%m %H:%M} (local time)")
    while (left := (when - datetime.now(timezone.utc)).total_seconds()) > 0:
        time.sleep(min(left, 600))


def cmd_loop(team_dir: Path, cities: list[dict], all_cities: list[dict], keys: dict, a) -> int:
    retried = False
    while True:
        status = cycle(team_dir, cities, all_cities, keys, a)
        if status == "fatal":
            return EXIT_FATAL
        if status == "done":
            failed = sum(query_city(team_dir, c, FAILED_SQL) for c in cities)
            if failed and not retried:
                log(f"All done except {failed} failed images: one last pass to retry them")
                retried = a.retry_failed = True
                continue
            log("Work completed for " + ", ".join(c["name"] for c in cities))
            return 0
        now = datetime.now(timezone.utc)
        if status == "quota":
            sleep_until(next_reset(now) + timedelta(seconds=RESET_MARGIN_S))
        else:  # error or partial: retry shortly
            sleep_until(now + timedelta(seconds=ERROR_PAUSE_S))


def lock_folder(team_dir: Path):
    """Only one runner per folder: two processes would make the same requests twice."""
    f = open(team_dir / ".lock", "a+")
    try:
        f.seek(0)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        raise SystemExit(f"Folder {team_dir.name} is already being processed by another run.py")
    return f


def main(team_dir: Path) -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("step", nargs="?", default="all", choices=["all", "loop", "check", *STEPS])
    p.add_argument("--city", help="work on a single city (slug, e.g. rovigo)")
    p.add_argument("--since", default="2019-01-01", help="discard older photos (default 2019-01-01)")
    p.add_argument("--cell", type=float, default=12.0, help="sampling: cell side in metres")
    p.add_argument("--refetch", action="store_true",
                   help="redo metadata and sampling even if already completed")
    p.add_argument("--limit", type=int, help="at most N images per step (for trials)")
    p.add_argument("--model", help=f"Gemma: model (default {GEMMA_MODEL})")
    p.add_argument("--retry-failed", action="store_true", help="also retry the failed ones")
    p.add_argument("--only-relevant", action="store_true",
                   help="analyse only the 'relevant' photos (default: the 'relevant' ones first, then the "
                        "'uncertain' ones)")
    p.add_argument("--screening-per-day", type=int, default=DAILY_CAP["screening"],
                   help=f"cap on screening requests/day (default {DAILY_CAP['screening']})")
    p.add_argument("--analysis-per-day", type=int, default=DAILY_CAP["analysis"],
                   help=f"cap on analysis requests/day (default {DAILY_CAP['analysis']})")
    p.add_argument("--live-per-day", type=int, default=DAILY_CAP["live"],
                   help=f"extra analyses with {LIVE_MODEL} (Live API), per day (default "
                        f"{DAILY_CAP['live']}, 0 = off)")
    p.add_argument("--lite-per-day", type=int, default=DAILY_CAP["lite"],
                   help=f"extra analyses with {LITE_MODEL}, per day (default "
                        f"{DAILY_CAP['lite']}, 0 = Gemma only)")
    p.add_argument("--aiuta", metavar="N",
                   help="help folder N: use this folder's key (whose cities are done) for screening "
                        "and analysis of folder N's cities, alongside folder N's own key")
    a = p.parse_args()
    # Diagnostics: `kill -USR1 <pid>` writes to the journal where each runner thread is.
    if hasattr(signal, "SIGUSR1"):
        faulthandler.register(signal.SIGUSR1, all_threads=True)

    global WORKER, HELPER
    WORKER = team_dir.name
    key_dir = team_dir
    if a.aiuta:
        target = team_dir.parent / str(a.aiuta)
        if not (target / "citta.json").exists() or target == team_dir:
            raise SystemExit(f"--aiuta {a.aiuta}: invalid folder")
        HELPER = True
        log(f"Folder {team_dir.name} helping folder {target.name}")
        team_dir = target
    all_cities = load_cities(team_dir)
    cities = all_cities
    if a.city:
        cities = [c for c in all_cities if c["slug"] == a.city.lower()]
        if not cities:
            raise SystemExit(f"City '{a.city}' is not assigned to folder {team_dir.name}")
    log(f"Folder {team_dir.name}: {', '.join(c['name'] for c in cities)} -> {a.step}")

    if a.step == "check":
        sys.exit(cmd_check(team_dir, cities, a))
    if a.step == "stats":
        for c in cities:
            if (db_dir(team_dir, c) / "pipeline.db").exists():
                step_stats(team_dir, c, {}, a, all_cities)
            else:
                log(f"{c['name']}: not started yet")
        for kind in DAILY_CAP:
            log(f"{kind}: {used_today(team_dir, all_cities, kind)} requests today (Google quota day)")
        return

    need_gemini = a.step in ("all", "loop", "screening", "analysis")
    need_mapillary = a.step in ("all", "loop", "download", "finish")
    keys = team_keys(key_dir, need_gemini, need_mapillary)
    _lock = lock_folder(key_dir)  # noqa: F841 - stays open until exit
    try:
        if a.step == "loop":
            sys.exit(cmd_loop(team_dir, cities, all_cities, keys, a))
        if a.step == "all":
            status = cycle(team_dir, cities, all_cities, keys, a)
            if status == "quota":
                log("Daily cap or quota reached: run again after the reset (or use 'loop')")
            elif status == "partial":
                log("Stopped by --limit: run again to continue")
            sys.exit({"fatal": EXIT_FATAL, "error": 1}.get(status, 0))
        results = [STEPS[a.step](team_dir, c, keys, a, all_cities) for c in cities]
        sys.exit(EXIT_FATAL if "fatal" in results else 1 if "error" in results else 0)
    except KeyboardInterrupt:
        log("Interrupted: run the same command again to resume")
        sys.exit(130)
