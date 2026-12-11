// Interface languages: a plain dictionary per language, no library.
// Italian is the default. Each `en` entry has the same shape as the Italian one (checked by the
// type), so a missing translation is a compile error. Values are strings or small functions for
// texts with numbers or names in them.
//
// React components read the dictionary through useT() (components/LangProvider.tsx), which also
// re-renders them when the language changes. Plain modules (labels.ts, nav.ts, api.ts, geocode.ts)
// call tr() / getLang(), which read the language the provider last set.

export type Lang = "it" | "en";
export const LANGS: { id: Lang; short: string; name: string }[] = [
  { id: "it", short: "IT", name: "Italiano" },
  { id: "en", short: "EN", name: "English" },
];
export const DEFAULT_LANG: Lang = "it";
export const LANG_PARAM = "lang"; // ?lang=en in the page address, like ?citta=
export const LANG_STORAGE = "varco.lang";

export function asLang(v: string | null | undefined): Lang | undefined {
  const l = v?.toLowerCase();
  return LANGS.some((x) => x.id === l) ? (l as Lang) : undefined;
}

const it = {
  locale: "it-IT", // numbers, times
  speechLang: "it-IT",
  // voce di Piper (lib/piper.ts) per i dispositivi senza una voce di sistema in questa lingua, e i MB del modello
  piperVoice: "it_IT-riccardo-x_low",
  piperMB: 28,
  decimal: ",",
  meta: {
    title: "varco · percorsi accessibili nelle città del Veneto",
    description:
      "Percorsi pedonali accessibili a Belluno, Padova, Rovigo, Treviso, Venezia, Verona e Vicenza, con le barriere rilevate dall'AI sulle foto Mapillary.",
  },
  // header
  city: "Città",
  language: "Lingua",
  sheetExpand: "Riduci per vedere la mappa",
  // search
  whereTo: "Dove vuoi andare?",
  start: "Partenza",
  end: "Arrivo",
  swap: "Inverti partenza e arrivo",
  myPosition: "La mia posizione",
  pointOnMap: "Punto sulla mappa",
  tryDemo: (label: string) => `Prova: ${label}`,
  tapPoint: "Tocca un punto sulla mappa",
  pickOnMap: (kind: "start" | "end"): string => (kind === "start" ? "Scegli la partenza sulla mappa" : "Scegli l'arrivo sulla mappa"),
  placesFoundFor: (kind: "start" | "end"): string => (kind === "start" ? "Luoghi trovati per la partenza" : "Luoghi trovati per l'arrivo"),
  noPlaces: (city: string) => `Nessun luogo trovato a ${city}`,
  placesFound: (n: number) => `${n} ${n === 1 ? "luogo trovato" : "luoghi trovati"}: scegli con le frecce su e giù`,
  searchUnavailable: "Ricerca non disponibile",
  // profiles
  profilesLegend: "Il tuo modo di muoverti",
  profiles: { wheelchair: "Carrozzina", reduced_mobility: "Con fatica", shortest: "A piedi" },
  // results
  routesAria: "Percorsi",
  computing: "Calcolo il percorso…",
  chooseHint: "Scegli partenza e arrivo, anche toccando la mappa.",
  noRoute: "Nessun percorso trovato.",
  shortest: "Più breve",
  recommended: "Consigliato per te",
  startNav: "Avvia",
  startNavSub: (onShortest: boolean) => `Guida passo passo${onShortest ? " sul più breve" : ""}, con la tua posizione`,
  extraM: (m: number) => `solo ${m} m in più`,
  impassableSegments: (n: number) =>
    n === 1 ? "1 tratto non percorribile in carrozzina" : `${n} tratti non percorribili in carrozzina`,
  farStart: (d: string) => `la partenza è a ${d}`,
  farEnd: (d: string) => `l'arrivo è a ${d}`,
  farNotice: (parts: string[], stairsOnly: boolean) =>
    `Il punto raggiungibile più vicino: ${parts.join(", ")} da quello scelto${stairsOnly ? " (zona raggiungibile solo da scale)." : "."}`,
  // verdicts
  allFlat: "Tutto in piano",
  someMinor: "Qualche piccolo ostacolo",
  seriousCount: (n: number) => (n === 1 ? "1 ostacolo serio" : `${n} ostacoli seri`),
  // errors
  backendMissing: "Backend non configurato: mancano NEXT_PUBLIC_SUPABASE_URL e NEXT_PUBLIC_SUPABASE_KEY.",
  backendMissingApi:
    "Backend non configurato: imposta NEXT_PUBLIC_SUPABASE_URL e NEXT_PUBLIC_SUPABASE_KEY in frontend/.env.local",
  serverTimeout: "Il server ci sta mettendo troppo a rispondere: riprova tra qualche secondo.",
  twoCities: (a: string, b: string) =>
    `Partenza e arrivo sono in due città diverse (${a} e ${b}): scegli due punti nella stessa città.`,
  routeError: "Errore nel calcolo del percorso",
  offline: "Sei offline: la mappa e i percorsi tornano appena c'è di nuovo la connessione.",
  noGeolocation: "Il browser non dà accesso alla posizione.",
  positionFailed: "Non riesco a leggere la tua posizione. Controlla i permessi del browser.",
  // reasons returned by accessible_route when no route is found (Italian text from the database)
  reasons: {
    noNetwork: "Nessun tratto della rete vicino al punto di partenza o di arrivo",
    twoCities: "Partenza e arrivo sono in due città diverse",
    notConnected: "Partenza e arrivo coincidono oppure non sono collegati",
  },
  // map
  mapAria: "Mappa",
  legend: "Legenda",
  streetLayer: "Accessibilità strade",
  pickHint: (kind: "start" | "end"): string => `Tocca la mappa per scegliere ${kind === "start" ? "la partenza" : "l'arrivo"}`,
  zoomHint: "Avvicinati per vedere l'accessibilità delle strade",
  legendStreets: "Strade",
  legendObstacles: "Ostacoli",
  serious: "Serio",
  minor: "Lieve",
  netLevels: { good: "In piano", fair: "Qualche ostacolo", bad: "Difficile", impassable: "Non percorribile" },
  // MapLibre's own controls
  mapLocale: {
    "Map.Title": "Mappa: frecce per spostarsi, + e − per lo zoom",
    "Marker.Title": "Segnaposto",
    "NavigationControl.ZoomIn": "Ingrandisci",
    "NavigationControl.ZoomOut": "Rimpicciolisci",
    "NavigationControl.ResetBearing": "Riporta il nord in alto",
    "AttributionControl.ToggleAttribution": "Mostra o nascondi le fonti dei dati",
    "AttributionControl.MapFeedback": "Segnala un errore nella mappa",
    "Popup.Close": "Chiudi",
  },
  // obstacles
  nearbySummary: (n: number) => `Ostacoli seri nella zona della mappa (${n})`,
  nearbyMore: (n: number) => `I ${n} più vicini al centro della mappa: avvicinati per vedere gli altri.`,
  noDescription: "Senza descrizione",
  severity: (n: number) => `gravità ${n}`,
  severityOf5: (n: number) => `gravità ${n} su 5`,
  categories: {
    damaged_surface: "Fondo dissestato",
    high_curb: "Gradino del marciapiede alto",
    missing_ramp: "Manca la rampa",
    stairs: "Scale",
    narrow_passage: "Passaggio stretto",
    obstacle: "Ostacolo",
    steep_slope: "Pendenza ripida",
    no_sidewalk: "Senza marciapiede",
    difficult_crossing: "Attraversamento difficile",
    other: "Altro ostacolo",
  },
  sources: {
    ai: "Visto dall'AI sulle foto",
    osm: "Da OpenStreetMap",
    "ai+osm": "Visto dall'AI e confermato da OpenStreetMap",
  },
  // journey
  journey: "Il tragitto",
  unnamed: "Tratto senza nome",
  noPhotos: "nessuna foto",
  verified: "verificato dalle foto",
  // obstacle detail
  backToRoute: "Torna al percorso",
  howHard: "Quanto è difficile",
  outOf5: (n: number) => `${n} su 5`,
  difficultyAria: (n: number) => `Difficoltà ${n} su 5`,
  sev5: "Non si passa in carrozzina.",
  sevSerious: "Difficile in carrozzina.",
  sevMinor: "Ostacolo lieve.",
  seenIn: (n: number) => `Visto in ${n} foto`,
  mapillaryPhotos: "Foto Mapillary",
  photo: (i: number) => `Foto ${i}`,
  newTab: " (si apre in una nuova scheda)",
  scoreNone: "Punteggio non disponibile",
  scoreAria: (n: number) => `Punteggio di accessibilità ${n} su 100`,
  // guided navigation
  nav: {
    aria: "Navigazione guidata",
    left: (into: string) => `Gira a sinistra${into}`,
    right: (into: string) => `Gira a destra${into}`,
    slightLeft: (into: string) => `Gira leggermente a sinistra${into}`,
    slightRight: (into: string) => `Gira leggermente a destra${into}`,
    into: (street: string) => ` in ${street}`,
    uturn: "Torna indietro",
    straightInto: (street: string) => `Prosegui dritto in ${street}`,
    straight: "Prosegui dritto",
    follow: (street: string) => `Segui ${street}`,
    followRoute: "Segui il percorso",
    arrival: (dest: string) => `Arrivo: ${dest}`,
    km: "km",
    kmSpoken: "chilometri",
    mSpoken: "metri",
    barrierSpeech: (d: string, what: string, serious: boolean) =>
      `Attenzione: tra ${d}, ${what}. Ostacolo ${serious ? "serio" : "lieve"}.`,
    started: (first: string, left: string, min: number) =>
      `Navigazione avviata. ${first}. Mancano ${left}, circa ${min} minuti.`,
    arrived: (dest: string) => `Sei arrivato: ${dest}.`,
    arrivingIn: (d: string) => `Tra ${d} sei arrivato.`,
    inDistance: (d: string, what: string) => `Tra ${d}, ${what}.`,
    offRoute: "Sei fuori percorso. Ricalcolo il percorso da dove sei.",
    rerouted: (first: string) => `Percorso ricalcolato. ${first}.`,
    noGeolocation: "Questo browser non dà accesso alla posizione.",
    permissionDenied:
      "Per guidarti serve la tua posizione: consenti l'accesso alla posizione nelle impostazioni del browser.",
    notFound: "Non riesco a trovare la tua posizione. Controlla che il GPS sia attivo.",
    voiceOn: "Voce attivata.",
    noVoice: "Su questo dispositivo non c'è una voce italiana, quindi gli annunci hanno l'accento di un'altra lingua.",
    downloadVoice: (mb: number) => `Scarica la voce italiana (${mb} MB, una volta sola)`,
    downloadingVoice: (pct: number) => `Scarico la voce italiana… ${pct}%`,
    voiceFailed: "Non riesco a scaricare la voce. Riprova con una connessione migliore.",
    voiceReady: "Voce italiana pronta.",
    simulate: "Simula il percorso",
    cancel: "Annulla",
    finish: "Termina",
    noRouteTitle: "Nessun percorso da qui",
    noRouteBody: "Non trovo un percorso accessibile dal punto in cui sei. Prova a scegliere un'altra partenza.",
    computingFromHere: "Calcolo il percorso da dove sei…",
    preparingSim: "Preparo la simulazione…",
    locating: "Cerco la tua posizione…",
    simBody: "La guida seguirà il percorso come se stessi camminando.",
    accuracy: (m: number) => `Precisione attuale: ${m} m.`,
    allowPosition: "Consenti l'accesso alla posizione se il browser lo chiede.",
    farTitle: (d: string) => `Sei a ${d} dal percorso`,
    notInCity: (city: string) => `Sembra che tu non sia a ${city}: puoi provare la guida con una simulazione.`,
    farBody: "Posso calcolare un nuovo percorso a partire da dove sei, oppure aspetta di avvicinarti alla partenza.",
    rerouteHere: "Ricalcola da qui",
    unavailable: "Posizione non disponibile",
    retry: "Riprova",
    arrivedTitle: "Sei arrivato",
    done: "Fine",
    simulation: "Simulazione",
    voice: "Voce",
    now: "Ora",
    then: (what: string) => `Poi: ${what}`,
    within: (d: string, what: string) => `Tra ${d}: ${what}`,
    seriousObstacle: "Ostacolo serio",
    minorObstacle: "Ostacolo lieve",
    arriveAt: (time: string) => `arrivo alle ${time}`,
  },
};

export type Dict = typeof it;

const en: Dict = {
  locale: "en-GB",
  speechLang: "en-GB",
  piperVoice: "en_GB-jenny_dioco-medium",
  piperMB: 63,
  decimal: ".",
  meta: {
    title: "varco · accessible routes in the cities of Veneto",
    description:
      "Accessible walking routes in Belluno, Padova, Rovigo, Treviso, Venezia, Verona and Vicenza, with barriers detected by AI in Mapillary photos.",
  },
  city: "City",
  language: "Language",
  sheetExpand: "Collapse to see the map",
  whereTo: "Where do you want to go?",
  start: "Start",
  end: "Destination",
  swap: "Swap start and destination",
  myPosition: "My location",
  pointOnMap: "Point on the map",
  tryDemo: (label: string) => `Try: ${label}`,
  tapPoint: "Tap a point on the map",
  pickOnMap: (kind: "start" | "end"): string => (kind === "start" ? "Choose the start on the map" : "Choose the destination on the map"),
  placesFoundFor: (kind: "start" | "end"): string => (kind === "start" ? "Places found for the start" : "Places found for the destination"),
  noPlaces: (city: string) => `No places found in ${city}`,
  placesFound: (n: number) => `${n} ${n === 1 ? "place found" : "places found"}: choose with the up and down arrows`,
  searchUnavailable: "Search unavailable",
  profilesLegend: "How you get around",
  profiles: { wheelchair: "Wheelchair", reduced_mobility: "Limited mobility", shortest: "On foot" },
  routesAria: "Routes",
  computing: "Finding the route…",
  chooseHint: "Choose a start and a destination, or tap the map.",
  noRoute: "No route found.",
  shortest: "Shortest",
  recommended: "Recommended for you",
  startNav: "Start",
  startNavSub: (onShortest: boolean) => `Step-by-step guidance${onShortest ? " on the shortest route" : ""}, using your location`,
  extraM: (m: number) => `only ${m} m longer`,
  impassableSegments: (n: number) =>
    n === 1 ? "1 segment impassable by wheelchair" : `${n} segments impassable by wheelchair`,
  farStart: (d: string) => `the start is ${d}`,
  farEnd: (d: string) => `the destination is ${d}`,
  farNotice: (parts: string[], stairsOnly: boolean) =>
    `Closest reachable point: ${parts.join(", ")} from the one you chose${stairsOnly ? " (area reachable only by stairs)." : "."}`,
  allFlat: "Step-free all the way",
  someMinor: "A few minor obstacles",
  seriousCount: (n: number) => (n === 1 ? "1 serious obstacle" : `${n} serious obstacles`),
  backendMissing: "Backend not configured: NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_KEY are missing.",
  backendMissingApi:
    "Backend not configured: set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_KEY in frontend/.env.local",
  serverTimeout: "The server is taking too long to respond: try again in a few seconds.",
  twoCities: (a: string, b: string) =>
    `The start and the destination are in two different cities (${a} and ${b}): choose two points in the same city.`,
  routeError: "Error while computing the route",
  offline: "You are offline: the map and the routes come back as soon as you are connected again.",
  noGeolocation: "This browser does not give access to your location.",
  positionFailed: "I can't read your location. Check the browser's permissions.",
  reasons: {
    noNetwork: "No part of the network is near the start or the destination",
    twoCities: "The start and the destination are in two different cities",
    notConnected: "The start and the destination are the same point or are not connected",
  },
  mapAria: "Map",
  legend: "Legend",
  streetLayer: "Street accessibility",
  pickHint: (kind: "start" | "end"): string => `Tap the map to choose ${kind === "start" ? "the start" : "the destination"}`,
  zoomHint: "Zoom in to see how accessible the streets are",
  legendStreets: "Streets",
  legendObstacles: "Obstacles",
  serious: "Serious",
  minor: "Minor",
  netLevels: { good: "Step-free", fair: "Some obstacles", bad: "Difficult", impassable: "Impassable" },
  mapLocale: {
    "Map.Title": "Map: arrow keys to move, + and − to zoom",
    "Marker.Title": "Map marker",
    "NavigationControl.ZoomIn": "Zoom in",
    "NavigationControl.ZoomOut": "Zoom out",
    "NavigationControl.ResetBearing": "Point north up",
    "AttributionControl.ToggleAttribution": "Show or hide data sources",
    "AttributionControl.MapFeedback": "Report a map error",
    "Popup.Close": "Close",
  },
  nearbySummary: (n: number) => `Serious obstacles in the map area (${n})`,
  nearbyMore: (n: number) => `The ${n} closest to the centre of the map: zoom in to see the others.`,
  noDescription: "No description",
  severity: (n: number) => `severity ${n}`,
  severityOf5: (n: number) => `severity ${n} out of 5`,
  categories: {
    damaged_surface: "Damaged surface",
    high_curb: "High curb",
    missing_ramp: "Missing ramp",
    stairs: "Stairs",
    narrow_passage: "Narrow passage",
    obstacle: "Obstacle",
    steep_slope: "Steep slope",
    no_sidewalk: "No sidewalk",
    difficult_crossing: "Difficult crossing",
    other: "Other obstacle",
  },
  sources: {
    ai: "Seen by AI in the photos",
    osm: "From OpenStreetMap",
    "ai+osm": "Seen by AI and confirmed by OpenStreetMap",
  },
  journey: "The journey",
  unnamed: "Unnamed segment",
  noPhotos: "no photos",
  verified: "verified by photos",
  backToRoute: "Back to the route",
  howHard: "How difficult it is",
  outOf5: (n: number) => `${n} out of 5`,
  difficultyAria: (n: number) => `Difficulty ${n} out of 5`,
  sev5: "Impassable by wheelchair.",
  sevSerious: "Difficult by wheelchair.",
  sevMinor: "Minor obstacle.",
  seenIn: (n: number) => `Seen in ${n} ${n === 1 ? "photo" : "photos"}`,
  mapillaryPhotos: "Mapillary photos",
  photo: (i: number) => `Photo ${i}`,
  newTab: " (opens in a new tab)",
  scoreNone: "Score not available",
  scoreAria: (n: number) => `Accessibility score ${n} out of 100`,
  nav: {
    aria: "Guided navigation",
    left: (into: string) => `Turn left${into}`,
    right: (into: string) => `Turn right${into}`,
    slightLeft: (into: string) => `Bear left${into}`,
    slightRight: (into: string) => `Bear right${into}`,
    into: (street: string) => ` onto ${street}`,
    uturn: "Turn around",
    straightInto: (street: string) => `Continue straight onto ${street}`,
    straight: "Continue straight",
    follow: (street: string) => `Follow ${street}`,
    followRoute: "Follow the route",
    arrival: (dest: string) => `Arrival: ${dest}`,
    km: "km",
    kmSpoken: "kilometres",
    mSpoken: "metres",
    barrierSpeech: (d: string, what: string, serious: boolean) =>
      `Caution: in ${d}, ${what}. ${serious ? "Serious" : "Minor"} obstacle.`,
    started: (first: string, left: string, min: number) =>
      `Navigation started. ${first}. ${left} to go, about ${min} minutes.`,
    arrived: (dest: string) => `You have arrived: ${dest}.`,
    arrivingIn: (d: string) => `In ${d} you will arrive.`,
    inDistance: (d: string, what: string) => `In ${d}, ${what}.`,
    offRoute: "You are off the route. Recalculating from where you are.",
    rerouted: (first: string) => `Route recalculated. ${first}.`,
    noGeolocation: "This browser does not give access to your location.",
    permissionDenied: "Guidance needs your location: allow location access in the browser settings.",
    notFound: "I can't find your location. Check that GPS is on.",
    voiceOn: "Voice on.",
    noVoice: "This device has no English voice, so announcements are read with another language's accent.",
    downloadVoice: (mb: number) => `Download the English voice (${mb} MB, once only)`,
    downloadingVoice: (pct: number) => `Downloading the English voice… ${pct}%`,
    voiceFailed: "Couldn't download the voice. Try again on a better connection.",
    voiceReady: "English voice ready.",
    simulate: "Simulate the route",
    cancel: "Cancel",
    finish: "End",
    noRouteTitle: "No route from here",
    noRouteBody: "I can't find an accessible route from where you are. Try choosing another start.",
    computingFromHere: "Finding the route from where you are…",
    preparingSim: "Preparing the simulation…",
    locating: "Looking for your location…",
    simBody: "Guidance will follow the route as if you were walking.",
    accuracy: (m: number) => `Current accuracy: ${m} m.`,
    allowPosition: "Allow location access if the browser asks.",
    farTitle: (d: string) => `You are ${d} from the route`,
    notInCity: (city: string) => `It looks like you are not in ${city}: you can try the guidance with a simulation.`,
    farBody: "I can compute a new route starting from where you are, or you can wait until you are closer to the start.",
    rerouteHere: "Recalculate from here",
    unavailable: "Location not available",
    retry: "Try again",
    arrivedTitle: "You have arrived",
    done: "Done",
    simulation: "Simulation",
    voice: "Voice",
    now: "Now",
    then: (what: string) => `Then: ${what}`,
    within: (d: string, what: string) => `In ${d}: ${what}`,
    seriousObstacle: "Serious obstacle",
    minorObstacle: "Minor obstacle",
    arriveAt: (time: string) => `arriving at ${time}`,
  },
};

export const DICT: Record<Lang, Dict> = { it, en };

// The language the provider last set: read by plain modules outside React.
let current: Lang = DEFAULT_LANG;
export const getLang = () => current;
export const setCurrentLang = (l: Lang) => {
  current = l;
};
export const tr = (): Dict => DICT[current];

// Translates the Italian `reason` that accessible_route returns when there is no route.
export function routeReason(reason: string | null | undefined): string | null {
  if (!reason) return null;
  const t = tr();
  const key = (Object.keys(it.reasons) as (keyof Dict["reasons"])[]).find((k) => it.reasons[k] === reason);
  return key ? t.reasons[key] : reason;
}

// Barrier descriptions are Italian data (written by the AI, or generated from OSM tags by
// backend/pipeline/osm_matching.py). In English the OSM parts, which follow fixed patterns, are
// translated; the AI's own text stays as it is (shown with lang="it").
const SURFACE_EN: Record<string, string> = {
  ghiaia: "gravel",
  ghiaino: "fine gravel",
  ciottoli: "cobblestones",
  sterrato: "dirt",
  erba: "grass",
  sabbia: "sand",
  fango: "mud",
  "non pavimentato": "unpaved",
  trucioli: "woodchips",
  "terra battuta": "compacted earth",
  "cubetti di porfido o pietra": "stone setts",
  "ciottoli grezzi": "rough cobblestones",
};

function osmPartEn(part: string): string | null {
  const m = /^(.*) \(OpenStreetMap\)$/.exec(part);
  if (!m) return null;
  const s = m[1];
  let x: RegExpExecArray | null;
  if ((x = /^Scale(?: \((\d+) gradini\))? senza rampa segnalata$/.exec(s)))
    return `Stairs${x[1] ? ` (${x[1]} steps)` : ""} with no ramp mapped (OpenStreetMap)`;
  if ((x = /^Fondo: (.*)$/.exec(s))) return `Surface: ${SURFACE_EN[x[1]] ?? x[1]} (OpenStreetMap)`;
  if (s === "Strada senza marciapiede") return "Road without a sidewalk (OpenStreetMap)";
  if (s === "Cordolo rialzato") return "Raised curb (OpenStreetMap)";
  return `${s} (OpenStreetMap)`;
}

/** Description of a barrier in the current language: `text` to show and the language it is in. */
export function barrierDescription(description: string | null | undefined): { text: string; lang: Lang } | null {
  if (!description) return null;
  if (getLang() === "it") return { text: description, lang: "it" };
  const parts = description.split(" · ");
  const out = parts.map((p) => osmPartEn(p));
  if (out.every((p) => p != null)) return { text: out.join(" · "), lang: "en" };
  // AI text (Italian), possibly followed by an OSM part: translate only the OSM part
  return { text: parts.map((p, i) => out[i] ?? p).join(" · "), lang: "it" };
}
