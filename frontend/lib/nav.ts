// Navigazione guidata: il percorso come linea misurata in metri, la posizione proiettata sul percorso,
// le manovre (svolte e cambi di via) e gli ostacoli in ordine di distanza dalla partenza.
import { tr } from "./i18n";
import { SERIOUS, categoryLabel } from "./labels";
import { piperReady, piperSpeak, piperStop, unlockAudio } from "./piper";
import type { BarrierProps, LngLat, RouteResult } from "./types";

export type ManeuverKind =
  | "start"
  | "straight"
  | "slight-left"
  | "slight-right"
  | "left"
  | "right"
  | "uturn"
  | "arrive";

export interface Maneuver {
  along: number; // metri dall'inizio del percorso
  kind: ManeuverKind;
  street: string | null; // la via in cui si entra
  text: string; // es. "Gira a destra in Via Calmaggiore"
}

export interface RouteBarrier {
  along: number;
  b: BarrierProps;
  coords: LngLat;
}

export interface NavRoute {
  coords: LngLat[];
  cum: number[]; // distanza dall'inizio di ogni vertice
  length: number;
  maneuvers: Maneuver[];
  barriers: RouteBarrier[];
  kx: number; // metri per grado di longitudine alla latitudine del percorso
}

// Quello che la mappa deve mostrare durante la guida
export interface NavView {
  me: LngLat;
  bearing: number;
  done: LngLat[]; // tratto già percorso
}

export interface Snap {
  along: number;
  offset: number; // distanza dal percorso in metri
  point: LngLat; // punto del percorso più vicino
}

const KY = 110540; // metri per grado di latitudine
const TURN_WINDOW_M = 12; // lunghezza usata per misurare la direzione prima e dopo una svolta

type Geo = { kx: number };

function metres(g: Geo, a: LngLat, b: LngLat) {
  return Math.hypot((b[0] - a[0]) * g.kx, (b[1] - a[1]) * KY);
}

function bearing(g: Geo, a: LngLat, b: LngLat) {
  const deg = (Math.atan2((b[0] - a[0]) * g.kx, (b[1] - a[1]) * KY) * 180) / Math.PI;
  return (deg + 360) % 360;
}

const cleanName = (n: string | null | undefined) => (n && n.trim() ? n.trim() : null);

export function buildNavRoute(route: RouteResult, destination: string): NavRoute {
  const feats = route.features.filter((f) => f.geometry.coordinates.length >= 2);
  const lat0 = feats[0]?.geometry.coordinates[0][1] ?? 45.66;
  const geo: Geo = { kx: 111320 * Math.cos((lat0 * Math.PI) / 180) };

  const coords: LngLat[] = [];
  const spanIdx: { i0: number; i1: number; name: string | null }[] = [];
  feats.forEach((f, k) => {
    let g = f.geometry.coordinates as LngLat[];
    // il backend le dà già nel verso di marcia; controllo comunque che ogni tratto si attacchi al precedente
    if (coords.length) {
      const last = coords[coords.length - 1];
      if (metres(geo, last, g[0]) > metres(geo, last, g[g.length - 1]) + 1) g = [...g].reverse();
    } else if (feats.length > 1) {
      const next = feats[1].geometry.coordinates as LngLat[];
      const near = (p: LngLat) => Math.min(metres(geo, p, next[0]), metres(geo, p, next[next.length - 1]));
      if (near(g[0]) + 1 < near(g[g.length - 1])) g = [...g].reverse();
    }
    const i0 = Math.max(coords.length - 1, 0);
    for (const c of g) {
      if (coords.length && metres(geo, coords[coords.length - 1], c) < 0.05) continue;
      coords.push(c);
    }
    spanIdx.push({ i0, i1: coords.length - 1, name: cleanName(feats[k].properties.name) });
  });

  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + metres(geo, coords[i - 1], coords[i]));
  const nr: NavRoute = { coords, cum, length: cum[cum.length - 1] ?? 0, maneuvers: [], barriers: [], kx: geo.kx };
  const spans = spanIdx.map((s) => ({ a0: cum[s.i0], a1: cum[s.i1], name: s.name }));
  nr.maneuvers = findManeuvers(nr, spans, destination);
  nr.barriers = route.properties.barriers.features
    .map((f) => ({ along: snap(nr, f.geometry.coordinates).along, b: f.properties, coords: f.geometry.coordinates }))
    .sort((a, b) => a.along - b.along);
  return nr;
}

export function pointAt(nr: NavRoute, along: number): LngLat {
  const { coords, cum } = nr;
  if (!coords.length) return [0, 0];
  if (along <= 0) return coords[0];
  if (along >= nr.length) return coords[coords.length - 1];
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= along) lo = mid;
    else hi = mid;
  }
  const t = (along - cum[lo]) / (cum[hi] - cum[lo] || 1);
  const a = coords[lo];
  const b = coords[hi];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

// Direzione del percorso in quel punto (gradi da nord, in senso orario)
export function bearingAt(nr: NavRoute, along: number) {
  const a = Math.min(Math.max(along, 0), Math.max(nr.length - 1, 0));
  return bearing(nr, pointAt(nr, a), pointAt(nr, Math.min(a + 15, nr.length)));
}

// Il punto del percorso più vicino alla posizione. Con `hint` (il progresso attuale) cerca prima
// poco più avanti, così un percorso che ripassa dalla stessa via non fa saltare indietro.
export function snap(nr: NavRoute, p: LngLat, hint?: number): Snap {
  const nearest = (lo: number, hi: number): Snap => {
    let best: Snap = { along: 0, offset: Infinity, point: nr.coords[0] ?? p };
    for (let i = 0; i < nr.coords.length - 1; i++) {
      if (nr.cum[i + 1] < lo || nr.cum[i] > hi) continue;
      const a = nr.coords[i];
      const b = nr.coords[i + 1];
      const dx = (b[0] - a[0]) * nr.kx;
      const dy = (b[1] - a[1]) * KY;
      const px = (p[0] - a[0]) * nr.kx;
      const py = (p[1] - a[1]) * KY;
      const l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / l2)) : 0;
      const offset = Math.hypot(px - t * dx, py - t * dy);
      if (offset < best.offset) {
        best = {
          along: nr.cum[i] + t * Math.sqrt(l2),
          offset,
          point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
        };
      }
    }
    return best;
  };
  if (hint != null) {
    const local = nearest(hint - 30, hint + 250);
    if (local.offset <= 40) return local;
  }
  return nearest(-Infinity, Infinity);
}

// Coordinate del tratto già percorso
export function sliceTo(nr: NavRoute, along: number): LngLat[] {
  if (along <= 0 || nr.coords.length < 2) return [];
  const out: LngLat[] = [];
  for (let i = 0; i < nr.coords.length && nr.cum[i] < along; i++) out.push(nr.coords[i]);
  out.push(pointAt(nr, along));
  return out.length >= 2 ? out : [];
}

function turnAngle(nr: NavRoute, a: number) {
  const before = bearing(nr, pointAt(nr, a - TURN_WINDOW_M), pointAt(nr, a));
  const after = bearing(nr, pointAt(nr, a), pointAt(nr, a + TURN_WINDOW_M));
  return ((after - before + 540) % 360) - 180; // positivo = verso destra
}

function kindOf(delta: number): ManeuverKind {
  const d = Math.abs(delta);
  if (d < 30) return "straight";
  if (d >= 150) return "uturn";
  const side = delta > 0 ? "right" : "left";
  if (d < 60) return side === "right" ? "slight-right" : "slight-left";
  return side;
}

function turnText(kind: ManeuverKind, street: string | null) {
  const t = tr().nav;
  const into = street ? t.into(street) : "";
  switch (kind) {
    case "left":
      return t.left(into);
    case "right":
      return t.right(into);
    case "slight-left":
      return t.slightLeft(into);
    case "slight-right":
      return t.slightRight(into);
    case "uturn":
      return t.uturn;
    default:
      return street ? t.straightInto(street) : t.straight;
  }
}

function findManeuvers(
  nr: NavRoute,
  spans: { a0: number; a1: number; name: string | null }[],
  destination: string
): Maneuver[] {
  const t = tr().nav;
  const first = spans[0]?.name ?? null;
  const out: Maneuver[] = [
    { along: 0, kind: "start", street: first, text: first ? t.follow(first) : t.followRoute },
  ];
  if (nr.length < 1) return [...out, { along: 0, kind: "arrive", street: null, text: t.arrival(destination) }];
  const same = (x: string | null, y: string | null) => (x ?? "").toLowerCase() === (y ?? "").toLowerCase();
  const spanAt = (a: number) => {
    const k = spans.findIndex((s) => a >= s.a0 && a < s.a1);
    return k >= 0 ? k : spans.length - 1;
  };
  const nameAt = (a: number) => spans[spanAt(a)]?.name ?? null;
  // quanti metri si resta sulla via che inizia in quel punto
  const runLength = (a: number) => {
    const k0 = spanAt(a);
    let k = k0;
    while (k + 1 < spans.length && same(spans[k + 1].name, spans[k0].name)) k++;
    return spans[k].a1 - a;
  };

  // candidati: dove cambia la via e dove la linea piega in modo netto
  const cands: { along: number; forced: boolean }[] = [];
  for (let k = 1; k < spans.length; k++) {
    if (!same(spans[k].name, spans[k - 1].name)) cands.push({ along: spans[k].a0, forced: true });
  }
  for (let i = 1; i < nr.coords.length - 1; i++) {
    if (Math.abs(turnAngle(nr, nr.cum[i])) >= 50) cands.push({ along: nr.cum[i], forced: false });
  }
  cands.sort((x, y) => x.along - y.along);

  let lastDelta = 0;
  const streetAfter: (string | null)[] = [first]; // la via in cui si è dopo ogni manovra tenuta
  for (const c of cands) {
    if (c.along < 8 || c.along > nr.length - 8) continue;
    const delta = turnAngle(nr, c.along);
    const kind = kindOf(delta);
    const street = nameAt(c.along + 1);
    let current = streetAfter[streetAfter.length - 1];
    // dritto senza nome, sulla stessa via o su un pezzetto di via che finisce subito: niente da dire
    if (kind === "straight" && (!c.forced || !street || same(street, current) || runLength(c.along + 1) < 25)) continue;
    const prev = out[out.length - 1];
    if (prev.kind !== "start" && c.along - prev.along < 15) {
      // due svolte a pochi metri: tengo la più marcata
      if (Math.abs(delta) <= Math.abs(lastDelta)) continue;
      out.pop();
      streetAfter.pop();
      current = streetAfter[streetAfter.length - 1];
    }
    // se si resta sulla stessa via non serve ripeterne il nome
    out.push({ along: c.along, kind, street, text: turnText(kind, same(street, current) ? null : street) });
    streetAfter.push(street ?? current);
    lastDelta = delta;
  }
  out.push({ along: nr.length, kind: "arrive", street: null, text: t.arrival(destination) });
  return out;
}

// --- testi

export function shortDistance(m: number) {
  if (m >= 1000) return `${(m / 1000).toFixed(1).replace(".", tr().decimal)} km`;
  return `${m >= 100 ? Math.round(m / 10) * 10 : Math.max(0, Math.round(m))} m`;
}

export function spokenDistance(m: number) {
  const r = m >= 100 ? Math.round(m / 50) * 50 : Math.max(10, Math.round(m / 10) * 10);
  const t = tr();
  return r >= 1000 ? `${(r / 1000).toFixed(1).replace(".", t.decimal)} ${t.nav.kmSpoken}` : `${r} ${t.nav.mSpoken}`;
}

export const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export function barrierSpeech(rb: RouteBarrier, d: number) {
  const serious = rb.b.severity >= SERIOUS;
  return tr().nav.barrierSpeech(spokenDistance(d), lowerFirst(categoryLabel(rb.b.category)), serious);
}

// --- voce (sintesi vocale del browser, nella lingua della pagina)

// Chrome ed Edge caricano l'elenco delle voci in ritardo: al primo annuncio getVoices() è vuoto e,
// senza una voce scelta, il browser legge il testo inglese con la voce predefinita del sistema
// (italiana, con l'accento italiano). L'elenco lo teniamo da parte appena è pronto.
let voices: SpeechSynthesisVoice[] = [];
function loadVoices() {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  const v = window.speechSynthesis.getVoices();
  if (v.length) voices = v;
}
if (typeof window !== "undefined" && "speechSynthesis" in window) {
  loadVoices();
  window.speechSynthesis.addEventListener?.("voiceschanged", loadVoices);
}

// "en-GB", "en_GB" ed "EN-gb" sono la stessa lingua
const normLang = (l: string) => l.replace("_", "-").toLowerCase();

// La voce più adatta: prima la variante esatta (en-GB), poi la stessa lingua (en-US, en-AU…);
// a parità, la voce predefinita del sistema e quelle locali (le online a volte tacciono senza rete).
function pickVoice(lang: string): SpeechSynthesisVoice | undefined {
  if (!voices.length) loadVoices();
  const want = normLang(lang);
  const base = want.slice(0, 2);
  const score = (v: SpeechSynthesisVoice) => {
    const l = normLang(v.lang);
    if (l !== want && l.slice(0, 2) !== base) return -1;
    return (l === want ? 4 : 0) + (v.default ? 2 : 0) + (v.localService ? 1 : 0);
  };
  let best: SpeechSynthesisVoice | undefined;
  let bestScore = -1;
  for (const v of voices) {
    const s = score(v);
    if (s > bestScore) [best, bestScore] = [v, s];
  }
  return best;
}

// Nessuna voce installata per la lingua (es. Windows in italiano senza voci inglesi): il browser legge
// con un'altra voce, quindi con l'accento sbagliato. Falso finché l'elenco delle voci non è pronto.
export function missingVoice(lang: string) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return false;
  if (!voices.length) loadVoices();
  return voices.length > 0 && !pickVoice(lang);
}

// Avvisa quando l'elenco delle voci cambia (arriva in ritardo, o si installa una voce)
export function onVoicesChanged(fn: () => void) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return () => {};
  const h = () => {
    loadVoices();
    fn();
  };
  window.speechSynthesis.addEventListener?.("voiceschanged", h);
  return () => window.speechSynthesis.removeEventListener?.("voiceschanged", h);
}

export function speak(text: string, interrupt = false) {
  if (typeof window === "undefined") return;
  // nessuna voce di sistema per la lingua, ma la voce dell'app è pronta: si usa quella
  const t = tr();
  if (piperReady(t.piperVoice) && missingVoice(t.speechLang)) return piperSpeak(text, interrupt);
  if (!("speechSynthesis" in window)) return;
  const synth = window.speechSynthesis;
  if (interrupt) synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const lang = t.speechLang;
  u.lang = lang;
  const voice = pickVoice(lang);
  if (voice) u.voice = voice;
  synth.speak(u);
}

export function stopSpeaking() {
  piperStop();
  if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
}

// Alcuni browser (Safari su iPhone) fanno parlare la pagina solo dopo un gesto dell'utente:
// questa frase muta, pronunciata dentro il clic su "Avvia", sblocca la voce per il resto della guida.
export function unlockSpeech() {
  unlockAudio(); // anche l'audio della voce dell'app
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  loadVoices();
  const u = new SpeechSynthesisUtterance(" ");
  u.volume = 0;
  window.speechSynthesis.speak(u);
}
