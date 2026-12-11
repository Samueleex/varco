-- No more reads of the whole segments table on every request.
-- With all the cities uploaded the table went from 14 thousand to 172 thousand segments, and the full
-- reads done on every request were enough to exceed the publishable key's maximum time
-- (3 s, error 57014) when the database is "cold", i.e. with the data not yet in memory:
--  1. map_data called unknown_score() (median of all the photographed segments) at every move
--     of the map. The frontend does not use that value: removed from the response.
--  2. accessible_route computed the same median over all the cities. Now it uses the one of the route's
--     city, read from a small index on (city, score) instead of from the table. The same
--     index also serves unknown_score() (all the cities), which stays for anyone using it by hand.
--  3. The route graph (id, source, target and the cost fields of the city's segments) is
--     read from an index that already contains those fields, without going through the table rows, which
--     with the geometries are much larger. Replaces the index on city from 0005.
-- The route stays as in 0005, except for the value of segments without data, now per city.
-- Run in the SQL Editor after 0005. Idempotent. Optional check at the end of the file.

-- 1-2. Median of a city's photographed segments
create index if not exists segments_city_scored_idx on public.segments (city, score)
  where n_images > 0 and score is not null;

create or replace function public.city_unknown_score(p_city text)
returns double precision
language sql stable
set search_path = public, extensions
as $$
  select coalesce(percentile_cont(0.5) within group (order by score), 80)
  from public.segments
  where city = p_city and n_images > 0 and score is not null;
$$;

-- 3. The city's graph. If route_cost_sql starts using other fields, they must be added here:
--    otherwise the route stays correct but goes back to reading the table.
create index if not exists segments_city_graph_idx on public.segments (city)
  include (id, source, target, length_m, score, impassable);
drop index if exists public.segments_city_idx;

-- As in 0005: only how v_unknown is obtained changes (the city's median, once the city is found).
create or replace function public.accessible_route(
  start_lon double precision, start_lat double precision,
  end_lon double precision, end_lat double precision,
  profile text default 'wheelchair')
returns json
language plpgsql stable
set search_path = public, extensions
as $$
declare
  v_unknown double precision;
  v_cost    text;
  v_skip    boolean := profile = 'wheelchair';
  s1 record;
  s2 record;
  v_result  json;
  v_city    text;
begin
  if public.route_cost_sql(profile, 80) is null then
    raise exception 'profile non valido: % (usa wheelchair, reduced_mobility o shortest)', profile;
  end if;
  select * into s1 from public.snap_to_network(start_lon, start_lat, v_skip);
  select * into s2 from public.snap_to_network(end_lon, end_lat, v_skip);
  if s1.segment_id is null or s2.segment_id is null then
    return json_build_object('type', 'FeatureCollection', 'features', '[]'::json,
      'properties', json_build_object('profile', profile, 'found', false,
        'reason', 'Nessun tratto della rete vicino al punto di partenza o di arrivo'));
  end if;

  -- Each city has its own network: the graph is built only from the starting city's segments.
  select s.city into v_city from public.segments s where s.id = s1.segment_id;
  if v_city is distinct from (select s.city from public.segments s where s.id = s2.segment_id) then
    return json_build_object('type', 'FeatureCollection', 'features', '[]'::json,
      'properties', json_build_object('profile', profile, 'found', false,
        'reason', 'Partenza e arrivo sono in due citta'' diverse'));
  end if;

  -- Segments without data count as the city's typical segment.
  v_unknown := public.city_unknown_score(v_city);
  v_cost := public.route_cost_sql(profile, v_unknown);

  with raw as (
    -- The points have negative ids in the result: -1 start, -2 end.
    select w.seq, w.node, w.edge, lead(w.node) over (order by w.seq) as next_node
    from pgr_withPoints(
      format('select id, source, target, %s as cost from public.segments where city = %L', v_cost, v_city),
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

-- As in 0004, without unknown_score: segments (only with a score, by default) and barriers in the rectangle.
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

grant execute on function public.city_unknown_score(text) to anon, authenticated;

-- Updated statistics, so the planner picks the new indexes right away.
analyze public.segments;

notify pgrst, 'reload schema';

-- Optional check, one query at a time in the SQL Editor:
--   explain (analyze, buffers)
--   select id, source, target, length_m, score, impassable from public.segments where city = 'venezia';
--     expected: Index Only Scan using segments_city_graph_idx
--   explain (analyze, buffers)
--   select percentile_cont(0.5) within group (order by score) from public.segments
--   where city = 'padova' and n_images > 0 and score is not null;
--     expected: Index Only Scan using segments_city_scored_idx
-- If "Heap Fetches" is high (rows just uploaded), run on its own: vacuum (analyze) public.segments;
