"""Generates the demo GeoJSON files by calling accessible_route on Supabase.

Writes to data/export/:
  demo_route_shortest.geojson    accessible_route response, shortest profile
  demo_route_wheelchair.geojson  accessible_route response, wheelchair profile
  demo_centro_storico.geojson    the two routes + barriers + start/end in a single
                                 file with colours (simplestyle), to open on geojson.io:
                                 blue = wheelchair, red = shortest,
                                 orange = barrier severity 1-2, dark red = 3-5
  demo_preview.svg               image of the two routes on the area's street network,
                                 with a legend (for slides and the presentation)

Default pair: Gallerie delle Prigioni -> Chiesa di San Leonardo, chosen by simulating the two
routes on ~3,000 pairs of well-known places in Treviso. The shortest route (647 m) goes down
the steps of Piazza del Duomo and over very uneven cobblestones; the wheelchair one
(660 m, +13 m) goes along Via Barberia and Piazza Indipendenza with no severe barriers.

Examples (from backend/):
  python pipeline/demo_export.py
  python pipeline/demo_export.py --start 12.251025,45.67026 --end 12.234945,45.66702 \
      --start-name "Porta San Tomaso" --end-name "Porta Santi Quaranta"
"""

from __future__ import annotations

import argparse
import json
import math
import sqlite3
import sys
from html import escape
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import DATA_DIR, DB_PATH  # noqa: E402
from supabase_upload import parse_point, request, settings  # noqa: E402

EXPORT_DIR = DATA_DIR / "export"
STYLE = {
    "wheelchair": {"stroke": "#1565ff", "stroke-width": 8, "stroke-opacity": 0.6},
    "shortest":   {"stroke": "#e00000", "stroke-width": 3, "stroke-opacity": 1},
}


def severity_color(sev: int) -> str:
    return "#cc0000" if sev >= 3 else "#ff8800"


def combined(routes: dict[str, dict], start, end, start_name: str, end_name: str) -> dict:
    features = []
    for profile, route in routes.items():  # lines first: the wide blue one below, the red one on top
        for f in route["features"]:
            p = f["properties"]
            features.append({"type": "Feature", "geometry": f["geometry"], "properties": {
                "route": profile, "name": p["name"], "type": p["highway"],
                "length_m": round(p["length_m"]),
                "score": round(p["score"]) if p["score"] is not None else None,
                "barriers": ", ".join(sorted(p["barriers"])) or None,
                **STYLE[profile]}})
    for profile, route in routes.items():
        for b in route["properties"]["barriers"]["features"]:
            p = b["properties"]
            features.append({"type": "Feature", "geometry": b["geometry"], "properties": {
                "route": profile, "barrier": p["category"], "severity": p["severity"],
                "description": p["description"], "photos": p.get("n_images"), "source": p.get("source"),
                "marker-size": "small", "marker-color": severity_color(p["severity"])}})
    for label, (lon, lat) in ((f"Start: {start_name}", start), (f"End: {end_name}", end)):
        features.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]},
                         "properties": {"name": label, "marker-color": "#000000", "marker-size": "large"}})
    return {"type": "FeatureCollection", "features": features}


def preview_svg(routes: dict[str, dict], start, end, start_name: str, end_name: str) -> str:
    """Image of the two routes on the area's street network (from the local DB), for slides and README."""
    rs, rw = routes["shortest"], routes["wheelchair"]
    pts = [p for r in (rs, rw) for f in r["features"] for p in f["geometry"]["coordinates"]] + [start, end]
    m_lon, m_lat = 111_320 * math.cos(math.radians(pts[0][1])), 110_540
    pad, pad_x, width = 70, 150, 1000
    minlon, maxlon = min(p[0] for p in pts) - pad_x / m_lon, max(p[0] for p in pts) + pad_x / m_lon
    minlat, maxlat = min(p[1] for p in pts) - pad / m_lat, max(p[1] for p in pts) + pad / m_lat
    scale = width / ((maxlon - minlon) * m_lon)
    height = int((maxlat - minlat) * m_lat * scale)

    def xy(lon, lat):
        return (lon - minlon) * m_lon * scale, (maxlat - lat) * m_lat * scale

    def path(coords):
        return "M" + " L".join(f"{x:.1f},{y:.1f}" for x, y in (xy(*c) for c in coords))

    def merged(route):  # a single path: no overlapping joints between segments
        co = []
        for f in route["features"]:
            g = f["geometry"]["coordinates"]
            co.extend(g if not co else g[1:])
        return co

    def halo(x, y, text, size=15, weight=400, anchor="start", color="#111"):
        return (f'<text x="{x:.0f}" y="{y:.0f}" font-size="{size}" font-weight="{weight}" fill="{color}" '
                f'stroke="#fff" stroke-width="4" paint-order="stroke" text-anchor="{anchor}">{escape(text)}</text>')

    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height + 110}" width="{width}" '
           f'height="{height + 110}" font-family="Segoe UI, Arial, sans-serif">',
           f'<rect width="{width}" height="{height + 110}" fill="#ffffff"/>']
    if DB_PATH.exists():
        conn = sqlite3.connect(DB_PATH)
        for coords, hw in conn.execute("SELECT coords, highway FROM segments"):
            co = json.loads(coords)
            if any(minlon <= x <= maxlon and minlat <= y <= maxlat for x, y in co):
                w = 1.6 if hw in ("footway", "path", "cycleway", "steps", "service", "track", "corridor") else 3
                out.append(f'<path d="{path(co)}" fill="none" stroke="#d9dde3" stroke-width="{w}" stroke-linecap="round"/>')
    out.append(f'<path d="{path(merged(rw))}" fill="none" stroke="#1565ff" stroke-width="11" stroke-opacity="0.55" '
               f'stroke-linecap="round" stroke-linejoin="round"/>')
    out.append(f'<path d="{path(merged(rs))}" fill="none" stroke="#e00000" stroke-width="4" '
               f'stroke-linecap="round" stroke-linejoin="round"/>')

    # Labels without overlaps: first start/end and stairs, then the street names
    taken = []

    def free(x0, y0, x1, y1):
        if x0 < 0 or x1 > width or y0 < 0 or y1 > height:
            return False
        return all(x1 + 4 < a or x0 - 4 > c or y1 + 4 < b or y0 - 4 > d for a, b, c, d in taken)

    for lon, lat in (start, end):
        x, y = xy(lon, lat)
        name = start_name if (lon, lat) == tuple(start) else end_name
        taken.append((x - len(name) * 5, y + 18, x + len(name) * 5, y + 38))
    stairs_labels = []
    for r in (rs, rw):
        names = {f["properties"]["segment_id"]: f["properties"]["name"] for f in r["features"]}
        for b in r["properties"]["barriers"]["features"]:
            p = b["properties"]
            if p["category"] == "stairs" and p["id"] not in {s[0] for s in stairs_labels}:
                x, y = xy(*b["geometry"]["coordinates"])
                name = names.get(p["segment_id"])  # outside the f-string: Python < 3.12
                text = f"stairs ({name})" if name else "stairs"
                stairs_labels.append((p["id"], x, y, text))
                taken.append((x + 14, y - 28, x + 14 + len(text) * 8, y - 10))

    # Street names: first the ones that tell the two routes apart, then the shared ones
    longest, total = {}, {}
    for key, r in (("s", rs), ("w", rw)):
        for f in r["features"]:
            n = f["properties"]["name"]
            if not n:
                continue
            total.setdefault(n, {"s": 0.0, "w": 0.0})[key] += f["properties"]["length_m"]
            if f["properties"]["length_m"] > longest.get(n, (0, None))[0]:
                co = f["geometry"]["coordinates"]
                longest[n] = (f["properties"]["length_m"], co[len(co) // 2])
    only = [n for n, t in total.items() if not (t["s"] and t["w"])]
    shared = [n for n, t in total.items() if t["s"] and t["w"]]
    placed = 0
    for n in (sorted(only, key=lambda n: -sum(total[n].values())) +
              sorted(shared, key=lambda n: -sum(total[n].values()))):
        if placed >= 6 or any(n in s[3] for s in stairs_labels):
            continue
        x, y = xy(*longest[n][1])
        box = (x + 8, y - 21, x + 8 + len(n) * 7.2, y - 5)
        if free(*box):
            taken.append(box)
            out.append(halo(x + 8, y - 8, n, size=14, color="#5b6470"))
            placed += 1

    for _, x, y, text in stairs_labels:
        out.append(f'<rect x="{x - 9:.1f}" y="{y - 9:.1f}" width="18" height="18" fill="#111" '
                   f'stroke="#fff" stroke-width="2"/>')
        out.append(halo(x + 14, y - 14, text, weight=600))
    for r in (rs, rw):
        for b in r["properties"]["barriers"]["features"]:
            p = b["properties"]
            x, y = xy(*b["geometry"]["coordinates"])
            if p["category"] == "stairs":
                continue
            col, rad = ("#a00000", 7) if p["severity"] >= 3 else ("#ff8800", 5)
            out.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{rad}" fill="{col}" stroke="#fff" stroke-width="1.5"/>')

    for (lon, lat), name in ((start, start_name), (end, end_name)):
        x, y = xy(lon, lat)
        out.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="10" fill="#000" stroke="#fff" stroke-width="3"/>')
        out.append(halo(x, y + 34, name, size=17, weight=700, anchor="middle", color="#000"))

    def severe(r):
        return sum(b["properties"]["severity"] >= 3 for b in r["properties"]["barriers"]["features"])

    ps, pw, y0, lx = rs["properties"], rw["properties"], height + 20, 640
    out += [
        f'<line x1="20" y1="{y0 + 12}" x2="70" y2="{y0 + 12}" stroke="#1565ff" stroke-width="11" stroke-opacity="0.55"/>',
        f'<text x="82" y="{y0 + 18}" font-size="17" fill="#111"><tspan font-weight="700">Wheelchair</tspan>: '
        f'{pw["length_m"]:.0f} m, {severe(rw)} severe barriers, average score {pw["avg_score"]:.0f}</text>',
        f'<line x1="20" y1="{y0 + 48}" x2="70" y2="{y0 + 48}" stroke="#e00000" stroke-width="4"/>',
        f'<text x="82" y="{y0 + 54}" font-size="17" fill="#111"><tspan font-weight="700">Shortest</tspan>: '
        f'{ps["length_m"]:.0f} m, {severe(rs)} severe barriers{" (stairs included)" if ps["impassable_segments"] else ""}, '
        f'average score {ps["avg_score"]:.0f}</text>',
        f'<circle cx="{lx}" cy="{y0 + 12}" r="7" fill="#a00000"/>'
        f'<text x="{lx + 14}" y="{y0 + 18}" font-size="15" fill="#333">severe barrier (3-5)</text>',
        f'<circle cx="{lx}" cy="{y0 + 48}" r="5" fill="#ff8800"/>'
        f'<text x="{lx + 14}" y="{y0 + 54}" font-size="15" fill="#333">minor barrier (1-2)</text>',
        f'<rect x="{lx + 175}" y="{y0 + 3}" width="18" height="18" fill="#111"/>'
        f'<text x="{lx + 201}" y="{y0 + 18}" font-size="15" fill="#333">stairs</text>',
        "</svg>"]
    return "\n".join(out)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--start", type=parse_point, default=(12.2421599, 45.6665887), help="lon,lat")
    p.add_argument("--end", type=parse_point, default=(12.2488036, 45.6657587), help="lon,lat")
    p.add_argument("--start-name", default="Gallerie delle Prigioni")
    p.add_argument("--end-name", default="Chiesa di San Leonardo")
    args = p.parse_args()

    url, key = settings(need_secret=False)
    params = {"start_lon": args.start[0], "start_lat": args.start[1],
              "end_lon": args.end[0], "end_lat": args.end[1]}
    EXPORT_DIR.mkdir(parents=True, exist_ok=True)

    routes = {}
    for profile in ("wheelchair", "shortest"):
        route = request("POST", f"{url}/rest/v1/rpc/accessible_route", key, params | {"profile": profile})
        if not route["features"]:
            raise SystemExit(f"No {profile} route between the two points: {route['properties']}")
        routes[profile] = route
        path = EXPORT_DIR / f"demo_route_{profile}.geojson"
        path.write_text(json.dumps(route, ensure_ascii=False), encoding="utf-8")
        pr = route["properties"]
        print(f"{path.name}: {pr['length_m']:.0f} m, average score {pr['avg_score']}, "
              f"{len(pr['barriers']['features'])} barriers, {len(route['features'])} segments")

    path = EXPORT_DIR / "demo_centro_storico.geojson"
    path.write_text(json.dumps(combined(routes, args.start, args.end, args.start_name, args.end_name),
                               ensure_ascii=False), encoding="utf-8")
    print(f"{path.name}: ready (open it on geojson.io)")

    path = EXPORT_DIR / "demo_preview.svg"
    path.write_text(preview_svg(routes, args.start, args.end, args.start_name, args.end_name), encoding="utf-8")
    print(f"{path.name}: preview of the two routes (opens in the browser)")


if __name__ == "__main__":
    main()
