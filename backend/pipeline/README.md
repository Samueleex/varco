# Pipeline (runs locally, once)

Requirements: Python 3.10+ (no external libraries for now).
Copy `backend/.env.example` to `backend/.env` and fill in `MAPILLARY_TOKEN`.
All commands must be run from the `backend/` folder.

## Step 1 - Mapillary images

```
python pipeline/mapillary_download.py run --since 2019-01-01
python pipeline/mapillary_download.py stats
```

`run` = `fetch` (metadata) -> `sample` (1 image every 12 m, no 360°) -> `download`.
Each phase can be run on its own and is resumable: if it is interrupted, run the same command again.

- Metadata and state: `backend/data/pipeline.db` (SQLite, `images` table)
- Images: `backend/data/images/<id>.jpg` (1024 px)
- `data/` and `.env` are in `.gitignore`

Useful options: `--bbox minlon,minlat,maxlon,maxlat`, `--cell 15`, `--since YYYY-MM-DD`,
`--include-pano`, `--limit N`, `--size 2048`, `--retry-failed`,
`--boundary confine.geojson` (fetch and sampling only inside the municipal boundary).
To redo the sampling with other parameters just run `sample` again (downloads already done are kept).

After the Gemma analysis (step 3), before matching to the network (step 4):

```
python pipeline/mapillary_download.py positions
```

downloads the position and direction **recomputed by Mapillary** (`computed_geometry`,
`computed_compass_angle`) for the analysed images. The phone's GPS and compass are
often wrong: in Treviso the median shift is 1.4 m but it exceeds 6 m for
10% of the photos, and the direction changes by more than 30° for 10%. No AI calls.
With `--missing` it only completes the photos still without a recomputed position (fetch already saves it).

## Step 2 - AI 1: screening (Gemini Decisions API)

Requires `GEMINI_API_KEY` in `backend/.env`.

```
python pipeline/screening.py run --limit 20   # trial
python pipeline/screening.py run              # all the downloaded images
python pipeline/screening.py stats
python pipeline/screening.py show irrelevant -n 10
```

Model `gemini-decision-1` (endpoint `POST /v1beta/decisions`). For each image it asks two questions:
- `pedestrian_route` (choice): useful pedestrian route `clear` / `partial` / `none`
  (sidewalks, crossings, ramps, porticoes, pedestrian zones...)
- `image_usable` (yes/no): photo sharp, well exposed, not covered by the dashboard

The probabilities go into the DB and the decision is computed locally:
- `irrelevant` if p(none) ≥ 0.6 or p(usable) < 0.3
- `relevant` if p(clear) ≥ 0.6 and p(usable) ≥ 0.5
- `uncertain` otherwise

`relevant` and `uncertain` go on to AI 2. To change the thresholds without redoing calls:
`python pipeline/screening.py decide --relevant 0.7 --none 0.5`.

Cost: ~710 tokens per image at `low` resolution (default). API limits: 200 requests
and 50,000 tokens per minute, 10,000 requests per day. By default the script stays at half the
per-minute limits (`--rpm 100`, `--tpm 25000`: in practice ~35 images/min) and stops on its own
if the daily quota runs out (exit code 75); running it again resumes from the images not
yet analysed. A rejected key stops the script immediately (code 78) instead of marking
all the images as failed. If an image runs out of attempts because of model overload
(503), per-minute 429 or network, the pass stops with code 69 and the images stay
to do.

## Step 3 - AI 2: barrier analysis (Gemma 4)

```
python pipeline/analysis.py run --limit 10    # trial
python pipeline/analysis.py run               # all the relevant + uncertain
python pipeline/analysis.py stats
python pipeline/analysis.py show -n 5
```

Default model `gemma-4-26b-a4b-it` (`--model gemma-4-31b-it` for the 31B), via
`generateContent` with a response constrained to a JSON schema. It analyses the `relevant` ones first,
then the `uncertain` ones (`--only-relevant` to skip them).

For each image it saves:
- in `images`: `route_type`, `accessibility` (1 = not accessible ... 5 = fully
  accessible), `n_barriers`, `analysis_summary`, `analysis_raw` (original JSON)
- in `barriers`: one row per barrier with `category`, `severity` (1 minor ... 5
  impassable by wheelchair), `confidence`, `position` (left/center/right), `description`

Descriptions and summaries are written by Gemma in Italian (the prompt asks for it): they are
data shown as-is by the frontend.

Categories: `damaged_surface`, `high_curb`, `missing_ramp`, `stairs`, `narrow_passage`,
`obstacle`, `steep_slope`, `no_sidewalk`, `difficult_crossing`, `other`.

Conservative pace: `--rpm 15` (one start every 4 s), `--tpm 15000` (total tokens, input +
output: ~850 per photo) and `--workers 4` by default. In tests Gemma 4 often answered 503 and
some 429s already at 30 requests/min with 8 threads. 503 errors (model overloaded)
are retried automatically. If an image runs out of attempts the pass stops with code 69
and the images stay to do. Daily quota and rejected key work as in
screening (codes 75 and 78); running it again resumes from the images not yet analysed.

## Step 4 - OSM network, matching and segment scoring

```
python pipeline/osm_matching.py download   # pedestrian network of the Municipality of Treviso from Overpass
python pipeline/osm_matching.py match      # matches photos and barriers, computes the scores
python pipeline/osm_matching.py export     # data/export/segments.geojson + barriers.geojson
python pipeline/osm_matching.py stats
```

**Network.** Walkable OSM ways (urban streets, separately mapped sidewalks,
pedestrian ways, shared cycle-pedestrian paths, stairs...; motorways, expressways and `foot=no` excluded),
split at junctions: each segment has `source`/`target` (OSM node id) and `length_m`,
ready for pgRouting. The raw JSON stays in `data/osm/` (`--refresh` to download again).
The search is limited to a bbox around Treviso (`--bbox`): there is also a municipality
called Treviso in Brazil with the same `admin_level`. With `--relation <id>` exactly
the municipality's OSM relation is used instead of the name (the `OrangePI/` runners do this).

**Main network.** `match` computes the connected components of the graph and marks with
`main_network = 1` the segments of the largest one: disconnected pieces (e.g. a churchyard mapped
without connections) stay on the map but are not used as start/end.

**Wheelchair network.** `wheelchair_network = 1` for the segments of the main network
reachable without going through impassable segments (stairs): the `wheelchair` profile
snaps start and end only to these, so it never returns an empty route
because the point is in an area reachable only by stairs.

**Matching.** The position and direction recomputed by Mapillary are used (original GPS as a
fallback). Each photo is matched to the segment closest to the point it looks at (6 m ahead) and
"frames" all the segments within 15 m of that point. Each Gemma detection is placed
6 m in front of the camera, shifted 4 m left/right according to `position`, and assigned
to the closest segment within 20 m (at equal distance the sidewalk/pedestrian way wins).
`no_sidewalk` detections that land on a segment that has a sidewalk in OSM are ignored
(`sidewalk`, `sidewalk:both`, `:left`, `:right` read together: `left=no` + `right=yes` = present).

**Confirmed barriers (`segment_barriers`).** One per segment and category:
- from the photos, if at least 1/3 of the photos that **frame** the segment see it (not only those
  matched to it): this filters out isolated model errors. Average severity weighted by confidence,
  position on the segment (most severe detection), list of photos (`image_ids`);
- from OSM tags, even without photos: `steps` → stairs 5; `surface` gravel/dirt → 3,
  porphyry/cobblestones → 2; `sidewalk` missing on both sides → no sidewalk 3-4;
  `kerb=raised` → curb 3. If OSM is more severe than the AI, OSM wins (`source = ai+osm`).

OSM-only barriers of severity 2 (porphyry, cobblestones, compacted earth) describe the whole
segment and are everywhere in the historic centre: they count in the score and in the segment's
summary (`segments.barriers`), but do not become points on the map. The raw per-photo detections
stay in the local `barriers` table.

**Score (0-100, `segments.score`).** Penalty per confirmed category: severity
1→3, 2→8, 3→18, 4→35, 5→60 points.
- Segments seen in photos: 100 − penalties (100 = verified with no barriers).
- Segments known only from OSM: score of the **typical** segment − penalties. The typical segment is the
  median of the photographed segments (92 today): an unphotographed dirt track is worth 74, no more than
  any other street.
- No photos and no useful tags: `NULL`. In routing it counts as the typical segment.
- `ai_rating`: Gemma's average 1-5 rating of the segment's photos, informational only (the barriers
  already explain almost all the low ratings: 15 photos out of 2,678 have a rating ≤ 2 without barriers).
- `impassable = 1` only for barriers that really block a wheelchair (stairs, narrow
  passages, slopes, missing curbs/ramps, obstacles, surface) with severity ≥ 4.5 seen by
  at least half of the photos or indicated by OSM. Missing sidewalks and difficult crossings
  lower the score but do not block.

## Step 5 - Supabase

1. Once only: in the Supabase **SQL Editor** run in order the files in
   `backend/supabase/migrations/`:
   - `0001_init.sql`: PostGIS, pgRouting, `segments` / `images` / `barriers` tables,
     public read access, routing functions
   - `0002_routing_precision.sql`: snapping only to the main network and start/end
     exactly at the chosen point (`pgr_withPoints`)
   - `0003_snap_endpoint_fix.sql`: fixes the empty route when a point falls
     exactly on a junction
   - `0004_barriers_scoring_wheelchair.sql`: confirmed barriers (one per segment and
     category), wheelchair network, segments without data rated as the typical segment,
     route barriers only on the part actually travelled and in walking order
   - `0005_multi_city.sql`: several cities in the same tables (`city` column); the route is
     computed only on the segments of the starting city
   - `0006_no_full_scans.sql`: no read of the whole `segments` table on every
     request (per-city indexes). Without it, with all the cities uploaded, the first requests
     after a pause exceed Supabase's maximum time.
   - `0007_global_unknown_score.sql`: segments without data go back to being worth the median of
     all the cities (in 0006 it was the city's own, which is 100 in Verona and Vicenza)
2. In `backend/.env`: `URLSUPABASE` and `SECRETKEYSUPABASE` (`sb_secret_...` key).
3. Upload and check:

```
python pipeline/supabase_upload.py upload      # reloads the city in data/ (Treviso), the others stay
python pipeline/supabase_upload.py upload rovigo venezia   # OrangePI/ cities, one at a time
python pipeline/supabase_upload.py upload --orangepi --dry-run   # trial without touching Supabase
python pipeline/supabase_upload.py check       # counts per city + test route
python pipeline/supabase_upload.py test-routes # regression: pairs of points that must give a route
```

Each city is reloaded in full: its rows are deleted and those from its DB are uploaded,
because segment ids change at every match. In the local DBs the ids of segments and
barriers start from 1 in each city, so on Supabase they become ISTAT code × 1,000,000 +
local id. See also `backend/OrangePI/README.md`.

**For the frontend** (publishable key, read-only):

```js
const { data } = await supabase.rpc('accessible_route', {
  start_lon, start_lat, end_lon, end_lat, profile: 'wheelchair' // | 'reduced_mobility' | 'shortest'
})
// data: GeoJSON FeatureCollection of the route's segments
// data.properties: found, reason (if not found), length_m, avg_score, unknown_length_m,
//   unknown_score, impassable_segments, start/end ({segment_id, distance_m}: if distance_m is
//   large, warn that the closest reachable point is far from the chosen one),
//   barriers (FeatureCollection in walking order; for each one category, severity 1-5,
//   n_images, source ai|osm|ai+osm, description, image_id/image_ids for the Mapillary photos)

const { data: map } = await supabase.rpc('map_data', { min_lon, min_lat, max_lon, max_lat })
// map.segments and map.barriers: FeatureCollections to draw with MapLibre
// (segments: score 0-100 or null, ai_rating, impassable; barriers: as above)
```

Profiles: `wheelchair` excludes impassable segments; `reduced_mobility` avoids them
(cost ×10) but can use them; `shortest` uses only the length, useful to show the
difference. Cost of a segment = length × (1 + 2 × (1 − score/100)); segments without
data count as the typical segment (`unknown_score`, median of the photographed segments of all
the cities).

**Demo files** (to regenerate after every new upload to Supabase):

```
python pipeline/demo_export.py   # Gallerie delle Prigioni -> Chiesa di San Leonardo (--start/--end for other points)
```

Writes to `data/export/` the `accessible_route` responses (`demo_route_wheelchair.geojson`,
`demo_route_shortest.geojson`) and `demo_centro_storico.geojson`, which combines them with colours
ready for geojson.io: blue = wheelchair, red = shortest, orange = barrier severity 1-2,
dark red = severity 3-5. It also writes `demo_preview.svg`, an image of the two routes on the
area's street network with a legend, ready for the slides.

The pair was chosen by simulating the two routes on ~3,000 pairs of well-known places in Treviso:
the shortest (647 m) goes down the steps of Piazza del Duomo and over very uneven
cobblestones (6 severe barriers); the wheelchair one (660 m, +13 m) goes along Via Barberia and
Piazza Indipendenza with no severe barriers. The two routes share only 13 segments out of 48.
