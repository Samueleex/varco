"""Utilities shared by the pipeline: .env loading and the local SQLite database.

The local database (data/pipeline.db) tracks the state of every image,
so every step can be interrupted and resumed without redoing work (or AI calls).
At the end the results are uploaded to Supabase.
"""

from __future__ import annotations

import math
import os
import sqlite3
from pathlib import Path

# ROOT holds .env and data/. By default it is backend/; the OrangePI/ runners move it to a
# city's folder (VARCO_ROOT) so each city has its own DB and its own images.
ROOT = (Path(os.environ["VARCO_ROOT"]).resolve() if os.environ.get("VARCO_ROOT")
        else Path(__file__).resolve().parent.parent)
CITY = os.environ.get("VARCO_CITY") or "Treviso"  # used in the AI prompts
# Who does the work (OrangePI folder of the key): with --aiuta several keys work on the
# same city and each one's daily cap is counted on the photos it did itself.
WORKER = os.environ.get("VARCO_WORKER") or None
# City centre ("lon,lat"): if set, download and AI work from the centre outwards.
CENTER = (tuple(float(v) for v in os.environ["VARCO_CENTER"].split(","))
          if os.environ.get("VARCO_CENTER") else None)
DATA_DIR = ROOT / "data"
IMAGES_DIR = DATA_DIR / "images"
# VARCO_DB_DIR moves only the database (e.g. to the SD card) leaving images and the rest in data/:
# cheap USB sticks are extremely slow at SQLite's thousands of small writes.
DB_DIR = Path(os.environ["VARCO_DB_DIR"]) if os.environ.get("VARCO_DB_DIR") else DATA_DIR
DB_PATH = DB_DIR / "pipeline.db"


def load_env(path: Path = ROOT / ".env") -> None:
    """Loads KEY=VALUE from .env without external dependencies (does not overwrite the environment)."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def nearest_first(fallback: str = "id") -> str:
    """ORDER BY expression: images close to the centre (VARCO_CENTER) first. A job lasting
    several days thus completes the historic centre first, instead of starting from the corner of
    the tile downloaded first (often countryside or a ring road). Without a centre: `fallback`."""
    if not CENTER:
        return fallback
    lon, lat = CENTER
    k = math.cos(math.radians(lat))  # degrees of longitude -> same scale as latitude
    dx, dy = f"((lon - {lon!r}) * {k!r})", f"(lat - {lat!r})"
    return f"{dx} * {dx} + {dy} * {dy}"


def require_env(name: str) -> str:
    load_env()
    value = os.environ.get(name, "").strip()
    if not value:
        raise SystemExit(f"Variable {name} missing: add it to the .env file (see .env.example)")
    return value


SCHEMA = """
CREATE TABLE IF NOT EXISTS images (
    id              TEXT PRIMARY KEY,      -- Mapillary image id
    lon             REAL NOT NULL,
    lat             REAL NOT NULL,
    captured_at     INTEGER,               -- ms epoch
    compass_angle   REAL,
    is_pano         INTEGER NOT NULL DEFAULT 0,
    sequence_id     TEXT,
    thumb_url       TEXT,                  -- signed URL, expires: refreshed if needed
    selected        INTEGER NOT NULL DEFAULT 0,   -- 1 = kept by sampling
    download_status TEXT NOT NULL DEFAULT 'pending', -- pending | downloaded | failed
    file_path       TEXT,
    error           TEXT
);
CREATE INDEX IF NOT EXISTS idx_images_selected ON images(selected, download_status);

CREATE TABLE IF NOT EXISTS fetched_tiles (
    tile_key   TEXT PRIMARY KEY,           -- "minlon,minlat,maxlon,maxlat"
    n_images   INTEGER NOT NULL
);
"""


# Columns added by later steps: they are added automatically to existing DBs.
EXTRA_COLUMNS = {
    "images": {
        # AI 1 - screening (Gemini Decisions API)
        "screen_status":   "TEXT NOT NULL DEFAULT 'pending'",  # pending | done | failed
        "screen_decision": "TEXT",      # relevant | uncertain | irrelevant
        "p_route_clear":   "REAL",      # probabilities of the model's answers,
        "p_route_partial": "REAL",      # saved so thresholds can be changed
        "p_route_none":    "REAL",      # without redoing the calls
        "p_usable":        "REAL",
        "screen_tokens":   "INTEGER",
        "screen_error":    "TEXT",
        "screened_at":     "TEXT",
        "screen_worker":   "TEXT",      # OrangePI folder (key) that did it
        # AI 2 - barrier analysis (Gemma 4)
        "analysis_status":  "TEXT NOT NULL DEFAULT 'pending'",  # pending | done | failed
        "analysis_model":   "TEXT",
        "route_type":       "TEXT",     # sidewalk | crossing | pedestrian_zone | ...
        "accessibility":    "INTEGER",  # 1 = impassable ... 5 = fully accessible
        "n_barriers":       "INTEGER",
        "analysis_summary": "TEXT",
        "analysis_raw":     "TEXT",     # the model's original JSON
        "analysis_tokens":  "INTEGER",
        "analysis_error":   "TEXT",
        "analyzed_at":      "TEXT",
        "analysis_worker":  "TEXT",     # OrangePI folder (key) that did it
        # Step 4 - matching to the OSM network
        "segment_id":       "INTEGER",
        "segment_dist":     "REAL",     # metres
        # Position and direction recomputed by Mapillary (more precise than the phone's GPS)
        "computed_lon":           "REAL",
        "computed_lat":           "REAL",
        "computed_compass_angle": "REAL",
    },
    "segments": {
        "main_network": "INTEGER NOT NULL DEFAULT 0",        # 1 = main connected component
        "wheelchair_network": "INTEGER NOT NULL DEFAULT 0",  # 1 = reachable without stairs
        "ai_rating": "REAL",                                 # Gemma's average rating (1-5) of the photos
    },
    "barriers": {
        "lon":          "REAL",        # estimated position (photo + direction + side)
        "lat":          "REAL",
        "segment_id":   "INTEGER",
        "segment_dist": "REAL",
        "osm_conflict": "INTEGER NOT NULL DEFAULT 0",  # 1 = contradicted by OSM tags, ignored
    },
}

SEGMENTS_SCHEMA = """
CREATE TABLE IF NOT EXISTS segments (
    id            INTEGER PRIMARY KEY,  -- segment between two junctions (graph edge)
    osm_way_id    INTEGER NOT NULL,
    source        INTEGER NOT NULL,     -- start OSM node id
    target        INTEGER NOT NULL,     -- end OSM node id
    highway       TEXT,
    name          TEXT,
    surface       TEXT,
    sidewalk      TEXT,
    tags          TEXT,                 -- JSON with all the OSM tags
    length_m      REAL NOT NULL,
    coords        TEXT NOT NULL,        -- JSON [[lon, lat], ...]
    n_images      INTEGER NOT NULL DEFAULT 0,
    score         REAL,                 -- 0-100 accessibility, NULL = no data
    max_severity  INTEGER,
    impassable    INTEGER NOT NULL DEFAULT 0,  -- 1 = not passable by wheelchair
    barriers_json TEXT                  -- summary by category
);
"""

BARRIERS_SCHEMA = """
CREATE TABLE IF NOT EXISTS barriers (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    image_id    TEXT NOT NULL REFERENCES images(id),
    category    TEXT NOT NULL,
    severity    INTEGER NOT NULL,   -- 1 minor ... 5 impassable by wheelchair
    confidence  REAL,
    position    TEXT,               -- left | center | right (in the frame)
    description TEXT
);
CREATE INDEX IF NOT EXISTS idx_barriers_image ON barriers(image_id);
"""

# Aggregated barriers: one per segment and category, only the confirmed ones (consensus among the
# photos or OSM tags). These are the ones shown on the map and routes and uploaded to Supabase as
# `barriers`. The local `barriers` table stays the raw list of detections per photo.
SEGMENT_BARRIERS_SCHEMA = """
CREATE TABLE IF NOT EXISTS segment_barriers (
    id          INTEGER PRIMARY KEY,
    segment_id  INTEGER NOT NULL,
    category    TEXT NOT NULL,
    severity    INTEGER NOT NULL,   -- 1 minor ... 5 impassable by wheelchair
    confidence  REAL,
    n_images    INTEGER NOT NULL DEFAULT 0,   -- photos that see it
    share       REAL,               -- share of the segment's photos that see it
    source      TEXT NOT NULL,      -- ai | osm | ai+osm
    image_id    TEXT,               -- representative photo (NULL if OSM only)
    image_ids   TEXT,               -- JSON: all the photos that see it
    description TEXT,
    lon         REAL NOT NULL,      -- on the segment
    lat         REAL NOT NULL
);
"""


def _migrate(conn: sqlite3.Connection) -> None:
    conn.executescript(BARRIERS_SCHEMA + SEGMENTS_SCHEMA + SEGMENT_BARRIERS_SCHEMA)
    for table, cols in EXTRA_COLUMNS.items():
        existing = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
        for name, ddl in cols.items():
            if name not in existing:
                try:
                    conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}")
                except sqlite3.OperationalError as e:
                    # Several processes start together on the same DB: the other one already added it.
                    if "duplicate column" not in str(e):
                        raise
    conn.execute("CREATE INDEX IF NOT EXISTS idx_images_screen ON images(screen_status, screen_decision)")
    # The OrangePI runner counts today's requests (screened_at / analyzed_at >= start of the
    # quota day) before each step: without an index it was a scan of the whole table,
    # ~1 million rows in Padova, tens of seconds for each count on the Orange Pi.
    conn.execute("CREATE INDEX IF NOT EXISTS idx_images_screened_at ON images(screened_at)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_images_analyzed_at ON images(analyzed_at)")
    conn.commit()


def connect() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    DB_DIR.mkdir(parents=True, exist_ok=True)
    # timeout: screening and analysis write to the same DB in parallel (WAL), they wait for each other.
    conn = sqlite3.connect(DB_PATH, timeout=60)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    # In WAL, NORMAL syncs to disk only at checkpoints instead of at every commit: on a
    # slow USB stick the synchronous writes blocked everything (I/O wait at 50-70%).
    # The DB stays intact; with a power cut at most the last commits are lost, redone
    # on restart because the pipeline is resumable.
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.executescript(SCHEMA)
    _migrate(conn)
    return conn
