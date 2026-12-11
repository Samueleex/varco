"""AI 1 - Image screening with the Gemini Decisions API (gemini-decision-1).

For each downloaded image it asks the model two things:
  1. is a useful pedestrian route visible (sidewalk, crossing, ramp,
     portico, pedestrian zone...)?  -> clear / partial / none
  2. is the photo usable (sharp, well exposed, not covered by the dashboard)?
The model returns probabilities; the final decision
(relevant / uncertain / irrelevant) is computed here with adjustable thresholds.
The probabilities stay in the DB: to change the thresholds use `decide`,
without redoing any API call.

Only the relevant and uncertain images go on to AI 2 (Gemma).

Examples (from backend/):
  python pipeline/screening.py run --limit 20       # try on 20 images
  python pipeline/screening.py run                  # all the ones to do
  python pipeline/screening.py stats
  python pipeline/screening.py show irrelevant -n 10  # check a few results by hand
  python pipeline/screening.py decide --relevant 0.7  # recompute with other thresholds
"""

from __future__ import annotations

import argparse
import base64
import json
import re
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import CITY, DB_PATH, ROOT, WORKER, connect, nearest_first, require_env  # noqa: E402

API_URL = "https://generativelanguage.googleapis.com/v1beta/decisions"
MODEL = "gemini-decision-1"

# API limits per Google project: 200 requests/min, 50,000 tokens/min, 10,000 requests/day.
# The pipeline runs 24/7 (Orange Pi): by default it stays at half the per-minute limits. The daily
# cap (80%) is enforced by the OrangePI/ runner, which passes --limit with the remaining budget.
DEFAULT_RPM = 100
DEFAULT_TPM = 25_000
EST_TOKENS = 750  # estimate per request before the real value is known (measured: ~710)

# Exit codes read by the OrangePI/ runner.
EXIT_UNAVAILABLE = 69  # model overloaded (503) or network down: retry in a while
EXIT_QUOTA = 75   # daily quota exhausted: resume after the reset (midnight Pacific time)
EXIT_FATAL = 78   # key rejected or without quota for the model: no point retrying

# Default thresholds for the decision.
DEFAULT_THRESHOLDS = {
    "relevant": 0.6,    # minimum p(clear route) for 'relevant'
    "none": 0.6,        # p(no route) from which to discard
    "usable": 0.5,      # minimum p(usable photo) for 'relevant'
    "min_usable": 0.3,  # below this the photo is discarded anyway
}

CONTEXT = (
    f"Street-level photo from Mapillary, taken in {CITY}, Italy. It is screened for an "
    "accessibility map for wheelchair users and people with reduced mobility: a second, "
    "more detailed model will later look for barriers on pedestrian routes, so this photo "
    "is only useful if it shows such a route well enough to inspect it."
)

QUESTIONS = {
    "pedestrian_route": {
        "type": "choice",
        "instructions": (
            "Does the photo show a pedestrian route that a person in a wheelchair, with a "
            "walker or with a stroller would use? Pedestrian routes include sidewalks, "
            "pedestrian crossings and zebra crossings, curbs and curb ramps, footpaths, "
            "porticoes and arcades, pedestrian squares and zones, shared cycle-pedestrian "
            "paths, steps or ramps in walking areas, building entrances and underpasses. "
            "A route that is blocked, damaged or interrupted still counts."
        ),
        "criteria": {
            "clear": "A pedestrian route is clearly visible, close and large enough in the "
                     "frame to judge its surface, width, curbs or obstacles.",
            "partial": "A pedestrian route is visible but small, distant, mostly hidden, or "
                       "it is unclear whether the space is meant for pedestrians.",
            "none": "No pedestrian route is visible: only roadway, motorway, countryside, "
                    "fields, parking with no walkway, walls, sky or bare ground.",
        },
    },
    "image_usable": {
        "type": "noul",
        "instructions": (
            "Is the photo usable for a visual inspection of the ground and the street: "
            "reasonably sharp, well exposed, and not dominated by a vehicle dashboard, hood, "
            "windshield reflections, a finger or another close-up obstruction?"
        ),
        "criteria": {
            "true_description": "Sharp enough and well exposed; the street scene is clearly visible.",
            "false_description": "Blurred, too dark or overexposed, or mostly covered by an obstruction.",
        },
    },
}


# rate limiter

class RateLimiter:
    """Sliding 60 s window over requests and tokens, shared between threads, plus a
    minimum interval of 60/rpm seconds between two requests: no bursts (8 threads starting
    together), which Google rejects with 429 even when the minute is below the limit."""

    def __init__(self, rpm: int, tpm: int):
        self.rpm, self.tpm = rpm, tpm
        self.gap = 60.0 / rpm if rpm else 0.0
        self.next_at = 0.0
        self.events: deque[list] = deque()  # [timestamp, tokens]
        self.lock = threading.Lock()

    def acquire(self, est_tokens: int) -> list:
        while True:
            with self.lock:
                now = time.monotonic()
                while self.events and now - self.events[0][0] > 60:
                    self.events.popleft()
                used = sum(e[1] for e in self.events)
                window_ok = len(self.events) < self.rpm and used + est_tokens <= self.tpm
                if window_ok and now >= self.next_at:
                    entry = [now, est_tokens]
                    self.events.append(entry)
                    self.next_at = now + self.gap
                    return entry
                if window_ok:
                    wait = self.next_at - now
                else:
                    wait = 60 - (now - self.events[0][0]) + 0.05 if self.events else 0.5
            time.sleep(min(max(wait, 0.05), 5))

    def settle(self, entry: list, real_tokens: int) -> None:
        with self.lock:
            entry[1] = real_tokens


class DailyQuotaExceeded(Exception):
    pass


class ServiceUnavailable(Exception):
    """Attempts exhausted because of model overload (503), per-minute 429 or network: it is not
    the image's fault, so it stays to do and the pass stops to retry later."""


class FatalApiError(Exception):
    """Key rejected, invalid or without quota for the model: stop immediately instead of
    marking all the remaining images as failed."""


def is_daily_quota(body: str) -> bool:
    """429 for the daily quota (quotaId ...PerDay...). The whole response is checked:
    the quotaId can be beyond the first 500 characters."""
    b = body.lower().replace(" ", "")
    return "perday" in b or "daily" in b


def retry_after(body: str, default: float) -> float:
    """Wait suggested by Google in the 429 (RetryInfo.retryDelay, e.g. "23s"), if present."""
    m = re.search(r'"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"', body)
    return max(default, float(m.group(1)) + 1) if m else default


def describe_429(body: str) -> str:
    """Which quota was exceeded (quotaId and value, if Google sends them)."""
    qid = re.search(r'"quotaId"\s*:\s*"([^"]+)"', body)
    val = re.search(r'"quotaValue"\s*:\s*"?(\d+)', body)
    if not qid:
        return "HTTP 429"
    return f"HTTP 429 {qid.group(1)}" + (f" (limit {val.group(1)})" if val else "")


def retry_log(image_path: Path, reason: str, wait: float) -> None:
    """One line for each new attempt: on an Orange Pi left on its own it is the only way to
    understand why the pace drops (429, model overloaded, network)."""
    print(f"  {image_path.name}: {reason}, retrying in {wait:.0f} s", flush=True)


def check_fatal(code: int, body: str) -> None:
    if (code in (401, 403)
            or (code == 400 and ("API_KEY_INVALID" in body or "API key not valid" in body))
            or (code == 429 and re.search(r"limit:\s*0\b", body))):
        raise FatalApiError(f"Gemini key rejected or without quota (HTTP {code}): {body[:400]}")


# API

def call_decisions(image_path: Path, api_key: str, resolution: str, limiter: RateLimiter,
                   retries: int = 4) -> dict:
    img_b64 = base64.b64encode(image_path.read_bytes()).decode()
    body = json.dumps({
        "model": MODEL,
        "input": [
            {"type": "text", "text": CONTEXT},
            {"type": "image", "data": img_b64, "mime_type": "image/jpeg", "resolution": resolution},
        ],
        "questions": QUESTIONS,
    }).encode()
    req = urllib.request.Request(API_URL, data=body, headers={
        "x-goog-api-key": api_key, "Content-Type": "application/json"})

    last_err = ""
    for attempt in range(retries + 1):
        slot = limiter.acquire(EST_TOKENS)
        try:
            with urllib.request.urlopen(req, timeout=90) as resp:
                data = json.load(resp)
            limiter.settle(slot, data.get("usage", {}).get("total_input_tokens", EST_TOKENS))
            return data
        except urllib.error.HTTPError as e:
            err = e.read().decode("utf-8", "replace")
            msg = err[:500]
            check_fatal(e.code, err)
            if e.code == 429:
                if is_daily_quota(err):
                    raise DailyQuotaExceeded(msg) from e
                last_err = f"HTTP 429: {msg}"
                if attempt < retries:
                    wait = retry_after(err, 10 * (attempt + 1))
                    retry_log(image_path, describe_429(err), wait)
                    time.sleep(wait)
                continue
            if e.code in (500, 502, 503, 504):
                last_err = f"HTTP {e.code}: {msg}"
                if attempt < retries:
                    retry_log(image_path, f"HTTP {e.code}", 2 ** attempt * 2)
                    time.sleep(2 ** attempt * 2)
                continue
            raise RuntimeError(f"HTTP {e.code}: {msg}") from e  # e.g. 400 safety: no retry
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            last_err = f"Network error: {e}"
            if attempt < retries:
                retry_log(image_path, f"network error ({e})", 2 ** attempt * 2)
                time.sleep(2 ** attempt * 2)
            continue
    raise ServiceUnavailable(f"Too many attempts. Last error: {last_err}")


def decide(p_clear: float, p_none: float, p_usable: float, t: dict) -> str:
    if p_none >= t["none"] or p_usable < t["min_usable"]:
        return "irrelevant"
    if p_clear >= t["relevant"] and p_usable >= t["usable"]:
        return "relevant"
    return "uncertain"


def parse_answers(data: dict) -> tuple[float, float, float, float]:
    ans = data["answers"]
    probs = ans["pedestrian_route"]["probabilities"]
    return (probs.get("clear", 0.0), probs.get("partial", 0.0), probs.get("none", 0.0),
            ans["image_usable"]["noul"])


# commands

def thresholds_from(args) -> dict:
    return {k: getattr(args, k) for k in DEFAULT_THRESHOLDS}


def cmd_run(args) -> None:
    api_key = require_env("GEMINI_API_KEY")
    conn = connect()
    t = thresholds_from(args)
    statuses = "('pending','failed')" if args.retry_failed else "('pending')"
    q = (f"SELECT id, file_path FROM images WHERE selected = 1 AND download_status = 'downloaded' "
         f"AND screen_status IN {statuses} ORDER BY {nearest_first('id')}"
         f"{' DESC' if args.farthest_first else ''}")
    if args.limit:
        q += f" LIMIT {int(args.limit)}"
    todo = conn.execute(q).fetchall()
    print(f"Screening {len(todo)} images with {MODEL} "
          f"(resolution {args.resolution}, {args.workers} threads)")
    if not todo:
        return

    limiter = RateLimiter(args.rpm, args.tpm)
    stop = threading.Event()

    def already_done(image_id) -> bool:
        """With --aiuta two keys screen the same city (one from the centre, one
        from the outskirts): when the fronts meet, the photo already done is skipped."""
        with closing(sqlite3.connect(DB_PATH, timeout=60)) as c:
            r = c.execute("SELECT screen_status FROM images WHERE id = ?", (image_id,)).fetchone()
        return bool(r) and r[0] == "done"

    def work(row):
        if stop.is_set() or already_done(row["id"]):
            return row["id"], None, "skipped"
        try:
            data = call_decisions(ROOT / row["file_path"], api_key, args.resolution, limiter)
            return row["id"], (data, parse_answers(data)), None
        except DailyQuotaExceeded as e:
            stop.set()
            return row["id"], None, f"QUOTA:{e}"
        except FatalApiError as e:
            stop.set()
            return row["id"], None, f"FATAL:{e}"
        except ServiceUnavailable as e:
            stop.set()
            return row["id"], None, f"UNAVAILABLE:{e}"
        except Exception as e:  # noqa: BLE001 - malformed responses too: the image fails
            return row["id"], None, f"{type(e).__name__}: {e}"

    counts = {"relevant": 0, "uncertain": 0, "irrelevant": 0, "failed": 0}
    tokens = 0
    quota = fatal = unavailable = None
    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = [pool.submit(work, r) for r in todo]
        try:
            for i, fut in enumerate(as_completed(futures), 1):
                image_id, result, err = fut.result()
                now = datetime.now(timezone.utc).isoformat(timespec="seconds")
                if result:
                    data, (pc, pp, pn, pu) = result
                    d = decide(pc, pn, pu, t)
                    used = data.get("usage", {}).get("total_input_tokens")
                    tokens += used or 0
                    counts[d] += 1
                    conn.execute(
                        """UPDATE images SET screen_status='done', screen_decision=?, p_route_clear=?,
                           p_route_partial=?, p_route_none=?, p_usable=?, screen_tokens=?,
                           screen_error=NULL, screened_at=?, screen_worker=? WHERE id=?""",
                        (d, pc, pp, pn, pu, used, now, WORKER, image_id))
                elif err.startswith("QUOTA:"):
                    quota = err[6:]
                elif err.startswith("FATAL:"):
                    fatal = err[6:]
                elif err.startswith("UNAVAILABLE:"):
                    unavailable = err[12:]
                elif err != "skipped":
                    counts["failed"] += 1
                    conn.execute("UPDATE images SET screen_status='failed', screen_error=?, "
                                 "screened_at=?, screen_worker=? WHERE id=?",
                                 (err[:1000], now, WORKER, image_id))
                # Commit after every photo: screening and analysis write to the same DB in parallel and
                # a transaction kept open for minutes (Gemma 503s) blocked the other process.
                conn.commit()
                if i % 25 == 0 or i == len(todo):
                    rate = i / max(time.monotonic() - started, 1) * 60
                    print(f"  {i}/{len(todo)}  {counts}  ~{rate:.0f} img/min, {tokens} tokens")
        except KeyboardInterrupt:
            stop.set()
            print("\nInterrupted: saving and closing (run the same command again to resume)...")
            for f in futures:
                f.cancel()
    conn.commit()
    print(f"Done: {counts}, {tokens} input tokens")
    if fatal:
        print(f"STOP: {fatal}")
        sys.exit(EXIT_FATAL)
    if quota:
        print(f"Daily quota exhausted: run again after the reset to continue. ({quota[:200]})")
        sys.exit(EXIT_QUOTA)
    if unavailable:
        print(f"Service unavailable, the images stay to do: {unavailable[:300]}")
        sys.exit(EXIT_UNAVAILABLE)


def cmd_decide(args) -> None:
    conn = connect()
    t = thresholds_from(args)
    rows = conn.execute("SELECT id, p_route_clear, p_route_none, p_usable FROM images "
                        "WHERE screen_status = 'done'").fetchall()
    conn.executemany("UPDATE images SET screen_decision=? WHERE id=?",
                     [(decide(r[1], r[2], r[3], t), r[0]) for r in rows])
    conn.commit()
    print(f"Recomputed {len(rows)} decisions with thresholds {t}")
    cmd_stats(args)


def cmd_stats(_args) -> None:
    conn = connect()
    todo = conn.execute("SELECT COUNT(*) FROM images WHERE selected=1 AND download_status='downloaded'"
                        ).fetchone()[0]
    print(f"Downloaded and selected images: {todo}")
    for status, n in conn.execute("SELECT screen_status, COUNT(*) FROM images WHERE selected=1 "
                                  "AND download_status='downloaded' GROUP BY 1"):
        print(f"  screening {status:<8}: {n}")
    for d, n, tok in conn.execute("SELECT screen_decision, COUNT(*), SUM(screen_tokens) FROM images "
                                  "WHERE screen_status='done' GROUP BY 1 ORDER BY 2 DESC"):
        print(f"    {d:<11}: {n}  ({tok or 0} tokens)")


def cmd_show(args) -> None:
    """Lists some images with a given result, to check them by hand."""
    conn = connect()
    rows = conn.execute(
        "SELECT id, file_path, p_route_clear, p_route_partial, p_route_none, p_usable "
        "FROM images WHERE screen_status='done' AND screen_decision=? ORDER BY RANDOM() LIMIT ?",
        (args.decision, args.n)).fetchall()
    for r in rows:
        print(f"{r['file_path']}  clear {r[2]:.2f} partial {r[3]:.2f} "
              f"none {r[4]:.2f} usable {r[5]:.2f}")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    def add_thresholds(sp):
        for k, v in DEFAULT_THRESHOLDS.items():
            sp.add_argument(f"--{k.replace('_', '-')}", dest=k, type=float, default=v)

    sp = sub.add_parser("run", help="runs the screening on the images to do")
    sp.add_argument("--limit", type=int, help="at most N images")
    sp.add_argument("--workers", type=int, default=8)
    sp.add_argument("--rpm", type=int, default=DEFAULT_RPM,
                    help=f"requests per minute (default {DEFAULT_RPM}, API limit 200)")
    sp.add_argument("--tpm", type=int, default=DEFAULT_TPM,
                    help=f"tokens per minute (default {DEFAULT_TPM}, API limit 50,000)")
    sp.add_argument("--resolution", choices=["low", "medium", "high"], default="low",
                    help="low ~260 tokens/image, medium ~530 (default low)")
    sp.add_argument("--retry-failed", action="store_true")
    sp.add_argument("--farthest-first", action="store_true",
                    help="from the outskirts towards the centre (second, helping key, --aiuta)")
    add_thresholds(sp)

    sp = sub.add_parser("decide", help="recomputes the decisions with new thresholds (no API)")
    add_thresholds(sp)

    sub.add_parser("stats", help="summary")

    sp = sub.add_parser("show", help="shows some images with a given result")
    sp.add_argument("decision", choices=["relevant", "uncertain", "irrelevant"])
    sp.add_argument("-n", type=int, default=10)

    args = p.parse_args()
    {"run": cmd_run, "decide": cmd_decide, "stats": cmd_stats, "show": cmd_show}[args.cmd](args)


if __name__ == "__main__":
    main()