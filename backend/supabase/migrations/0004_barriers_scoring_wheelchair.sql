-- Logic revision:
--  1. `barriers` holds the confirmed barriers: one per segment and category, with how many photos
--     see it and the source (ai | osm | ai+osm). The OSM-only ones (stairs, dirt surface...)
--     have no photo: image_id can be null.
--  2. segments.wheelchair_network: segments reachable by wheelchair without stairs. The
--     wheelchair profile snaps start and end only to these segments, so it always finds a
--     route (possibly from the closest reachable point, see properties.start/end).
--  3. segments.ai_rating: Gemma's average rating (1-5) of the segment's photos, informational only.
--  4. In routing, segments without data count as the median of the photographed segments
--     (unknown_score(), computed on the data), no longer a fixed 70.
--  5. The route lists only the barriers on the part actually travelled, in walking order.
-- Run in the SQL Editor after 0003. Idempotent. Then reload the data:
--   python pipeline/supabase_upload.py upload

alter table public.segments add column if not exists wheelchair_network boolean not null default false;
alter table public.segments add column if not exists ai_rating real;
create index if not exists segments_wc_geom_idx on public.segments using gist (geom) where wheelchair_network;

alter table public.barriers alter column image_id drop not null;
alter table public.barriers add column if not exists n_images integer not null default 0;
alter table public.barriers add column if not exists share real;
alter table public.barriers add column if not exists source text not null default 'ai';
alter table public.barriers add column if not exists image_ids jsonb not null default '[]'::jsonb;

-- Snapping: for the wheelchair only segments reachable without stairs, for the other profiles
-- the whole main network. The position stays inside the segment (see 0003).
create or replace function public.snap_to_network(
  lon double precision, lat double precision, skip_impassable boolean default true)
returns table (segment_id bigint, fraction double precision, distance_m double precision)
language sql stable
set search_path = public, extensions
as $$
  with p as (select st_setsrid(st_makepoint(lon, lat), 4326) as g)
  select s.id,
         least(greatest(st_linelocatepoint(s.geom, p.g), 0.0001), 0.9999),
         st_distance(s.geom::geography, p.g::geography)
  from public.segments s, p
  where case when skip_impassable then s.wheelchair_network else s.main_network end
  order by s.geom <-> p.g
  limit 1;
$$;

-- Score with which routing treats segments without data: the median of the photographed segments
-- (a "typical" segment). This way a segment verified without barriers is preferred to an unknown one,
-- and an unknown one to one with known barriers.
create or replace function public.unknown_score()
returns double precision
language sql stable
set search_path = public, extensions
as $$
  select coalesce(percentile_cont(0.5) within group (order by score), 80)
  from public.segments
  where n_images > 0 and score is not null;
$$;

create or replace function public.route_cost_sql(profile text, unknown_score double precision)
returns text
language sql immutable
as $$
  select case profile
    when 'shortest' then 'length_m'
    when 'reduced_mobility' then format(
      'length_m * (1 + 2 * (1 - coalesce(score, %s) / 100)) * case when impassable then 10 else 1 end',
      round(unknown_score::numeric, 1))
    when 'wheelchair' then format(
      'case when impassable then -1 else length_m * (1 + 2 * (1 - coalesce(score, %s) / 100)) end',
      round(unknown_score::numeric, 1))
  end;
$$;

-- Route between two points. Returns a GeoJSON FeatureCollection:
--   features            the route's segments in order (first and last trimmed at the point),
--                       with actual length_m, score, ai_rating, impassable and barrier summary
--   properties          profile, found, reason (if not found), length_m, avg_score (weighted
--                       by the length of segments with data), unknown_length_m, unknown_score,
--                       impassable_segments, start/end (snapped segment and distance from the
--                       requested point), barriers (FeatureCollection, in walking order)
-- Frontend: supabase.rpc('accessible_route', {start_lon, start_lat, end_lon, end_lat, profile})
create or replace function public.accessible_route(
  start_lon double precision, start_lat double precision,
  end_lon double precision, end_lat double precision,
  profile text default 'wheelchair')
returns json
language plpgsql stable
set search_path = public, extensions
as $$
declare
  v_unknown double precision := public.unknown_score();
  v_cost    text := public.route_cost_sql(profile, v_unknown);
  v_skip    boolean := profile = 'wheelchair';
  s1 record;
  s2 record;
  v_result  json;
begin
  if v_cost is null then
    raise exception 'profile non valido: % (usa wheelchair, reduced_mobility o shortest)', profile;
  end if;
  select * into s1 from public.snap_to_network(start_lon, start_lat, v_skip);
  select * into s2 from public.snap_to_network(end_lon, end_lat, v_skip);
  if s1.segment_id is null or s2.segment_id is null then
    return json_build_object('type', 'FeatureCollection', 'features', '[]'::json,
      'properties', json_build_object('profile', profile, 'found', false,
        'reason', 'Nessun tratto della rete vicino al punto di partenza o di arrivo'));
  end if;

  with raw as (
    -- The points have negative ids in the result: -1 start, -2 end.
    select w.seq, w.node, w.edge, lead(w.node) over (order by w.seq) as next_node
    from pgr_withPoints(
      format('select id, source, target, %s as cost from public.segments', v_cost),
      format('select 1 as pid, %s::bigint as edge_id, %s::float8 as fraction, ''b''::char as side '
             'union all select 2, %s::bigint, %s::float8, ''b''::char',
             s1.segment_id, s1.fraction, s2.segment_id, s2.fraction),
      -1, -2, directed => false, driving_side => 'b') w
  ),
  pieces as (
    -- Position (0-1) along the segment of the entry and exit node.
    select r.seq, s.*,
      case r.node when -1 then s1.fraction when -2 then s2.fraction
                  when s.source then 0 else 1 end as f_from,
      case r.next_node when -1 then s1.fraction when -2 then s2.fraction
                       when s.target then 1 else 0 end as f_to
    from raw r join public.segments s on s.id = r.edge
    where r.edge > 0
  ),
  route as (
    select p.seq, p.id, p.name, p.highway, p.score, p.ai_rating, p.impassable, p.barriers,
           p.f_from, p.f_to, p.geom as seg_geom,
           p.length_m * abs(p.f_to - p.f_from) as part_length_m,
           case when p.f_from <= p.f_to
                then st_linesubstring(p.geom, p.f_from, p.f_to)
                else st_reverse(st_linesubstring(p.geom, p.f_to, p.f_from)) end as geom
    from pieces p
    where p.f_from <> p.f_to
  ),
  route_barriers as (
    -- Only the barriers on the part travelled (matters for the first and last segment).
    select b.*, r.seq as route_seq,
           case when r.f_from <= r.f_to then x.frac else 1 - x.frac end as along
    from route r
    join public.barriers b on b.segment_id = r.id
    cross join lateral (select st_linelocatepoint(r.seg_geom, b.geom) as frac) x
    where x.frac between least(r.f_from, r.f_to) - 0.000001 and greatest(r.f_from, r.f_to) + 0.000001
  )
  select json_build_object(
    'type', 'FeatureCollection',
    'properties', json_build_object(
      'profile', profile,
      'found', count(*) > 0,
      'reason', case when count(*) = 0 then 'Partenza e arrivo coincidono oppure non sono collegati' end,
      'length_m', round(coalesce(sum(r.part_length_m), 0)::numeric, 1),
      'avg_score', round((sum(r.score * r.part_length_m) filter (where r.score is not null)
                          / nullif(sum(r.part_length_m) filter (where r.score is not null), 0))::numeric, 1),
      'unknown_length_m', round(coalesce(sum(r.part_length_m) filter (where r.score is null), 0)::numeric, 1),
      'unknown_score', round(v_unknown::numeric, 1),
      'impassable_segments', count(*) filter (where r.impassable),
      'start', json_build_object('segment_id', s1.segment_id, 'distance_m', round(s1.distance_m::numeric, 1)),
      'end',   json_build_object('segment_id', s2.segment_id, 'distance_m', round(s2.distance_m::numeric, 1)),
      'barriers', json_build_object(
        'type', 'FeatureCollection',
        'features', coalesce((
          select json_agg(json_build_object(
            'type', 'Feature',
            'geometry', st_asgeojson(rb.geom)::json,
            'properties', json_build_object(
              'id', rb.id, 'category', rb.category, 'severity', rb.severity,
              'confidence', rb.confidence, 'n_images', rb.n_images, 'share', rb.share,
              'source', rb.source, 'description', rb.description, 'segment_id', rb.segment_id,
              'image_id', rb.image_id, 'image_ids', rb.image_ids))
            order by rb.route_seq, rb.along)
          from route_barriers rb), '[]'::json))
    ),
    'features', coalesce(json_agg(json_build_object(
      'type', 'Feature',
      'geometry', st_asgeojson(r.geom)::json,
      'properties', json_build_object(
        'seq', r.seq, 'segment_id', r.id, 'name', r.name, 'highway', r.highway,
        'length_m', round(r.part_length_m::numeric, 1), 'score', r.score, 'ai_rating', r.ai_rating,
        'impassable', r.impassable, 'barriers', r.barriers)) order by r.seq), '[]'::json)
  ) into v_result
  from route r;

  return v_result;
end;
$$;

-- Map data in a rectangle: segments (only with a score, by default) and barriers.
-- Frontend: supabase.rpc('map_data', {min_lon, min_lat, max_lon, max_lat})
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
    'unknown_score', round(public.unknown_score()::numeric, 1),
    'segments', json_build_object('type', 'FeatureCollection', 'features', coalesce((
      select json_agg(json_build_object(
        'type', 'Feature', 'geometry', st_asgeojson(s.geom)::json,
        'properties', json_build_object(
          'id', s.id, 'name', s.name, 'highway', s.highway, 'length_m', s.length_m,
          'n_images', s.n_images, 'score', s.score, 'ai_rating', s.ai_rating,
          'max_severity', s.max_severity, 'impassable', s.impassable, 'barriers', s.barriers)))
      from public.segments s, box
      where s.geom && box.g and (not only_scored or s.score is not null)), '[]'::json)),
    'barriers', json_build_object('type', 'FeatureCollection', 'features', coalesce((
      select json_agg(json_build_object(
        'type', 'Feature', 'geometry', st_asgeojson(b.geom)::json,
        'properties', json_build_object(
          'id', b.id, 'category', b.category, 'severity', b.severity,
          'confidence', b.confidence, 'n_images', b.n_images, 'share', b.share,
          'source', b.source, 'description', b.description, 'segment_id', b.segment_id,
          'image_id', b.image_id, 'image_ids', b.image_ids)))
      from public.barriers b, box
      where b.geom && box.g), '[]'::json))
  );
$$;

drop function if exists public.route_cost_sql(text);

grant execute on function public.snap_to_network(double precision, double precision, boolean) to anon, authenticated;
grant execute on function public.unknown_score() to anon, authenticated;
grant execute on function public.route_cost_sql(text, double precision) to anon, authenticated;
grant execute on function public.accessible_route(double precision, double precision, double precision, double precision, text) to anon, authenticated;
grant execute on function public.map_data(double precision, double precision, double precision, double precision, boolean) to anon, authenticated;
