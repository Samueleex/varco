-- More precise routing:
--  1. start/end points snap only to the main network
--     (segments.main_network), never to disconnected pieces such as an isolated churchyard;
--  2. start and end coincide with the chosen point: the point is projected onto the
--     closest segment (pgr_withPoints) and the first/last segments are trimmed.
-- Run in the SQL Editor after 0001_init.sql. Idempotent.

alter table public.segments add column if not exists main_network boolean not null default false;
create index if not exists segments_main_geom_idx on public.segments using gist (geom) where main_network;

-- Closest main-network segment and position of the point along it (0-1).
create or replace function public.snap_to_network(
  lon double precision, lat double precision, skip_impassable boolean default true)
returns table (segment_id bigint, fraction double precision, distance_m double precision)
language sql stable
set search_path = public, extensions
as $$
  with p as (select st_setsrid(st_makepoint(lon, lat), 4326) as g)
  select s.id,
         st_linelocatepoint(s.geom, p.g),
         st_distance(s.geom::geography, p.g::geography)
  from public.segments s, p
  where s.main_network and not (skip_impassable and s.impassable)
  order by s.geom <-> p.g
  limit 1;
$$;

-- Compatibility: closest node, now only on the main network.
create or replace function public.nearest_vertex(
  lon double precision, lat double precision, skip_impassable boolean default true)
returns bigint
language sql stable
set search_path = public, extensions
as $$
  select case when n.fraction <= 0.5 then s.source else s.target end
  from public.snap_to_network(lon, lat, skip_impassable) n
  join public.segments s on s.id = n.segment_id;
$$;

drop function if exists public.accessible_route(double precision, double precision, double precision, double precision, text);

-- Route between two points. Returns a GeoJSON FeatureCollection:
--   features            the route's segments in order (first and last trimmed at the point),
--                       with actual length_m, score, impassable and the segment's barriers
--   properties          profile, found, length_m, avg_score (weighted by the length of
--                       segments with data), unknown_length_m, impassable_segments,
--                       start/end (snapped point and distance from the requested point),
--                       barriers (FeatureCollection of the barriers on the route's segments)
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
  v_cost   text := public.route_cost_sql(profile);
  v_skip   boolean := profile = 'wheelchair';
  s1 record;
  s2 record;
  v_result json;
begin
  if v_cost is null then
    raise exception 'profile non valido: % (usa wheelchair, reduced_mobility o shortest)', profile;
  end if;
  select * into s1 from public.snap_to_network(start_lon, start_lat, v_skip);
  select * into s2 from public.snap_to_network(end_lon, end_lat, v_skip);
  if s1.segment_id is null or s2.segment_id is null then
    return json_build_object('type', 'FeatureCollection', 'features', '[]'::json,
                             'properties', json_build_object('profile', profile, 'found', false));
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
    select p.seq, p.id, p.name, p.highway, p.score, p.impassable, p.barriers,
           p.length_m * abs(p.f_to - p.f_from) as part_length_m,
           case when p.f_from <= p.f_to
                then st_linesubstring(p.geom, p.f_from, p.f_to)
                else st_reverse(st_linesubstring(p.geom, p.f_to, p.f_from)) end as geom
    from pieces p
    where p.f_from <> p.f_to
  ),
  route_barriers as (
    select b.* from public.barriers b where b.segment_id in (select id from route)
  )
  select json_build_object(
    'type', 'FeatureCollection',
    'properties', json_build_object(
      'profile', profile,
      'found', count(*) > 0,
      'length_m', round(coalesce(sum(r.part_length_m), 0)::numeric, 1),
      'avg_score', round((sum(r.score * r.part_length_m) filter (where r.score is not null)
                          / nullif(sum(r.part_length_m) filter (where r.score is not null), 0))::numeric, 1),
      'unknown_length_m', round(coalesce(sum(r.part_length_m) filter (where r.score is null), 0)::numeric, 1),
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
              'confidence', rb.confidence, 'description', rb.description,
              'segment_id', rb.segment_id, 'image_id', rb.image_id)))
          from route_barriers rb), '[]'::json))
    ),
    'features', coalesce(json_agg(json_build_object(
      'type', 'Feature',
      'geometry', st_asgeojson(r.geom)::json,
      'properties', json_build_object(
        'seq', r.seq, 'segment_id', r.id, 'name', r.name, 'highway', r.highway,
        'length_m', round(r.part_length_m::numeric, 1), 'score', r.score,
        'impassable', r.impassable, 'barriers', r.barriers)) order by r.seq), '[]'::json)
  ) into v_result
  from route r;

  return v_result;
end;
$$;

grant execute on function public.snap_to_network(double precision, double precision, boolean) to anon, authenticated;
grant execute on function public.nearest_vertex(double precision, double precision, boolean) to anon, authenticated;
grant execute on function public.accessible_route(double precision, double precision, double precision, double precision, text) to anon, authenticated;
