-- Goes back to the median of all the cities for segments without data (unknown_score(), as in 0004 and 0005).
-- 0006 used the median of the route's city, but in Verona and Vicenza it is 100: at least half
-- of the photographed segments score 100. There a segment without data was worth as much as one verified
-- without barriers, and it was no longer true that "a segment verified without barriers is preferred to an
-- unknown one" (0004). The median of all the cities (92 today) is also more stable while the analysis
-- of the photos goes on. The read of the whole table does not come back: unknown_score() uses the index
-- segments_city_scored_idx from 0006, and a call costs as much as the per-city one.
-- Run in the SQL Editor after 0006. Idempotent.

-- Same as 0005.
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
  v_city    text;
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

  -- Each city has its own network: the graph is built only from the starting city's segments.
  select s.city into v_city from public.segments s where s.id = s1.segment_id;
  if v_city is distinct from (select s.city from public.segments s where s.id = s2.segment_id) then
    return json_build_object('type', 'FeatureCollection', 'features', '[]'::json,
      'properties', json_build_object('profile', profile, 'found', false,
        'reason', 'Partenza e arrivo sono in due citta'' diverse'));
  end if;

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

-- Created by 0006, no longer needed (after the new accessible_route, which does not call it).
drop function if exists public.city_unknown_score(text);

notify pgrst, 'reload schema';
