-- Fix: empty route when a point projects exactly onto the end of
-- a segment (fraction 0 or 1). In that case pgr_withPoints does not recognise the point as
-- start/end and returns an empty result (e.g. from the Chiesa di San Nicolo').
-- The position is kept inside the segment by a minimal fraction (0.0001: 2 mm on
-- a 20 m segment), invisible on the map.
-- Run in the SQL Editor after 0002_routing_precision.sql. Idempotent.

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
  where s.main_network and not (skip_impassable and s.impassable)
  order by s.geom <-> p.g
  limit 1;
$$;

grant execute on function public.snap_to_network(double precision, double precision, boolean) to anon, authenticated;
