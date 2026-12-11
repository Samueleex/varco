"use client";
// Mappa MapLibre: rete colorata per accessibilità (map_data), percorsi, ostacoli, partenza/arrivo.
import { useEffect, useRef, useState } from "react";
import maplibregl, { GeoJSONSource, Map as MlMap, Marker } from "maplibre-gl";
import type { ExpressionSpecification, FilterSpecification } from "maplibre-gl";
import { getMapData } from "@/lib/api";
import { CITY_ZOOM, DATA_MIN_ZOOM } from "@/lib/cities";
import { DICT } from "@/lib/i18n";
import type { Lang } from "@/lib/i18n";
import { CATEGORIES, COLORS, NET_LEVELS, SERIOUS, categoryIcon } from "@/lib/labels";
import type { NetLevel } from "@/lib/labels";
import type { NavView } from "@/lib/nav";
import type { BarrierProps, LngLat, MapData, RouteResult } from "@/lib/types";

const STYLE = "https://tiles.openfreemap.org/styles/positron";
const EMPTY = { type: "FeatureCollection" as const, features: [] };

// Testi dei controlli di MapLibre nella lingua della pagina (lib/i18n.ts, `mapLocale`). MapLibre li
// legge solo alla creazione: al cambio di lingua li riscrive applyLocale.
function applyLocale(m: MlMap, lang: Lang) {
  const L = DICT[lang].mapLocale;
  const el = m.getContainer();
  const set = (sel: string, text: string) => {
    for (const b of el.querySelectorAll(sel)) {
      b.setAttribute("title", text);
      b.setAttribute("aria-label", text);
    }
  };
  m.getCanvas().setAttribute("aria-label", L["Map.Title"]);
  set(".maplibregl-ctrl-zoom-in", L["NavigationControl.ZoomIn"]);
  set(".maplibregl-ctrl-zoom-out", L["NavigationControl.ZoomOut"]);
  set(".maplibregl-ctrl-compass", L["NavigationControl.ResetBearing"]);
  set(".maplibregl-ctrl-attrib-button", L["AttributionControl.ToggleAttribution"]);
  for (const mk of el.querySelectorAll(".mk-start")) mk.setAttribute("aria-label", DICT[lang].start);
  for (const mk of el.querySelectorAll(".mk-end")) mk.setAttribute("aria-label", DICT[lang].end);
}

// Rete: un livello per tipo, ognuno col suo colore, spessore e tratteggio (vedi NET_LEVELS).
const passable: ExpressionSpecification = ["!=", ["get", "impassable"], true];
const score: ExpressionSpecification = ["coalesce", ["get", "score"], -1];
const NET_FILTER: Record<NetLevel["key"], FilterSpecification> = {
  good: ["all", passable, [">=", score, 85]],
  fair: ["all", passable, [">=", score, 60], ["<", score, 85]],
  bad: ["all", passable, [">=", score, 0], ["<", score, 60]],
  impassable: ["==", ["get", "impassable"], true],
};
const NET_IDS = NET_LEVELS.map((l) => `net-${l.key}`);
// La rete si carica da DATA_MIN_ZOOM in su: avvicinandosi (anche arrivando in un'altra città) compare
// sfumando nell'ultimo livello di zoom prima, allontanandosi sparisce allo stesso modo.
const NET_FADE_ZOOM = DATA_MIN_ZOOM - 1;
const NET_OPACITY: ExpressionSpecification = ["interpolate", ["linear"], ["zoom"], NET_FADE_ZOOM, 0, DATA_MIN_ZOOM, 1];

// Ostacoli: icona della categoria; quadrato rosso se serio, cerchio ocra se lieve (non solo il colore cambia).
const ICON_PX = 32;
const serious: ExpressionSpecification = [">=", ["coalesce", ["get", "severity"], 0], SERIOUS];
const knownCategory: ExpressionSpecification = [
  "match", ["get", "category"], [...CATEGORIES], ["get", "category"], "other",
];
const barrierIcon: ExpressionSpecification = ["concat", "b-", knownCategory, ["case", serious, "-s", "-m"]];

function barrierSvg(category: string, isSerious: boolean) {
  const color = isSerious ? COLORS.bad : COLORS.fair;
  const shape = isSerious
    ? `<rect x="2" y="2" width="28" height="28" rx="8" fill="${color}" stroke="#fff" stroke-width="2.5"/>`
    : `<circle cx="16" cy="16" r="13.5" fill="${color}" stroke="#fff" stroke-width="2.5"/>`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${ICON_PX * 2}" height="${ICON_PX * 2}" viewBox="0 0 32 32">` +
    shape +
    `<path d="${categoryIcon(category)}" transform="translate(7 7) scale(0.75)" fill="none" stroke="#fff"` +
    ` stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  );
}

// ostacoli seri fuori dal percorso: lo stesso quadrato, piccolo e senza icona, per non affollare la mappa
const DOT_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 14 14">` +
  `<rect x="1" y="1" width="12" height="12" rx="3.5" fill="${COLORS.bad}" stroke="#fff" stroke-width="1.6"/></svg>`;

async function addImage(m: MlMap, id: string, svg: string, px: number) {
  if (m.hasImage(id)) return;
  const img = new Image(px, px);
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  await img.decode();
  if (!m.hasImage(id)) m.addImage(id, img, { pixelRatio: 2 });
}

// durante la guida: la tua posizione, una freccia nel verso di marcia
const NAV_ARROW_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 48 48">` +
  `<circle cx="24" cy="24" r="21" fill="#fff" stroke="${COLORS.ink}" stroke-opacity="0.3"/>` +
  `<path d="M24 8 36 37 24 30.5 12 37Z" fill="${COLORS.brand}" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>`;

async function addIcons(m: MlMap) {
  const jobs = CATEGORIES.flatMap((category) =>
    [true, false].map((isSerious) =>
      addImage(m, `b-${category}-${isSerious ? "s" : "m"}`, barrierSvg(category, isSerious), ICON_PX * 2)
    )
  );
  await Promise.all([...jobs, addImage(m, "b-dot", DOT_SVG, 28), addImage(m, "nav-arrow", NAV_ARROW_SVG, 96)]);
}

// Inquadra i percorsi. La legenda, se aperta, copre un angolo della mappa: il percorso le passa di
// fianco oppure sopra/sotto, dal lato che fa perdere meno zoom (es. così l'arrivo non le finisce sotto).
function fitRoutes(m: MlMap, routes: (RouteResult | null)[]) {
  const all = routes.flatMap((r) => r?.features ?? []);
  if (!all.length) return;
  const bounds = new maplibregl.LngLatBounds();
  for (const f of all) for (const c of f.geometry.coordinates) bounds.extend(c as [number, number]);
  const p = window.matchMedia("(max-width: 820px)").matches ? 40 : 90;
  const base = { top: p, right: p, bottom: p, left: p };
  let padding = base;
  const box = m.getContainer().getBoundingClientRect();
  const leg = m.getContainer().parentElement?.querySelector(".legend")?.getBoundingClientRect();
  if (leg?.width) {
    const onLeft = leg.left + leg.width / 2 < box.left + box.width / 2;
    const below = leg.top + leg.height / 2 > box.top + box.height / 2;
    const side = onLeft ? { ...base, left: Math.max(p, leg.right - box.left + 16) } : { ...base, right: Math.max(p, box.right - leg.left + 16) };
    const vert = below ? { ...base, bottom: Math.max(p, box.bottom - leg.top + 16) } : { ...base, top: Math.max(p, leg.bottom - box.top + 16) };
    // zoom con cui il percorso ci sta; nessuno se la mappa è troppo piccola per quel margine
    const zoom = (pad: typeof base) => m.cameraForBounds(bounds, { padding: pad, maxZoom: 18 })?.zoom ?? -Infinity;
    const zs = zoom(side);
    const zv = zoom(vert);
    if (zs > -Infinity || zv > -Infinity) padding = zs >= zv ? side : vert;
  }
  m.fitBounds(bounds, { padding, maxZoom: 18, duration: 700 });
}

// la mappa ha già sorgenti e livelli (dopo un ricaricamento a caldo può non averli ancora)
const live = (m: MlMap | null): m is MlMap => !!m && !!m.getLayer("route");

// riquadro [ovest, sud, est, nord]
type Box = [number, number, number, number];

function viewBox(m: MlMap): Box {
  const b = m.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
}

// Il riquadro che la mappa mostrerà con quel centro e quello zoom (dritta, senza inclinazione):
// a zoom z il mondo è largo 512·2^z pixel.
function boxAt(m: MlMap, center: LngLat, zoom: number): Box {
  const c = maplibregl.MercatorCoordinate.fromLngLat(center);
  const el = m.getContainer();
  const dx = el.clientWidth / 2 / (512 * 2 ** zoom);
  const dy = el.clientHeight / 2 / (512 * 2 ** zoom);
  const sw = new maplibregl.MercatorCoordinate(c.x - dx, c.y + dy).toLngLat();
  const ne = new maplibregl.MercatorCoordinate(c.x + dx, c.y - dy).toLngLat();
  return [sw.lng, sw.lat, ne.lng, ne.lat];
}

// a dentro b (b può mancare), con un centimetro di tolleranza per gli arrotondamenti
const within = (a: Box, b: Box | null | undefined, eps = 1e-7) =>
  !!b && a[0] >= b[0] - eps && a[1] >= b[1] - eps && a[2] <= b[2] + eps && a[3] <= b[3] + eps;
const apart = (a: Box, b: Box) => a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3];

// MapLibre serializza gli oggetti annidati in stringhe
function barrierProps(raw: Record<string, unknown>): BarrierProps {
  const bp = { ...raw } as unknown as BarrierProps;
  if (typeof raw.image_ids === "string") {
    try { bp.image_ids = JSON.parse(raw.image_ids); } catch { bp.image_ids = []; }
  }
  return bp;
}

export interface NearbyBarrier {
  b: BarrierProps;
  coords: LngLat;
}

// Dove portare la mappa (scelta di una città, la mia posizione): ogni nuovo oggetto la sposta.
export interface FlyTarget {
  center: LngLat;
  zoom: number;
  instant?: boolean; // salta lì senza animazione (es. città letta dall'indirizzo all'apertura)
}

export interface MapViewProps {
  initialCenter: LngLat; // letto solo alla creazione della mappa
  fly?: FlyTarget | null;
  // a fine spostamento e appena pronta; byUser: l'ha spostata chi usa la mappa (non il codice)
  onMoveEnd?: (center: LngLat, zoom: number, byUser: boolean) => void;
  start: LngLat | null;
  end: LngLat | null;
  selected: RouteResult | null;
  other: RouteResult | null;
  layerOn: boolean;
  enabled: boolean; // backend configurato
  focus: LngLat | null;
  onMapClick: (c: LngLat) => void;
  onBarrierClick: (b: BarrierProps, coords: LngLat) => void;
  onNearby?: (list: NearbyBarrier[]) => void; // ostacoli seri nel riquadro, dal più vicino al centro
  onDataError?: (msg: string) => void;
  navOn?: boolean; // navigazione guidata in corso
  nav?: NavView | null; // posizione e direzione durante la guida
  lang: Lang; // lingua dei controlli e dei marker
}

function markerEl(kind: "start" | "end", lang: Lang) {
  const el = document.createElement("div");
  el.className = kind === "start" ? "mk mk-start" : "mk mk-end";
  el.setAttribute("aria-label", DICT[lang][kind]);
  return el;
}

export default function MapView(p: MapViewProps) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const markers = useRef<{ start?: Marker; end?: Marker }>({});
  const props = useRef(p);
  props.current = p;
  const [ready, setReady] = useState(false);
  const lastDrag = useRef(0); // quando l'utente ha spostato la mappa a mano
  const follows = useRef(0); // aggiornamenti della guida seguiti dalla mappa (0 = guida non attiva)
  const flown = useRef<FlyTarget | null>(null); // l'ultima meta di `fly` già raggiunta
  const ahead = useRef<((center: LngLat, zoom: number) => void) | null>(null); // carica i dati di una meta

  // --- creazione mappa
  useEffect(() => {
    if (!box.current) return;
    const m = new maplibregl.Map({
      container: box.current,
      style: STYLE,
      center: props.current.initialCenter,
      zoom: CITY_ZOOM,
      attributionControl: { compact: true },
      locale: DICT[props.current.lang].mapLocale,
    });
    map.current = m;
    // la mappa nasce sulla città scelta (initialCenter): una meta data prima conta come raggiunta
    flown.current = props.current.fly ?? null;
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");

    // Le fonti dei dati restano dietro la "i" e si aprono solo se la si preme. MapLibre le apre da solo
    // appena arrivano: le richiudiamo quella volta, poi apre e chiude solo chi preme la "i".
    const closeAttribution = () => {
      const el = m.getContainer().querySelector(".maplibregl-ctrl-attrib");
      if (!el?.classList.contains("maplibregl-compact")) return;
      el.classList.remove("maplibregl-compact-show");
      el.removeAttribute("open");
      m.off("styledata", closeAttribution);
      m.off("sourcedata", closeAttribution);
    };
    m.on("styledata", closeAttribution);
    m.on("sourcedata", closeAttribution);

    m.on("load", async () => {
      // tinta calda e neutra del design
      for (const l of m.getStyle().layers ?? []) {
        try {
          if (l.type === "background") m.setPaintProperty(l.id, "background-color", COLORS.map);
          if (l.id.includes("water") && l.type === "fill") m.setPaintProperty(l.id, "fill-color", "#BCD4EA");
        } catch {}
      }
      // le fonti dei dati della mappa di base sono scritte in inglese
      m.getContainer().querySelector(".maplibregl-ctrl-attrib-inner")?.setAttribute("lang", "en");

      try {
        await addIcons(m);
      } catch {}
      if (map.current !== m) return; // componente smontato nel frattempo

      m.addSource("net", { type: "geojson", data: EMPTY });
      m.addSource("net-barriers", { type: "geojson", data: EMPTY });
      m.addSource("route-other", { type: "geojson", data: EMPTY });
      m.addSource("route", { type: "geojson", data: EMPTY });
      m.addSource("route-barriers", { type: "geojson", data: EMPTY });
      m.addSource("nav-done", { type: "geojson", data: EMPTY });
      m.addSource("nav-me", { type: "geojson", data: EMPTY });

      // linee sotto i nomi delle vie della mappa di base, così restano leggibili
      const labels = m.getStyle().layers?.find((l) => l.type === "symbol")?.id;

      for (const l of NET_LEVELS) {
        m.addLayer(
          {
            id: `net-${l.key}`,
            type: "line",
            source: "net",
            filter: NET_FILTER[l.key],
            layout: { "line-cap": l.dash ? "butt" : "round", "line-join": "round" },
            paint: {
              "line-color": l.color,
              "line-opacity": NET_OPACITY,
              "line-width": ["interpolate", ["linear"], ["zoom"], 14, l.width[0], 18, l.width[1]],
              ...(l.dash ? { "line-dasharray": l.dash } : {}),
            },
          },
          labels
        );
      }
      m.addLayer(
        {
          id: "route-other-casing",
          type: "line",
          source: "route-other",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#FFFFFF", "line-width": 9 },
        },
        labels
      );
      m.addLayer(
        {
          id: "route-other",
          type: "line",
          source: "route-other",
          layout: { "line-cap": "butt", "line-join": "round" },
          paint: { "line-color": COLORS.alt, "line-width": 5, "line-dasharray": [1.4, 1] },
        },
        labels
      );
      m.addLayer(
        {
          id: "route-casing",
          type: "line",
          source: "route",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#FFFFFF", "line-width": 14 },
        },
        labels
      );
      m.addLayer(
        {
          id: "route",
          type: "line",
          source: "route",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": COLORS.brand, "line-width": 8 },
        },
        labels
      );
      // durante la guida il tratto già fatto diventa grigio
      m.addLayer(
        {
          id: "nav-done",
          type: "line",
          source: "nav-done",
          layout: { "line-cap": "round", "line-join": "round", visibility: "none" },
          paint: { "line-color": COLORS.nodata, "line-width": 8 },
        },
        labels
      );
      m.addLayer({
        id: "net-barriers",
        type: "symbol",
        source: "net-barriers",
        minzoom: 15,
        filter: serious,
        layout: {
          "icon-image": "b-dot",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });
      m.addLayer({
        id: "route-barriers",
        type: "symbol",
        source: "route-barriers",
        layout: {
          "icon-image": barrierIcon,
          "icon-size": ["case", serious, 1, 0.8],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "symbol-sort-key": ["coalesce", ["get", "severity"], 0],
        },
      });
      m.addLayer({
        id: "nav-me",
        type: "symbol",
        source: "nav-me",
        layout: {
          visibility: "none",
          "icon-image": "nav-arrow",
          "icon-rotate": ["coalesce", ["get", "bearing"], 0],
          "icon-rotation-alignment": "map",
          "icon-pitch-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });

      // chi sposta la mappa a mano durante la guida vuole guardarsi intorno: per un po' non la riportiamo indietro
      m.on("dragstart", () => {
        lastDrag.current = Date.now();
      });

      for (const id of ["route-barriers", "net-barriers"]) {
        m.on("click", id, (e) => {
          const f = e.features?.[0];
          if (!f || props.current.navOn) return;
          e.preventDefault();
          const g = f.geometry as GeoJSON.Point;
          props.current.onBarrierClick(barrierProps(f.properties as Record<string, unknown>), g.coordinates as LngLat);
        });
        m.on("mouseenter", id, () => (m.getCanvas().style.cursor = "pointer"));
        m.on("mouseleave", id, () => (m.getCanvas().style.cursor = ""));
      }
      m.on("click", (e) => {
        if (e.defaultPrevented || props.current.navOn) return;
        props.current.onMapClick([e.lngLat.lng, e.lngLat.lat]);
      });

      // che città si sta guardando e se si è abbastanza vicini per i dati. Gli spostamenti fatti da chi
      // usa la mappa (trascinare, tasti, pulsanti dello zoom) hanno l'evento originale; lo zoom con la
      // rotella non sempre (un solo scatto arriva senza), per quello guardiamo noi la rotella.
      let wheelAt = 0;
      m.getCanvasContainer().addEventListener("wheel", () => (wheelAt = Date.now()), { passive: true });
      const moved = (byUser: boolean) => {
        const c = m.getCenter();
        props.current.onMoveEnd?.([c.lng, c.lat], m.getZoom(), byUser);
      };
      m.on("moveend", (e) => moved(!!e.originalEvent || Date.now() - wheelAt < 1000));
      moved(false);

      setReady(true);
    });

    return () => {
      map.current = null;
      setReady(false);
      m.remove();
    };
  }, []);

  // --- dati della rete nel riquadro visibile. Si caricano a fine spostamento; per un volo (es. verso
  // un'altra città) appena parte, così arrivano mentre la mappa si sposta e non dopo.
  useEffect(() => {
    const m = map.current;
    if (!ready || !live(m) || !p.enabled) return;
    type Loaded = { d: MapData; box: Box };
    let shown: Loaded | null = null; // sulla mappa
    let held: Loaded | null = null; // arrivati mentre la mappa si sposta: aspettano che il cambio non si veda
    let asked: Box | null = null; // riquadro della richiesta in corso
    let ctrl: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const setNet = (d: MapData | null) => {
      (m.getSource("net") as GeoJSONSource).setData((d?.segments ?? EMPTY) as GeoJSON.FeatureCollection);
      (m.getSource("net-barriers") as GeoJSONSource).setData((d?.barriers ?? EMPTY) as GeoJSON.FeatureCollection);
    };

    // stessi ostacoli dei simboli sulla mappa, in elenco per chi usa tastiera o lettore di schermo:
    // quelli seri nel riquadro visibile, dal più vicino al centro
    const nearby = () => {
      if (!shown) return;
      const [w, s, e, n] = viewBox(m);
      const c = m.getCenter();
      const k = Math.cos((c.lat * Math.PI) / 180);
      const dist = (q: LngLat) => ((q[0] - c.lng) * k) ** 2 + (q[1] - c.lat) ** 2;
      const near = shown.d.barriers.features
        .filter(({ properties: b, geometry: { coordinates: [x, y] } }) =>
          b.severity >= SERIOUS && x >= w && x <= e && y >= s && y <= n)
        .map((f) => ({ b: barrierProps(f.properties as unknown as Record<string, unknown>), coords: f.geometry.coordinates }))
        .sort((x, y) => dist(x.coords) - dist(y.coords));
      props.current.onNearby?.(near);
    };

    // La rete sulla mappa adesso non si vede: sfumata (zoom basso) o fuori vista. Mentre la mappa si
    // sposta la cambiamo solo allora, così non sparisce sotto gli occhi.
    const unseen = () => !shown || m.getZoom() <= NET_FADE_ZOOM || apart(shown.box, viewBox(m));
    const show = () => {
      if (!held) return;
      m.off("move", onMove);
      shown = held;
      held = null;
      setNet(shown.d);
    };
    const onMove = () => {
      if (unseen()) show();
    };

    const fetchBox = (box: Box) => {
      ctrl?.abort();
      const c = (ctrl = new AbortController());
      asked = box;
      getMapData(box, c.signal)
        .then((d) => {
          asked = null;
          held = { d, box };
          m.off("move", onMove);
          if (!m.isMoving()) {
            show();
            nearby();
          } else if (unseen()) show();
          else m.on("move", onMove);
        })
        .catch((err: Error) => {
          if (c.signal.aborted) return;
          asked = null;
          props.current.onDataError?.(err.message);
        });
    };

    // a mappa ferma, poco dopo la fine di uno spostamento
    const load = () => {
      // Ripartita nel frattempo (es. un altro volo, che chiude il precedente con un moveend): ci pensa
      // il prossimo moveend. Qui cancellerebbe la rete e la richiesta per la nuova meta.
      if (m.isMoving()) return;
      if (m.getZoom() < DATA_MIN_ZOOM) {
        ctrl?.abort();
        m.off("move", onMove);
        shown = held = null;
        asked = null;
        setNet(null);
        props.current.onNearby?.([]);
        return;
      }
      show(); // arrivati durante lo spostamento
      const v = viewBox(m);
      if (within(v, shown?.box)) nearby(); // già sulla mappa (es. arrivati durante il volo, o zoom avanti)
      else if (!within(v, asked)) fetchBox(v); // se non sono già in arrivo
    };
    const onMoveEnd = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(load, 350);
    };
    ahead.current = (center, zoom) => {
      const box = boxAt(m, center, zoom);
      if (zoom >= DATA_MIN_ZOOM && !within(box, shown?.box) && !within(box, held?.box) && !within(box, asked)) {
        fetchBox(box);
      }
    };
    load();
    m.on("moveend", onMoveEnd);
    return () => {
      ahead.current = null;
      m.off("moveend", onMoveEnd);
      m.off("move", onMove);
      if (timer) clearTimeout(timer);
      ctrl?.abort();
    };
  }, [ready, p.enabled]);

  // --- livelli visibili: durante la guida restano solo il percorso, i suoi ostacoli e la tua posizione
  useEffect(() => {
    const m = map.current;
    if (!ready || !live(m)) return;
    const show = (ids: string[], on: boolean) => {
      for (const id of ids) m.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    };
    show([...NET_IDS, "net-barriers"], p.layerOn && !p.navOn);
    show(["route-other-casing", "route-other"], !p.navOn);
    show(["nav-done", "nav-me"], !!p.navOn);
  }, [ready, p.layerOn, p.navOn]);

  // --- percorsi
  useEffect(() => {
    const m = map.current;
    if (!ready || !live(m)) return;
    (m.getSource("route") as GeoJSONSource).setData((p.selected ?? EMPTY) as GeoJSON.FeatureCollection);
    (m.getSource("route-other") as GeoJSONSource).setData((p.other ?? EMPTY) as GeoJSON.FeatureCollection);
    (m.getSource("route-barriers") as GeoJSONSource).setData(
      (p.selected?.properties.barriers ?? EMPTY) as GeoJSON.FeatureCollection
    );
    // durante la guida la mappa segue te, non inquadra tutto il percorso
    if (!props.current.navOn) fitRoutes(m, [p.selected, p.other]);
  }, [ready, p.selected, p.other]);

  // --- guida: posizione, tratto fatto e mappa che segue nel verso di marcia
  useEffect(() => {
    const m = map.current;
    if (!ready || !live(m)) return;
    const v = p.navOn ? p.nav : null;
    (m.getSource("nav-me") as GeoJSONSource).setData(
      v ? { type: "Feature", geometry: { type: "Point", coordinates: v.me }, properties: { bearing: v.bearing } } : EMPTY
    );
    (m.getSource("nav-done") as GeoJSONSource).setData(
      v && v.done.length >= 2 ? { type: "Feature", geometry: { type: "LineString", coordinates: v.done }, properties: {} } : EMPTY
    );
    if (!v || Date.now() - lastDrag.current < 8000) return;
    // i primi aggiornamenti portano la mappa in prospettiva e vicina; poi lo zoom resta a chi guida
    const settle = ++follows.current <= 3;
    m.easeTo({
      center: v.me,
      bearing: v.bearing,
      ...(settle ? { pitch: 55, zoom: 18 } : {}),
      duration: 900,
      easing: (t) => t,
    });
  }, [ready, p.nav, p.navOn]);

  // --- inizio e fine della guida: la mappa cambia dimensione; alla fine torna dritta sul percorso
  useEffect(() => {
    const m = map.current;
    if (!ready || !live(m)) return;
    m.resize();
    if (!p.navOn && follows.current > 0) {
      follows.current = 0;
      m.easeTo({ pitch: 0, bearing: 0, duration: 0 });
      fitRoutes(m, [props.current.selected, props.current.other]);
    }
  }, [ready, p.navOn]);

  // --- marker partenza / arrivo
  useEffect(() => {
    const m = map.current;
    if (!ready || !live(m)) return;
    for (const kind of ["start", "end"] as const) {
      const c = kind === "start" ? p.start : p.end;
      const cur = markers.current[kind];
      if (!c) {
        cur?.remove();
        markers.current[kind] = undefined;
      } else if (cur) {
        cur.setLngLat(c);
      } else {
        const mk = new maplibregl.Marker({ element: markerEl(kind, props.current.lang) }).setLngLat(c).addTo(m);
        // MapLibre li presenta come pulsanti, ma qui indicano solo un punto: niente da premere
        mk.getElement().setAttribute("role", "img");
        markers.current[kind] = mk;
      }
    }
  }, [ready, p.start, p.end]);

  // --- lingua dei controlli della mappa e dei marker
  useEffect(() => {
    if (map.current) applyLocale(map.current, p.lang);
  }, [ready, p.lang]);

  // --- centra su un punto (es. ostacolo selezionato)
  useEffect(() => {
    if (ready && p.focus) map.current?.flyTo({ center: p.focus, zoom: Math.max(map.current.getZoom(), 17.5) });
  }, [ready, p.focus]);

  // --- va in un'altra città o su un punto (es. la mia posizione). Subito, anche se la mappa si sta
  // ancora caricando: farlo a caricamento finito riporterebbe indietro chi nel frattempo l'ha spostata.
  useEffect(() => {
    const m = map.current;
    const f = p.fly;
    if (!m || !f || f === flown.current) return;
    flown.current = f;
    ahead.current?.(f.center, f.zoom); // i dati della meta arrivano durante il volo
    if (f.instant) m.jumpTo({ center: f.center, zoom: f.zoom });
    else m.flyTo({ center: f.center, zoom: f.zoom });
  }, [p.fly]);

  return <div ref={box} className="map" />;
}
