-- Database schema: pedestrian network, barriers and accessible routing.
-- Run once in the Supabase SQL Editor (or with `supabase db push`).
-- It is idempotent: it can be run again without losing data.

create extension if not exists postgis with schema extensions;
create extension if not exists pgrouting with schema extensions;

-- ---------------------------------------------------------------- tables

-- Segments of the OSM pedestrian network between two junctions = edges of the routing graph.
create table if not exists public.segments (
  id            bigint primary key,
  osm_way_id    bigint not null,
  source        bigint not null,             -- start OSM node id
  target        bigint not null,             -- end OSM node id
  highway       text,
  name          text,
  surface       text,
  sidewalk      text,
  length_m      double precision not null,
  n_images      integer not null default 0,
  score         double precision,            -- 0-100 accessibility, null = no data
  max_severity  smallint,
  impassable    boolean not null default false,  -- impassable by wheelchair
  barriers      jsonb not null default '{}'::jsonb,  -- summary by category
  geom          extensions.geometry(LineString, 4326) not null
);
create index if not exists segments_geom_idx   on public.segments using gist (geom);
create index if not exists segments_source_idx on public.segments (source);
create index if not exists segments_target_idx on public.segments (target);

-- Analysed Mapillary photos.
create table if not exists public.images (
  id             text primary key,             -- Mapillary id
  captured_at    timestamptz,
  compass_angle  real,
  route_type     text,
  accessibility  smallint,                     -- 1 not accessible ... 5 fully accessible
  n_barriers     integer,
  summary        text,
  segment_id     bigint references public.segments (id) on delete set null,
  geom           extensions.geometry(Point, 4326) not null
);
create index if not exists images_geom_idx    on public.images using gist (geom);
create index if not exists images_segment_idx on public.images (segment_id);

-- Barriers detected by the photo analysis.
create table if not exists public.barriers (
  id           bigint primary key,
  image_id     text not null references public.images (id) on delete cascade,
  segment_id   bigint references public.segments (id) on delete set null,
  category     text not null,
  severity     smallint not null,              -- 1 minor ... 5 impassable by wheelchair
  confidence   real,
  position     text,                           -- left | center | right in the photo
  description  text,
  geom         extensions.geometry(Point, 4326) not null
);
create index if not exists barriers_geom_idx    on public.barriers using gist (geom);
create index if not exists barriers_segment_idx on public.barriers (segment_id);

-- --------------------------------------------- access: public read
-- The frontend uses the publishable key (anon role): it can only read.
-- Data upload uses the secret key, which bypasses the policies.

alter table public.segments enable row level security;
alter table public.images   enable row level security;
alter table public.barriers enable row level security;

drop policy if exists "lettura pubblica" on public.segments;
drop policy if exists "lettura pubblica" on public.images;
drop policy if exists "lettura pubblica" on public.barriers;
create policy "lettura pubblica" on public.segments for select to anon, authenticated using (true);
create policy "lettura pubblica" on public.images   for select to anon, authenticated using (true);
create policy "lettura pubblica" on public.barriers for select to anon, authenticated using (true);

-- ---------------------------------------------------------------- routing

-- Graph node closest to a point (end of the closest segment).
-- With skip_impassable it avoids starting from a staircase.
create or replace function public.nearest_vertex(
  lon double precision, lat double precision, skip_impassable boolean default true)
returns bigint
language sql stable
set search_path = public, extensions
as $$
  with p as (select st_setsrid(st_makepoint(lon, lat), 4326) as g)
  select case
           when st_distance(st_startpoint(s.geom), p.g) <= st_distance(st_endpoint(s.geom), p.g)
           then s.source else s.target
         end
  from public.segments s, p
  where not (skip_impassable and s.impassable)
  order by s.geom <-> p.g
  limit 1;
$$;

-- Cost of a segment by profile:
--   wheelchair        impassable segments excluded; cost = length x (1 + 2 x (1 - score/100))
--   reduced_mobility  as above but impassable ones cost 10 times more (avoided, not forbidden)
--   shortest          length only (for comparison)
-- Segments without data (score null) count as score 70: neither rewarded nor excluded.
create or replace function public.route_cost_sql(profile text)
returns text
language sql immutable
as $$
  select case profile
    when 'shortest' then 'length_m'
    when 'reduced_mobility' then
      'length_m * (1 + 2 * (1 - coalesce(score, 70) / 100)) * case when impassable then 10 else 1 end'
    when 'wheelchair' then
      'case when impassable then -1 else length_m * (1 + 2 * (1 - coalesce(score, 70) / 100)) end'
  end;
$$;

-- Route between two points. Returns a GeoJSON FeatureCollection:
--   features            the route's segments, in order, with score and barriers
--   properties          length, average score (weighted by the length of segments with data),
--                       km without data, impassable segments crossed
--   properties.barriers the barriers on the route's segments (FeatureCollection)
-- Called by the frontend: supabase.rpc('accessible_route', {start_lon, start_lat, end_lon, end_lat, profile})
create or replace function public.accessible_route(
  start_lon double precision, start_lat double precision,
  end_lon double precision, end_lat double precision,
  profile text default 'wheelchair')
returns json
language plpgsql stable
set search_path = public, extensions
as $$
declare
  v_cost   text := public.route_cost_sql(profile);
  v_start  bigint;
  v_end    bigint;
  v_result json;
begin
  if v_cost is null then
    raise exception 'profile non valido: % (usa wheelchair, reduced_mobility o shortest)', profile;
  end if;
  v_start := public.nearest_vertex(start_lon, start_lat, profile = 'wheelchair');
  v_end   := public.nearest_vertex(end_lon, end_lat, profile = 'wheelchair');

  with path as (
    select d.seq, d.edge
    from pgr_dijkstra(
      format('select id, source, target, %s as cost from public.segments', v_cost),
      v_start, v_end, directed => false) d
    where d.edge > 0
  ),
  route as (
    select p.seq, s.* from path p join public.segments s on s.id = p.edge
  ),
  route_barriers as (
    select b.* from public.barriers b where b.segment_id in (select id from route)
  )
  select json_build_object(
    'type', 'FeatureCollection',
    'properties', json_build_object(
      'profile', profile,
      'found', count(*) > 0,
      'length_m', round(coalesce(sum(r.length_m), 0)::numeric, 1),
      'avg_score', round((sum(r.score * r.length_m) filter (where r.score is not null)
                          / nullif(sum(r.length_m) filter (where r.score is not null), 0))::numeric, 1),
      'unknown_length_m', round(coalesce(sum(r.length_m) filter (where r.score is null), 0)::numeric, 1),
      'impassable_segments', count(*) filter (where r.impassable),
      'barriers', json_build_object(
        'type', 'FeatureCollection',
        'features', coalesce((
          select json_agg(json_build_object(
            'type', 'Feature',
            'geometry', st_asgeojson(rb.geom)::json,
            'properties', json_build_object(
              'id', rb.id, 'category', rb.category, 'severity', rb.severity,
              'confidence', rb.confidence, 'description', rb.description,
              'segment_id', rb.segment_id, 'image_id', rb.image_id)))
          from route_barriers rb), '[]'::json))
    ),
    'features', coalesce(json_agg(json_build_object(
      'type', 'Feature',
      'geometry', st_asgeojson(r.geom)::json,
      'properties', json_build_object(
        'seq', r.seq, 'segment_id', r.id, 'name', r.name, 'highway', r.highway,
        'length_m', r.length_m, 'score', r.score, 'impassable', r.impassable,
        'barriers', r.barriers)) order by r.seq), '[]'::json)
  ) into v_result
  from route r;

  return v_result;
end;
$$;

-- Map data in a rectangle: segments (only with a score, by default) and barriers.
-- Called by the frontend: supabase.rpc('map_data', {min_lon, min_lat, max_lon, max_lat})
create or replace function public.map_data(
  min_lon double precision, min_lat double precision,
  max_lon double precision, max_lat double precision,
  only_scored boolean default true)
returns json
language sql stable
set search_path = public, extensions
as $$
  with box as (select st_makeenvelope(min_lon, min_lat, max_lon, max_lat, 4326) as g)
  select json_build_object(
    'segments', json_build_object('type', 'FeatureCollection', 'features', coalesce((
      select json_agg(json_build_object(
        'type', 'Feature', 'geometry', st_asgeojson(s.geom)::json,
        'properties', json_build_object(
          'id', s.id, 'name', s.name, 'highway', s.highway, 'length_m', s.length_m,
          'n_images', s.n_images, 'score', s.score, 'max_severity', s.max_severity,
          'impassable', s.impassable, 'barriers', s.barriers)))
      from public.segments s, box
      where s.geom && box.g and (not only_scored or s.score is not null)), '[]'::json)),
    'barriers', json_build_object('type', 'FeatureCollection', 'features', coalesce((
      select json_agg(json_build_object(
        'type', 'Feature', 'geometry', st_asgeojson(b.geom)::json,
        'properties', json_build_object(
          'id', b.id, 'category', b.category, 'severity', b.severity,
          'confidence', b.confidence, 'description', b.description,
          'segment_id', b.segment_id, 'image_id', b.image_id)))
      from public.barriers b, box
      where b.geom && box.g), '[]'::json))
  );
$$;

grant execute on function public.nearest_vertex(double precision, double precision, boolean) to anon, authenticated;
grant execute on function public.accessible_route(double precision, double precision, double precision, double precision, text) to anon, authenticated;
grant execute on function public.map_data(double precision, double precision, double precision, double precision, boolean) to anon, authenticated;
