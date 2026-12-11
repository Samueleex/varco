# OrangePI: the other provincial capitals of Veneto

Extends the mapping (done so far for Treviso) to the other 6 provincial capitals.
The work is split across 4 folders. Each folder goes to one team member, uses that member's
Google key and handles up to 2 cities on its own, from collecting the images to the analysis.

| Folder | Cities (in processing order) | Google key |
|---|---|---|
| `1/` | Rovigo, then Venezia | `GEMINI_API_KEY1` |
| `2/` | Belluno, then Verona | `GEMINI_API_KEY2` |
| `3/` | Vicenza | `GEMINI_API_KEY3` |
| `4/` | Padova (moved from folder 3 to finish in time) | `GEMINI_API_KEY4` |

Each folder has a small city and a large one, so roughly 300,000 inhabitants each. Work
starts with the small one: it is complete in a few days and gives a result to show right away.

The keys live in `backend/.env` (`GEMINI_API_KEY1`, `2`, `3`, `4`). Alternatively each folder
can have its own `.env` with `GEMINI_API_KEY` (see `.env.example`). The generic `GEMINI_API_KEY`
is never used, so as not to consume another member's quota. The daily quota is
**per Google project**: the keys must belong to different projects, otherwise they
share it.

## Commands

Run them from the `backend/` folder of the full repository, because there is only one copy of
the pipeline code, in `backend/pipeline/`. Requires Python 3.10+, with no external libraries.

```
python3 OrangePI/1/run.py check                          # key, token, disk space, today's requests
python3 OrangePI/1/run.py all --city rovigo --limit 20   # try on a few images
python3 OrangePI/1/run.py loop                           # 24/7, until the work is done
python3 OrangePI/1/run.py stats
```

| Step | What it does |
|---|---|
| `download` | Mapillary metadata, sampling (1 photo every 12 m, from 2019, only inside the boundary), images |
| `check` | Google key (both models), Mapillary token, free space, today's requests: no quota used |
| `screening` | AI 1 (`gemini-decision-1`): does the photo show a useful pedestrian path? |
| `analysis` | AI 2 (Gemma 4): barriers, severity, accessibility |
| `finish` | Missing positions, the municipality's OSM network, matching and scores, GeoJSON export |
| `all` | One full pass of the steps above, then exits |
| `loop` | Full passes without stopping: when a cap or the quota is reached it waits for the reset and starts again; exits when the work is done |

Every step can be resumed: after an interruption just run it again. With `--city` you work on a
single city. A second `run.py` on the same folder is refused: it would make the same
requests twice.

Download, screening and analysis proceed **from the city centre outwards**. The starting
point is the OSM town hall (`centro` in `citta.json`). On a job lasting several days the
historic centre is ready first, instead of the corner of the tile downloaded first, which is
often countryside or a ring road.

## AI limits (conservative: it runs 24/7)

| | API limit | Used (per minute) | Daily cap per folder |
|---|---|---|---|
| Screening `gemini-decision-1` | 200 requests/min, 50,000 tokens/min, 10,000 requests/day | 100 requests and 25,000 tokens, at most one start every 0.6 s. In practice about 35 images/min (~710 tokens each) | 8,000 requests |
| Gemma 4 analysis | declared similar, but in tests frequent 503s and some 429s already at 30/min | 15 requests and 15,000 tokens (input + output, ~850 per photo), one start every 4 s, 4 threads | 8,000 requests |

- The per-minute values are the defaults of `screening.py` and `analysis.py` (`--rpm`, `--tpm`,
  `--workers`). The minimum interval between two starts avoids bursts: Google rejects them with
  429 even when the minute's total is below the limit.
- The daily caps are enforced by the runner and changed with `--screening-per-day` and
  `--analysis-per-day`.
- Today's requests are counted from the two cities' DBs (`screened_at`, `analyzed_at`), so
  the cap also holds after a restart.
- The Google quota day runs from midnight to midnight Pacific time, i.e. 9:00 in Italy.
  The exception is the weeks when US and European daylight saving time do not line up (mid
  March, late October-early November): then it is 8:00.
- If Google still answers "daily quota exhausted", the script stops without marking
  images as failed and `loop` waits for the reset.
- If a key is rejected, everything stops immediately with code 78: the key must be fixed.
- If the model is overloaded (HTTP 503 "high demand", seen during tests) or the network drops and
  an image runs out of attempts, the pass is suspended with code 69. The images stay
  to do and are not marked as failed; `loop` retries after 30 minutes.
- Each new attempt prints a line with the reason (503, network, or for a 429 the quota
  exceeded and its value): in `journalctl` you can see why the pace slowed down.
- Overpass, the OSM network server, is often busy: after a 502/504 it retries with growing
  waits, alternating `overpass-api.de` and the `maps.mail.ru` mirror. Both were tried
  on the same query, with the same result and up-to-date data. A response without ways counts as
  an error and is not cached.

With these values a folder does up to 8,000 screenings a day (~4 hours). It then analyses the
useful photos, about half in tests, at 15/min: 8-10 hours of work a day in total. Rovigo
(10,944 selected photos) needs about 2 days, Belluno (2,318) less than one.

## 24/7 on the Orange Pi

```
git clone <repo> varco && cd varco/backend
nano .env                                   # MAPILLARY_TOKEN, GEMINI_API_KEY1/2/3
for n in 1 2 3 4; do python3 OrangePI/$n/run.py check; done
sudo cp OrangePI/varco-orangepi@.service /etc/systemd/system/   # check User and WorkingDirectory
sudo systemctl daemon-reload
sudo systemctl enable --now varco-orangepi@1 varco-orangepi@2 varco-orangepi@3 varco-orangepi@4
journalctl -u varco-orangepi@1 -f           # logs
```

The folders run in parallel, each with its own key. The service restarts on its own
after a reboot or an unexpected error. It does not restart if the key is rejected or the work is done.

Disk space: ~100 KB per image. Below 2 GB free the download is suspended, while
the AIs carry on with the images already downloaded.

## Where the data ends up

```
OrangePI/<n>/
  run.py, citta.json, confini/, .env.example
  <city>/data/pipeline.db         state of every image (resumable)
  <city>/data/images/<id>.jpg     1024 px Mapillary images
  <city>/data/osm/, export/       OSM network and GeoJSON of segments and barriers
```

`data/`, `.env`, `.lock` and the logs are excluded from git.

## Municipal boundaries

`confini/<city>.geojson` is the **full-resolution** OSM boundary of the municipality's relation.
It is checked against the OSM tags (`admin_level=8`, ISTAT code) and against the official areas:

| City | OSM relation | ISTAT | Area from the polygon | Vertices |
|---|---|---|---|---|
| Venezia | 44741 | 027042 | 414 km² | 5,293 |
| Verona | 44830 | 023091 | 198 km² | 2,082 |
| Padova | 44836 | 028060 | 93 km² | 1,138 |
| Vicenza | 45159 | 024116 | 80 km² | 4,544 |
| Rovigo | 44024 | 029041 | 108 km² | 1,442 |
| Belluno | 46834 | 025006 | 146 km² | 2,642 |

The boundary is used in three places:
- **fetch**: skips the tiles that do not touch the municipality. In Venezia that is 1,008 of 1,584, almost
  all in the lagoon and the sea.
- **sampling**: keeps only the photos inside the boundary, so no AI call goes to
  neighbouring municipalities.
- **OSM network**: `osm_matching.py download --relation` uses the same relation instead of the name.
  By name, "Verona" also matches 8 municipalities in the United States.

The point-in-polygon test uses a strip index. It was compared with a brute-force
computation on 21,000 points and 3,285 tiles, with no differences, and checks 200,000 points in 0.3 s.

## Uploading to Supabase

Each city has its own `pipeline.db` and cities are uploaded to Supabase one at a time. The script
deletes only that city's rows (column `city`) and leaves the rest as it is, Treviso
included. In the DBs the ids of segments and barriers restart from 1 in each city, so on Supabase
they become ISTAT code × 1,000,000 + local id. For Rovigo, for example, they are 29041000001,
29041000002 and so on.

1. Once only: in the Supabase SQL Editor run
   `backend/supabase/migrations/0005_multi_city.sql`. It adds the `city` column, marks the
   rows already uploaded as Treviso and makes routes be computed only on the segments of the
   starting city. Then run `0006_no_full_scans.sql` and `0007_global_unknown_score.sql`, which with
   all the cities uploaded avoid timeouts on the first requests after a pause.
2. From `backend/`, first a trial that does not touch Supabase, then the upload:

```bash
python pipeline/supabase_upload.py upload --orangepi --dry-run   # checks the DBs and prepares the rows
python pipeline/supabase_upload.py upload --orangepi             # all the cities in the folders
python pipeline/supabase_upload.py upload venezia                # reloads only Venezia
python pipeline/supabase_upload.py check                         # counts per city
```

The DBs are looked up in `OrangePI/<n>/<city>/data/`, or in `<base>/<n>/<city>/` with
`--db-base <base>`, or with the `VARCO_DB_BASE` variable as on the Orange Pi. If the DBs have
been copied to a PC, for example, pass `--db-base C:\...\varco-db`.

If the upload is interrupted, the script says which cities are already done and which command
to run again.
