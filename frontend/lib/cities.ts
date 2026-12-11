// Le città con i dati di varco: dove si apre la mappa, il riquadro (ricerca indirizzi e città
// che si sta guardando) e un percorso di prova. I riquadri dei capoluoghi vengono da
// backend/OrangePI/*/citta.json; i percorsi di prova sono stati provati su Supabase.
import type { Lang } from "./i18n";
import type { LngLat, Place } from "./types";

export interface City {
  slug: string; // come la colonna city su Supabase e il parametro ?citta= dell'indirizzo
  name: string;
  center: LngLat; // centro storico: lì si apre la mappa
  bbox: [number, number, number, number]; // ovest, sud, est, nord
  demo: { label: Record<Lang, string>; start: Place; end: Place }; // label nelle lingue dell'interfaccia
}

export const CITY_ZOOM = 15; // zoom con cui si apre una città
export const DATA_MIN_ZOOM = 14; // sotto, la rete colorata non si carica (troppi tratti)

export const CITIES: City[] = [
  {
    slug: "belluno",
    name: "Belluno",
    center: [12.218171, 46.137518],
    bbox: [12.1164, 46.0343, 12.3087, 46.2356],
    demo: {
      label: { it: "Stazione → Duomo", en: "Station → Cathedral" },
      start: { label: "Piazzale della Stazione", coords: [12.2107865, 46.1412731] },
      end: { label: "Piazza del Duomo", coords: [12.2172249, 46.138049] },
    },
  },
  {
    slug: "padova",
    name: "Padova",
    center: [11.873446, 45.407717],
    bbox: [11.8034, 45.3376, 11.9784, 45.4594],
    demo: {
      label: { it: "Scrovegni → Palazzo della Ragione", en: "Scrovegni Chapel → Palazzo della Ragione" },
      start: { label: "Cappella degli Scrovegni", coords: [11.8795176, 45.4118663] },
      end: { label: "Palazzo della Ragione", coords: [11.8752231, 45.4072498] },
    },
  },
  {
    slug: "rovigo",
    name: "Rovigo",
    center: [11.788808, 45.069817],
    bbox: [11.6742, 45.0109, 11.9211, 45.1316],
    demo: {
      label: { it: "Piazza Vittorio Emanuele → Stazione", en: "Piazza Vittorio Emanuele → Station" },
      start: { label: "Piazza Vittorio Emanuele II", coords: [11.7900795, 45.0706505] },
      end: { label: "Stazione di Rovigo", coords: [11.7812376, 45.0767357] },
    },
  },
  {
    slug: "treviso",
    name: "Treviso",
    center: [12.2455, 45.6665],
    bbox: [12.18, 45.63, 12.31, 45.7],
    demo: {
      label: { it: "Prigioni → San Leonardo", en: "Prigioni → San Leonardo" },
      start: { label: "Gallerie delle Prigioni", coords: [12.2421599, 45.6665887] },
      end: { label: "Chiesa di San Leonardo", coords: [12.2488036, 45.6657587] },
    },
  },
  {
    // Il percorso di prova è a Mestre: nel centro storico i ponti con gradini tagliano quasi
    // tutto, in carrozzina il primo punto raggiungibile è spesso a più di un chilometro.
    slug: "venezia",
    name: "Venezia",
    center: [12.33459, 45.437191],
    bbox: [12.1648, 45.2292, 12.5986, 45.58],
    demo: {
      label: { it: "Piazza Ferretto → Stazione di Mestre", en: "Piazza Ferretto → Mestre station" },
      start: { label: "Piazza Ferretto", coords: [12.2412168, 45.4937987] },
      end: { label: "Stazione di Venezia Mestre", coords: [12.2328397, 45.4825174] },
    },
  },
  {
    slug: "verona",
    name: "Verona",
    center: [10.992412, 45.438496],
    bbox: [10.8749, 45.3474, 11.1259, 45.5438],
    demo: {
      label: { it: "Arena → Casa di Giulietta", en: "Arena → Juliet's House" },
      start: { label: "Arena di Verona", coords: [10.9949316, 45.439021] },
      end: { label: "Casa di Giulietta", coords: [10.9986192, 45.4420051] },
    },
  },
  {
    slug: "vicenza",
    name: "Vicenza",
    center: [11.547883, 45.548831],
    bbox: [11.4836, 45.4814, 11.617, 45.6111],
    demo: {
      label: { it: "Stazione → Piazza dei Signori", en: "Station → Piazza dei Signori" },
      start: { label: "Stazione di Vicenza", coords: [11.5407525, 45.541644] },
      end: { label: "Piazza dei Signori", coords: [11.5465538, 45.5473193] },
    },
  },
];

export const DEFAULT_CITY = CITIES.find((c) => c.slug === "treviso")!;

export function cityBySlug(slug: string | null | undefined): City | undefined {
  return CITIES.find((c) => c.slug === slug?.toLowerCase());
}

/** La città il cui riquadro contiene il punto (i riquadri non si sovrappongono). */
export function cityAt(p: LngLat): City | undefined {
  return CITIES.find(({ bbox: [w, s, e, n] }) => p[0] >= w && p[0] <= e && p[1] >= s && p[1] <= n);
}
