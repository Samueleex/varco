"""AI 2 - Barrier analysis with Gemma 4 (Gemini API, generateContent).

Takes the images that screening judged relevant or uncertain (relevant ones
first) and for each one asks Gemma for a JSON with:
  - type of pedestrian route in the frame
  - list of barriers: category, severity 1-5, confidence, position, description
  - overall accessibility score 1-5
The response is constrained by a JSON schema, so categories and fields are fixed.
The barriers go into the `barriers` table, the summary into the `images` table.

Examples (from backend/):
  python pipeline/analysis.py run --limit 10        # trial
  python pipeline/analysis.py run                   # all the ones to do
  python pipeline/analysis.py run --model gemma-4-31b-it
  python pipeline/analysis.py stats
  python pipeline/analysis.py show -n 5             # a few analyses to check
"""

from __future__ import annotations

import argparse
import base64
import json
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import CITY, DB_PATH, ROOT, WORKER, connect, nearest_first, require_env  # noqa: E402
from screening import (EXIT_FATAL, EXIT_QUOTA, EXIT_UNAVAILABLE,  # noqa: E402
                       DailyQuotaExceeded, FatalApiError, RateLimiter, ServiceUnavailable,
                       check_fatal, describe_429, is_daily_quota, retry_after, retry_log)

API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"
DEFAULT_MODEL = "gemma-4-26b-a4b-it"

# Conservative pace (the pipeline runs 24/7 on an Orange Pi). In the December 2026 tests Gemma 4
# often answered 503 ("high demand") and some per-minute 429s even at ~30 requests/min with 8
# threads: here 15 requests/min (one every 4 s), 15,000 tokens/min (~850 total tokens per photo,
# input + output) and 4 threads. That is enough: screening (8,000/day) produces fewer than 8,000 photos
# to analyse, and 15/min does 8,000 in under 9 hours. Daily cap: the OrangePI/ runner.
DEFAULT_RPM = 15
DEFAULT_TPM = 15_000
DEFAULT_WORKERS = 4

# Barrier categories: DB, API and frontend use the same ones.
CATEGORIES = {
    "damaged_surface":    "broken, cracked or potholed pavement; loose or very uneven paving, "
                          "cobblestones or porphyry setts that make wheels jolt",
    "high_curb":          "curb or step between sidewalk and road without a ramp where one is needed",
    "missing_ramp":       "pedestrian crossing or sidewalk end with no curb ramp",
    "stairs":             "steps or stairs on the route with no visible ramp or lift alternative",
    "narrow_passage":     "usable width too narrow for a wheelchair (under about 90 cm)",
    "obstacle":           "cars, scooters or bikes parked on the sidewalk, poles, signs, bins, "
                          "planters, cafe tables or other objects blocking the route",
    "steep_slope":        "ramp or sidewalk with an excessive slope or cross-slope",
    "no_sidewalk":        "no sidewalk: pedestrians must walk on the roadway",
    "difficult_crossing": "missing, faded, very long or dangerous pedestrian crossing",
    "other":              "any other barrier for people with reduced mobility",
}
ROUTE_TYPES = ["sidewalk", "crossing", "pedestrian_zone", "portico", "shared_path",
               "road_without_sidewalk", "other", "none"]
POSITIONS = ["left", "center", "right"]

PROMPT = f"""You are an accessibility auditor. The photo is a street-level image from Mapillary \
taken in {CITY}, Italy. Assess the pedestrian route visible in the photo for people in a \
wheelchair, with a walker or with a stroller.

Report only barriers you can actually see. Do not guess about things outside the frame and \
do not report the same barrier twice. If the route looks fine, return an empty barriers list.

Barrier categories:
{chr(10).join(f"- {k}: {v}" for k, v in CATEGORIES.items())}

severity (per barrier):
1 = minor discomfort, 2 = slows down or needs care, 3 = difficult without help,
4 = very hard or risky, 5 = impassable in a wheelchair.

confidence (per barrier): 0.0-1.0, how sure you are the barrier is really there.
position (per barrier): where it is in the frame: left, center or right.

overall_accessibility for the visible route:
5 = fully accessible, 4 = minor issues, 3 = accessible with difficulty,
2 = hardly accessible, 1 = not accessible.

route_type: the main pedestrian route in the photo ({", ".join(ROUTE_TYPES)}).

Write every description and the summary in Italian, max 25 words each."""

RESPONSE_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "route_type": {"type": "STRING", "enum": ROUTE_TYPES},
        "barriers": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "category": {"type": "STRING", "enum": list(CATEGORIES)},
                    "severity": {"type": "INTEGER"},
                    "confidence": {"type": "NUMBER"},
                    "position": {"type": "STRING", "enum": POSITIONS},
                    "description": {"type": "STRING"},
                },
                "required": ["category", "severity", "confidence", "position", "description"],
            },
        },
        "overall_accessibility": {"type": "INTEGER"},
        "summary": {"type": "STRING"},
    },
    "required": ["route_type", "barriers", "overall_accessibility", "summary"],
}


# API

def call_gemma(image_path: Path, model: str, api_key: str, limiter: RateLimiter,
               retries: int = 6) -> tuple[dict, int]:
    """Returns (the model's JSON response, total tokens)."""
    body = json.dumps({
        "contents": [{"parts": [
            {"text": PROMPT},
            {"inline_data": {"mime_type": "image/jpeg",
                             "data": base64.b64encode(image_path.read_bytes()).decode()}},
        ]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "responseSchema": RESPONSE_SCHEMA,
            "temperature": 0.2,
        },
    }).encode()
    req = urllib.request.Request(f"{API_BASE}/{model}:generateContent", data=body, headers={
        "x-goog-api-key": api_key, "Content-Type": "application/json"})

    last_err = ""
    transient = True  # the last error depends on the service (503, 429, network), not on the image
    for attempt in range(retries + 1):
        slot = limiter.acquire(1200)
        try:
            with urllib.request.urlopen(req, timeout=180) as resp:
                data = json.load(resp)
            tokens = data.get("usageMetadata", {}).get("totalTokenCount", 0)
            limiter.settle(slot, tokens)
            cand = (data.get("candidates") or [{}])[0]
            text = "".join(p.get("text", "") for p in cand.get("content", {}).get("parts", [])
                           if not p.get("thought"))
            if not text:
                raise ValueError(f"empty response (finishReason={cand.get('finishReason')})")
            return json.loads(text), tokens
        except urllib.error.HTTPError as e:
            err = e.read().decode("utf-8", "replace")
            msg = err[:500]
            last_err = f"HTTP {e.code}: {msg}"
            check_fatal(e.code, err)
            transient = True
            if e.code == 429:
                if is_daily_quota(err):
                    raise DailyQuotaExceeded(msg) from e
                if attempt < retries:
                    wait = retry_after(err, 15 * (attempt + 1))
                    retry_log(image_path, describe_429(err), wait)
                    time.sleep(wait)
                continue
            if e.code in (500, 502, 503, 504):  # 503 = model overloaded: wait and retry
                if attempt < retries:
                    wait = min(5 * 2 ** attempt, 120)
                    retry_log(image_path, f"HTTP {e.code}", wait)
                    time.sleep(wait)
                continue
            raise RuntimeError(last_err) from e
        except (ValueError, json.JSONDecodeError) as e:  # malformed JSON: retry
            last_err = f"Invalid JSON: {e}"
            transient = False
            if attempt < retries:
                retry_log(image_path, "invalid JSON", 2)
                time.sleep(2)
            continue
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            last_err = f"Network error: {e}"
            transient = True
            if attempt < retries:
                wait = min(5 * 2 ** attempt, 60)
                retry_log(image_path, f"network error ({e})", wait)
                time.sleep(wait)
            continue
    if transient:
        raise ServiceUnavailable(f"Too many attempts. Last error: {last_err}")
    raise RuntimeError(f"Too many attempts. Last error: {last_err}")


def clean(result: dict) -> dict:
    """Normalises the response: out-of-range values or unknown categories."""
    def clamp(v, lo, hi, default):
        try:
            return max(lo, min(hi, type(default)(v)))
        except (TypeError, ValueError):
            return default

    barriers = []
    for b in result.get("barriers") or []:
        barriers.append({
            "category": b.get("category") if b.get("category") in CATEGORIES else "other",
            "severity": clamp(b.get("severity"), 1, 5, 3),
            "confidence": clamp(b.get("confidence"), 0.0, 1.0, 0.5),
            "position": b.get("position") if b.get("position") in POSITIONS else None,
            "description": (b.get("description") or "").strip(),
        })
    route = result.get("route_type")
    return {
        "route_type": route if route in ROUTE_TYPES else "other",
        "barriers": barriers,
        "overall_accessibility": clamp(result.get("overall_accessibility"), 1, 5, 3),
        "summary": (result.get("summary") or "").strip(),
    }


def save_analysis(conn, image_id: str, model: str, raw: dict, r: dict, tokens: int, now: str) -> None:
    """Saves the analysis of a photo (r = clean(raw)). Also used by analysis_live.py."""
    conn.execute("DELETE FROM barriers WHERE image_id = ?", (image_id,))
    conn.executemany(
        "INSERT INTO barriers (image_id, category, severity, confidence, position, "
        "description) VALUES (?, ?, ?, ?, ?, ?)",
        [(image_id, b["category"], b["severity"], b["confidence"], b["position"],
          b["description"]) for b in r["barriers"]])
    conn.execute(
        """UPDATE images SET analysis_status='done', analysis_model=?, route_type=?,
           accessibility=?, n_barriers=?, analysis_summary=?, analysis_raw=?,
           analysis_tokens=?, analysis_error=NULL, analyzed_at=?, analysis_worker=? WHERE id=?""",
        (model, r["route_type"], r["overall_accessibility"], len(r["barriers"]),
         r["summary"], json.dumps(raw, ensure_ascii=False), tokens, now, WORKER, image_id))


def already_done(image_id: str) -> bool:
    """Another model running in parallel (Gemma, Flash-Lite, Live) may have done it already: the work
    lists are taken only once at the start, so when the fronts meet the photo is skipped."""
    with closing(sqlite3.connect(DB_PATH, timeout=60)) as c:
        r = c.execute("SELECT analysis_status FROM images WHERE id = ?", (image_id,)).fetchone()
    return bool(r) and r[0] == "done"


# commands

def cmd_run(args) -> None:
    api_key = require_env("GEMINI_API_KEY")
    conn = connect()
    statuses = "('pending','failed')" if args.retry_failed else "('pending')"
    decisions = "('relevant')" if args.only_relevant else "('relevant','uncertain')"
    q = (f"SELECT id, file_path FROM images WHERE screen_status = 'done' "
         f"AND screen_decision IN {decisions} AND analysis_status IN {statuses} "
         f"ORDER BY screen_decision = 'relevant' DESC, {nearest_first('id')}"
         f"{' DESC' if args.farthest_first else ''}")
    if args.limit:
        q += f" LIMIT {int(args.limit)}"
    todo = conn.execute(q).fetchall()
    print(f"Analysing {len(todo)} images with {args.model} "
          f"({args.workers} threads, max {args.rpm} requests/min)")
    if not todo:
        return

    limiter = RateLimiter(args.rpm, args.tpm or 10**12)
    stop = threading.Event()

    def work(row):
        if stop.is_set() or already_done(row["id"]):
            return row["id"], None, 0, "skipped"
        try:
            raw, tokens = call_gemma(ROOT / row["file_path"], args.model, api_key, limiter)
            return row["id"], (raw, clean(raw)), tokens, None
        except DailyQuotaExceeded as e:
            stop.set()
            return row["id"], None, 0, f"QUOTA:{e}"
        except FatalApiError as e:
            stop.set()
            return row["id"], None, 0, f"FATAL:{e}"
        except ServiceUnavailable as e:
            stop.set()
            return row["id"], None, 0, f"UNAVAILABLE:{e}"
        except Exception as e:  # noqa: BLE001 - malformed responses too: the image fails
            return row["id"], None, 0, f"{type(e).__name__}: {e}"

    ok = failed = n_barriers = total_tokens = 0
    quota = fatal = unavailable = None
    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = [pool.submit(work, r) for r in todo]
        try:
            for i, fut in enumerate(as_completed(futures), 1):
                image_id, result, tokens, err = fut.result()
                now = datetime.now(timezone.utc).isoformat(timespec="seconds")
                if result is not None:
                    raw, r = result
                    ok += 1
                    n_barriers += len(r["barriers"])
                    total_tokens += tokens
                    save_analysis(conn, image_id, args.model, raw, r, tokens, now)
                elif err.startswith("QUOTA:"):
                    quota = err[6:]
                elif err.startswith("FATAL:"):
                    fatal = err[6:]
                elif err.startswith("UNAVAILABLE:"):
                    unavailable = err[12:]
                elif err != "skipped":
                    failed += 1
                    conn.execute("UPDATE images SET analysis_status='failed', analysis_error=?, "
                                 "analyzed_at=?, analysis_worker=? WHERE id=?",
                                 (err[:1000], now, WORKER, image_id))
                # Commit after every photo: screening and analysis write to the same DB in parallel and
                # a transaction kept open for minutes (Gemma 503s) blocked the other process.
                conn.commit()
                if i % 10 == 0 or i == len(todo):
                    rate = i / max(time.monotonic() - started, 1) * 60
                    print(f"  {i}/{len(todo)}  ok {ok}, failed {failed}, barriers {n_barriers}, "
                          f"~{rate:.0f} img/min, {total_tokens} tokens")
        except KeyboardInterrupt:
            stop.set()
            print("\nInterrupted: saving and closing (run the same command again to resume)...")
            for f in futures:
                f.cancel()
    conn.commit()
    print(f"Done: {ok} analysed, {failed} failed, {n_barriers} barriers, {total_tokens} tokens")
    if failed:
        print("  Run again with --retry-failed to retry the failed ones.")
    if fatal:
        print(f"STOP: {fatal}")
        sys.exit(EXIT_FATAL)
    if quota:
        print(f"Daily quota exhausted: run again after the reset to continue. ({quota[:200]})")
        sys.exit(EXIT_QUOTA)
    if unavailable:
        print(f"Service unavailable, the images stay to do: {unavailable[:300]}")
        sys.exit(EXIT_UNAVAILABLE)


def cmd_stats(_args) -> None:
    conn = connect()
    for status, n in conn.execute(
            "SELECT analysis_status, COUNT(*) FROM images WHERE screen_decision IN "
            "('relevant','uncertain') GROUP BY 1"):
        print(f"Analysis {status:<8}: {n}")
    print("Accessibility (1 = not accessible, 5 = fully accessible):")
    for score, n in conn.execute("SELECT accessibility, COUNT(*) FROM images "
                                 "WHERE analysis_status='done' GROUP BY 1 ORDER BY 1"):
        print(f"  {score}: {n}")
    print("Barriers by category (n, average severity):")
    for cat, n, sev in conn.execute("SELECT category, COUNT(*), AVG(severity) FROM barriers "
                                    "GROUP BY 1 ORDER BY 2 DESC"):
        print(f"  {cat:<19} {n:>5}  {sev:.1f}")


def cmd_show(args) -> None:
    conn = connect()
    for img in conn.execute("SELECT id, file_path, route_type, accessibility, analysis_summary "
                            "FROM images WHERE analysis_status='done' ORDER BY RANDOM() LIMIT ?",
                            (args.n,)).fetchall():
        print(f"\n{img['file_path']}  [{img['route_type']}, accessibility {img['accessibility']}/5]")
        print(f"  {img['analysis_summary']}")
        for b in conn.execute("SELECT category, severity, confidence, position, description "
                              "FROM barriers WHERE image_id=?", (img["id"],)):
            print(f"  - {b[0]} (severity {b[1]}, conf {b[2]:.2f}, {b[3]}): {b[4]}")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    sp = sub.add_parser("run", help="analyses the images to do")
    sp.add_argument("--model", default=DEFAULT_MODEL,
                    help=f"default {DEFAULT_MODEL}; alternative gemma-4-31b-it")
    sp.add_argument("--limit", type=int, help="at most N images")
    sp.add_argument("--workers", type=int, default=DEFAULT_WORKERS)
    sp.add_argument("--rpm", type=int, default=DEFAULT_RPM,
                    help=f"requests per minute (default {DEFAULT_RPM})")
    sp.add_argument("--tpm", type=int, default=DEFAULT_TPM,
                    help=f"total tokens per minute (default {DEFAULT_TPM}, 0 = no limit)")
    sp.add_argument("--only-relevant", action="store_true", help="skip the uncertain ones")
    sp.add_argument("--retry-failed", action="store_true")
    sp.add_argument("--farthest-first", action="store_true",
                    help="from the outskirts towards the centre (for a second model in parallel)")

    sub.add_parser("stats", help="summary")
    sp = sub.add_parser("show", help="shows a few analyses")
    sp.add_argument("-n", type=int, default=5)

    args = p.parse_args()
    {"run": cmd_run, "stats": cmd_stats, "show": cmd_show}[args.cmd](args)


if __name__ == "__main__":
    main()
