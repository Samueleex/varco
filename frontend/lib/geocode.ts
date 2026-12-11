// Ricerca indirizzi con Nominatim (OpenStreetMap), limitata alla città scelta: "Piazza dei Signori"
// c'è a Treviso, Padova, Vicenza e Verona.
import { getLang, tr } from "./i18n";
import type { LngLat, Place } from "./types";

const BASE = "https://nominatim.openstreetmap.org";

interface NominatimItem {
  lat: string;
  lon: string;
  name?: string;
  display_name: string;
  address?: Record<string, string>;
}

function shortLabel(it: NominatimItem): string {
  const a = it.address ?? {};
  const street = a.road || a.pedestrian || a.square || a.footway;
  const main = it.name || street || it.display_name.split(",")[0];
  const num = a.house_number && street && main === street ? ` ${a.house_number}` : "";
  return `${main}${num}`;
}

// bbox: ovest, sud, est, nord (riquadro della città)
export async function searchPlaces(
  q: string,
  bbox: [number, number, number, number],
  signal?: AbortSignal
): Promise<Place[]> {
  const [w, s, e, n] = bbox;
  const params = new URLSearchParams({
    format: "jsonv2",
    q,
    viewbox: `${w},${n},${e},${s}`, // formato di Nominatim: minlon,maxlat,maxlon,minlat
    bounded: "1",
    limit: "6",
    addressdetails: "1",
    "accept-language": getLang(),
  });
  const res = await fetch(`${BASE}/search?${params}`, { signal });
  if (!res.ok) throw new Error(tr().searchUnavailable);
  const items: NominatimItem[] = await res.json();
  // Nominatim restituisce spesso lo stesso luogo più volte (la piazza, la fermata, l'area pedonale):
  // ne teniamo uno per nome entro 80 m, poi distinguiamo gli omonimi rimasti con il quartiere.
  const kept: { label: string; key: string; zone: string; coords: LngLat }[] = [];
  for (const it of items) {
    const coords: LngLat = [Number(it.lon), Number(it.lat)];
    const label = shortLabel(it);
    const key = label.toLowerCase(); // "Piazza dei Signori" e "Piazza Dei Signori" sono lo stesso nome
    if (kept.some((k) => k.key === key && metres(k.coords, coords) < 80)) continue;
    kept.push({ label, key, zone: zone(it), coords });
  }
  return kept.map((k) => {
    const twin = kept.some((o) => o !== k && o.key === k.key);
    return { label: twin && k.zone ? `${k.label} · ${k.zone}` : k.label, coords: k.coords };
  });
}

function zone(it: NominatimItem): string {
  const a = it.address ?? {};
  return a.suburb || a.quarter || a.neighbourhood || a.city_district || a.hamlet || a.village || "";
}

function metres(a: LngLat, b: LngLat) {
  const dx = (a[0] - b[0]) * 111320 * Math.cos((a[1] * Math.PI) / 180);
  const dy = (a[1] - b[1]) * 110540;
  return Math.hypot(dx, dy);
}

export async function reversePlace(coords: LngLat): Promise<string> {
  try {
    const params = new URLSearchParams({
      format: "jsonv2",
      lat: String(coords[1]),
      lon: String(coords[0]),
      zoom: "18",
      addressdetails: "1",
      "accept-language": getLang(),
    });
    const res = await fetch(`${BASE}/reverse?${params}`);
    if (!res.ok) throw new Error();
    return shortLabel(await res.json());
  } catch {
    return tr().pointOnMap;
  }
}
