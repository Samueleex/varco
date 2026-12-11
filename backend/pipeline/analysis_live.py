"""AI 2 bis: barrier analysis with a Gemini Live model (Live API, WebSocket).

Same prompt, same categories and same saving as analysis.py (Gemma). It serves as
reinforcement: in December 2026 the free Gemma and Flash-Lite often answered 503 ("high
demand") for hours, while the Live models had unlimited requests per minute and per day.

Live models answer only in audio: the transcription is requested (outputAudioTranscription)
and the JSON is read from it. The transcription sometimes breaks the JSON (~1 response in 5 in tests):
the same photo is retried. The audio is downloaded and discarded (~1-3 MB per photo).

Dependency: websockets (on the Orange Pi: sudo apt install python3-websockets).

  python pipeline/analysis_live.py run --limit 50 --only-relevant
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import random
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from analysis import PROMPT, RESPONSE_SCHEMA, already_done, clean, save_analysis  # noqa: E402
from common import ROOT, WORKER, connect, require_env  # noqa: E402
from screening import EXIT_FATAL, EXIT_UNAVAILABLE  # noqa: E402

DEFAULT_MODEL = "gemini-4-live"
DEFAULT_SESSIONS = 3  # with 8 simultaneous sessions Google answered "exceeded your quota"
URL = ("wss://generativelanguage.googleapis.com/ws/"
       "google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=")
LIVE_PROMPT = (PROMPT + "\n\nAnswer ONLY with a JSON object matching this JSON schema, "
               "no markdown, no other words:\n" + json.dumps(RESPONSE_SCHEMA))
TRIES = 4             # attempts per photo (broken JSON, session closed, limits)
MAX_STRIKES = 12      # service errors in a row (all sessions) before suspending


class Fatal(Exception):
    pass


async def ask(ws_lib, url: str, model: str, image: bytes) -> tuple[dict, int]:
    """One session per photo: no context shared between different photos."""
    async with ws_lib.connect(url, max_size=2 ** 25, open_timeout=30, close_timeout=5) as ws:
        await ws.send(json.dumps({"setup": {
            "model": f"models/{model}",
            "generationConfig": {"responseModalities": ["AUDIO"], "temperature": 0.2},
            "outputAudioTranscription": {}}}))
        first = json.loads(await asyncio.wait_for(ws.recv(), 30))
        if "setupComplete" not in first:
            raise RuntimeError(f"setup rejected: {str(first)[:200]}")
        await ws.send(json.dumps({"clientContent": {"turns": [{"role": "user", "parts": [
            {"text": LIVE_PROMPT},
            {"inlineData": {"mimeType": "image/jpeg", "data": base64.b64encode(image).decode()}}]}],
            "turnComplete": True}}))
        text, tokens = "", 0
        while True:
            msg = json.loads(await asyncio.wait_for(ws.recv(), 120))
            sc = msg.get("serverContent", {})
            text += sc.get("outputTranscription", {}).get("text", "")
            tokens = msg.get("usageMetadata", {}).get("totalTokenCount", tokens)
            if sc.get("turnComplete"):
                break
    text = re.sub(r"^```(?:json)?|```$", "", text.strip()).strip()
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end < start:
        raise ValueError(f"no JSON in the response: {text[:120]!r}")
    # strict=False: the transcription puts line breaks inside strings
    return json.loads(text[start:end + 1], strict=False), tokens


def classify(e: Exception) -> str:
    """bad_json | limit | fatal | service"""
    s = f"{type(e).__name__}: {e}".lower()
    if isinstance(e, (ValueError, json.JSONDecodeError)):
        return "bad_json"
    if "api key" in s or "permission" in s:
        return "fatal"
    if "quota" in s or "rate limit" in s or "resource_exhausted" in s or "429" in s:
        return "limit"
    return "service"


async def run(args) -> int:
    import websockets  # noqa: PLC0415 - dependency of this script only

    url = URL + require_env("GEMINI_API_KEY")
    conn = connect()
    decisions = "('relevant')" if args.only_relevant else "('relevant','uncertain')"
    statuses = "('pending','failed')" if args.retry_failed else "('pending')"
    # Random order: Gemma goes from the centre outwards and Flash-Lite the other way, so the
    # three fronts rarely meet (and a photo already done by another one is skipped).
    q = (f"SELECT id, file_path FROM images WHERE screen_status = 'done' "
         f"AND screen_decision IN {decisions} AND analysis_status IN {statuses} "
         f"ORDER BY screen_decision = 'relevant' DESC, RANDOM()")
    if args.limit:
        q += f" LIMIT {int(args.limit)}"
    todo = conn.execute(q).fetchall()
    print(f"Live analysis of {len(todo)} images with {args.model} ({args.sessions} sessions)")
    if not todo:
        return 0

    queue: asyncio.Queue = asyncio.Queue()
    for row in todo:
        queue.put_nowait(row)
    state = {"ok": 0, "failed": 0, "skipped": 0, "barriers": 0, "tokens": 0, "strikes": 0,
             "stop": None, "done": 0}
    started = time.monotonic()

    async def worker(k: int) -> None:
        await asyncio.sleep(k * 2)  # staggered starts
        while state["stop"] is None:
            try:
                row = queue.get_nowait()
            except asyncio.QueueEmpty:
                return
            if already_done(row["id"]):
                state["skipped"] += 1
                continue
            try:
                image = (ROOT / row["file_path"]).read_bytes()
            except OSError as e:  # file missing or unreadable: the photo fails, carry on
                state["failed"] += 1
                conn.execute("UPDATE images SET analysis_status='failed', analysis_error=?, "
                             "analyzed_at=?, analysis_worker=? WHERE id=?", (f"Live: {e}"[:1000],
                             datetime.now(timezone.utc).isoformat(timespec="seconds"), WORKER, row["id"]))
                conn.commit()
                continue
            err = None
            for attempt in range(TRIES):
                try:
                    raw, tokens = await ask(websockets, url, args.model, image)
                    r = clean(raw)
                    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
                    save_analysis(conn, row["id"], args.model, raw, r, tokens, now)
                    conn.commit()
                    state["ok"] += 1
                    state["barriers"] += len(r["barriers"])
                    state["tokens"] += tokens
                    state["strikes"] = 0
                    err = None
                    break
                except Exception as e:  # noqa: BLE001
                    err = e
                    kind = classify(e)
                    if kind == "fatal":
                        state["stop"] = ("fatal", str(e)[:300])
                        return
                    if kind == "bad_json":
                        await asyncio.sleep(1)
                        continue
                    state["strikes"] += 1
                    if state["strikes"] >= MAX_STRIKES:
                        state["stop"] = ("unavailable", f"{type(e).__name__}: {str(e)[:300]}")
                        return
                    wait = (60 if kind == "limit" else 10) * (attempt + 1) + random.random() * 5
                    print(f"  {Path(row['file_path']).name}: {kind} ({str(e)[:80]}), retrying in {wait:.0f} s")
                    await asyncio.sleep(wait)
            if err is not None:
                if classify(err) == "bad_json":  # the response's fault, not the service's
                    state["failed"] += 1
                    conn.execute("UPDATE images SET analysis_status='failed', analysis_error=?, "
                                 "analyzed_at=?, analysis_worker=? WHERE id=?",
                                 (f"Live: {type(err).__name__}: {err}"[:1000],
                                  datetime.now(timezone.utc).isoformat(timespec="seconds"), WORKER, row["id"]))
                    conn.commit()
                # otherwise it stays 'pending' and is redone on the next pass
            state["done"] += 1
            if state["done"] % 10 == 0:
                rate = state["ok"] / max(time.monotonic() - started, 1) * 60
                print(f"  {state['done']}/{len(todo)}  ok {state['ok']}, failed {state['failed']}, "
                      f"barriers {state['barriers']}, ~{rate:.1f} img/min")

    try:
        await asyncio.gather(*(worker(k) for k in range(args.sessions)))
    finally:
        conn.commit()
    print(f"Done: {state['ok']} analysed, {state['failed']} failed, {state['skipped']} already done "
          f"by another model, {state['barriers']} barriers, {state['tokens']} tokens")
    if state["stop"]:
        kind, msg = state["stop"]
        if kind == "fatal":
            print(f"STOP: {msg}")
            return EXIT_FATAL
        print(f"Live service unavailable, the images stay to do: {msg}")
        return EXIT_UNAVAILABLE
    return 0


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    sp = sub.add_parser("run", help="analyses the images to do")
    sp.add_argument("--model", default=DEFAULT_MODEL)
    sp.add_argument("--limit", type=int)
    sp.add_argument("--sessions", type=int, default=DEFAULT_SESSIONS)
    sp.add_argument("--only-relevant", action="store_true")
    sp.add_argument("--retry-failed", action="store_true")
    args = p.parse_args()
    try:
        import websockets  # noqa: F401, PLC0415
    except ImportError:
        print("The websockets library is missing: sudo apt install python3-websockets "
              "(or pip install websockets)")
        sys.exit(1)
    sys.exit(asyncio.run(run(args)))


if __name__ == "__main__":
    main()
