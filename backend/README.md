# Backend

| Folder | What it contains | Where it runs |
|---|---|---|
| `pipeline/` | Python scripts: Mapillary → AI 1 (screening) → AI 2 (Gemma) → OSM matching → Supabase | Locally, once |
| `supabase/` | SQL migrations: tables, PostGIS, pgRouting, `accessible_route` and `map_data` functions | Supabase |
| `api/` | API for the frontend: routes, barriers, segments *(to do)* | Vercel (separate project, Root Directory = `backend`) |

Keys: copy `.env.example` to `.env` (in this folder). `.env` and `data/` must not be committed.
