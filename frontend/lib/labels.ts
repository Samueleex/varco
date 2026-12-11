// Testi, colori e icone condivisi. Allineati al design "varco" (canvas di design).
import { tr } from "./i18n";
import type { BarrierProps, Profile, RouteResult } from "./types";

export const COLORS = {
  brand: "#0B4FB3",
  brandText: "#0A4396",
  alt: "#4F7FC4", // percorso alternativo: almeno 3:1 sullo sfondo della mappa
  lime: "#FFD400",
  ink: "#111111",
  muted: "#55585E",
  ground: "#FFFFFF",
  map: "#F0F0EE",
  line: "#DCDDE0",
  // Livelli di accessibilità: abbastanza scuri da staccarsi dallo sfondo della mappa (almeno 3:1)
  // e con luminosità diverse tra loro, così si distinguono anche senza vedere bene rosso e verde.
  good: "#1D8A4E",
  fair: "#B06000",
  bad: "#C0161B",
  nodata: "#74777D",
};

// Come la mappa disegna la rete: oltre al colore cambiano spessore (da zoom 14 a 18) e tratteggio,
// così i livelli si riconoscono anche senza distinguere i colori.
export interface NetLevel {
  key: "good" | "fair" | "bad" | "impassable"; // testo: tr().netLevels[key]
  color: string;
  width: [number, number];
  dash: number[] | null; // in multipli dello spessore
}

export const NET_LEVELS: NetLevel[] = [
  { key: "good", color: COLORS.good, width: [1.5, 4], dash: null },
  { key: "fair", color: COLORS.fair, width: [2.5, 6], dash: null },
  { key: "bad", color: COLORS.bad, width: [3.5, 8], dash: null },
  { key: "impassable", color: COLORS.bad, width: [3.5, 8], dash: [1.2, 0.9] },
];

// Percorsi di icone (viewBox 24x24, stroke).
export const ICONS = {
  wheelchair: "M11 4.5a1.5 1.5 0 1 0 0-.01M11 8v5h5l2 5M8.5 10.5a5.5 5.5 0 1 0 6.8 6.8",
  reduced_mobility: "M10 4.5a1.5 1.5 0 1 0 0-.01M10 8l-1 6 3 3v4M9 14l-3 7M12 9l3 2M16 11v10",
  shortest: "M13 4.5a1.5 1.5 0 1 0 0-.01M12 8l-3 5h4l2 8M10 13l-2 8M12 8l4 3",
  start: "M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z",
  end: "M6 4v16M6 4h11l-3 4 3 4H6",
  ok: "M5 12l5 5 9-10",
  caution: "M12 7v6M12 17v.01",
  dots: "M7 12h.01M12 12h.01M17 12h.01",
  locate: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3",
  pin: "M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12zM12 6.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  swap: "M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4",
  layers: "M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5",
  back: "M15 5l-7 7 7 7",
  chevron: "M9 6l6 6-6 6",
  arrow: "M5 12h14M13 6l6 6-6 6",
  close: "M6 6l12 12M18 6L6 18",
  sparkle: "M12 3l2.5 5.5L20 11l-5.5 2.5L12 19l-2.5-5.5L4 11l5.5-2.5z",
  map: "M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z",
  photo: "M4 6h16v12H4zM9 10.5a1.5 1.5 0 1 0 0-.01M20 16l-5-5-8 7",
  navigate: "M3 11l18-8-8 18-2-8z",
  volume: "M11 5L6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13",
  mute: "M11 5L6 9H3v6h3l5 4zM16 9l6 6M22 9l-6 6",
  // categorie di barriera
  damaged_surface: "M3 14q3-6 6 0t6 0 6 0",
  high_curb: "M3 17h7v-6h11",
  missing_ramp: "M3 18h18M5 18l8-8M15 8l4 4",
  stairs: "M4 20h5v-5h5v-5h5V5",
  narrow_passage: "M6 3v18M18 3v18M10 12h4M9 9l-3 3 3 3M15 9l3 3-3 3",
  obstacle: "M12 4l9 16H3zM12 10v4M12 17v.01",
  steep_slope: "M3 20L21 8v12z",
  no_sidewalk: "M5 4v16M19 4v16M12 4v3M12 10v4M12 17v3",
  difficult_crossing: "M4 7h16M4 12h16M4 17h16",
  other: "M12 8v5M12 16v.01M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
} as const;

// Categorie di barriera note al backend (i testi sono in lib/i18n.ts, `categories`)
export const CATEGORIES = [
  "damaged_surface",
  "high_curb",
  "missing_ramp",
  "stairs",
  "narrow_passage",
  "obstacle",
  "steep_slope",
  "no_sidewalk",
  "difficult_crossing",
  "other",
] as const;

export function categoryLabel(c: string) {
  const labels: Record<string, string> = tr().categories;
  return labels[c] ?? labels.other;
}

export function categoryIcon(c: string): string {
  return (ICONS as Record<string, string>)[c] ?? ICONS.other;
}

export const SERIOUS = 3; // gravità da cui un ostacolo è "serio"

export function severityColor(sev: number) {
  if (sev >= SERIOUS) return COLORS.bad;
  return COLORS.fair;
}

export function scoreColor(score: number | null | undefined) {
  if (score == null) return COLORS.nodata;
  if (score >= 85) return COLORS.good;
  if (score >= 60) return COLORS.fair;
  return COLORS.bad;
}

export function sourceLabel(s: BarrierProps["source"]): string {
  return (tr().sources as Record<string, string>)[s] ?? s;
}

// testo: tr().profiles[id]
export const PROFILES: { id: Profile; speed: number }[] = [
  { id: "wheelchair", speed: 1.0 }, // m/s
  { id: "reduced_mobility", speed: 0.8 },
  { id: "shortest", speed: 1.2 },
];

export function minutes(length_m: number, profile: Profile) {
  const speed = PROFILES.find((p) => p.id === profile)?.speed ?? 1.1;
  return Math.max(1, Math.round(length_m / speed / 60));
}

export function formatLength(m: number) {
  return m >= 1000 ? `${(m / 1000).toFixed(1).replace(".", tr().decimal)} km` : `${Math.round(m)} m`;
}

export function routeStats(r: RouteResult) {
  const bs = r.properties.barriers?.features ?? [];
  const serious = bs.filter((b) => b.properties.severity >= SERIOUS).length;
  const minor = bs.length - serious;
  const impassable = r.properties.impassable_segments ?? 0;
  const t = tr();
  let verdict: string;
  if (serious === 0 && impassable === 0) verdict = minor === 0 ? t.allFlat : t.someMinor;
  else verdict = t.seriousCount(serious);
  return { serious, minor, impassable, verdict, good: serious === 0 && impassable === 0 };
}

export function mapillaryUrl(imageId: string) {
  return `https://www.mapillary.com/app/?pKey=${encodeURIComponent(imageId)}&focus=photo`;
}
