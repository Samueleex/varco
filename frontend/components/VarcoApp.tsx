"use client";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { backendConfigured, getRoute } from "@/lib/api";
import { CITIES, CITY_ZOOM, DATA_MIN_ZOOM, DEFAULT_CITY, cityAt, cityBySlug } from "@/lib/cities";
import type { City } from "@/lib/cities";
import { reversePlace } from "@/lib/geocode";
import { DICT, LANGS, asLang, barrierDescription, routeReason } from "@/lib/i18n";
import type { Dict } from "@/lib/i18n";
import {
  COLORS,
  ICONS,
  NET_LEVELS,
  PROFILES,
  SERIOUS,
  categoryIcon,
  categoryLabel,
  formatLength,
  mapillaryUrl,
  minutes,
  routeStats,
  scoreColor,
  severityColor,
  sourceLabel,
} from "@/lib/labels";
import { unlockSpeech } from "@/lib/nav";
import type { NavView } from "@/lib/nav";
import type { BarrierProps, LngLat, Place, Profile, RouteResult } from "@/lib/types";
import { Icon, Logo, ScoreRing } from "./Icon";
import { LangProvider, useLang, useT } from "./LangProvider";
import type { FlyTarget, NearbyBarrier } from "./MapView";
import Navigation from "./Navigation";
import PlaceField from "./PlaceField";

const MapView = dynamic(() => import("./MapView"), { ssr: false });

const FAR_M = 30; // oltre questa distanza avvisiamo che il punto agganciato è lontano
const NEARBY_MAX = 25; // quanti ostacoli della zona elencare al massimo

type Which = "main" | "alt";
interface Routes {
  main: RouteResult | null; // profilo scelto
  alt: RouteResult | null; // il più breve, per confronto
}
interface Selected {
  b: BarrierProps;
  coords: LngLat;
}
// Messaggio scritto al momento del render: segue la lingua anche se cambia dopo l'errore
type Msg = (t: Dict) => string;

// Testi fissi creati dall'app (es. "La mia posizione") nella lingua scelta, anche se scritti prima del cambio
function relabel(p: Place | null, t: Dict): Place | null {
  if (!p) return p;
  for (const d of Object.values(DICT)) {
    if (p.label === d.myPosition && p.label !== t.myPosition) return { ...p, label: t.myPosition };
    if (p.label === d.pointOnMap && p.label !== t.pointOnMap) return { ...p, label: t.pointOnMap };
  }
  return p;
}

// Errori di lib/api.ts noti: ritradotti al cambio di lingua; gli altri (dal server) restano com'erano
function errorMsg(err: unknown): Msg {
  if (typeof navigator !== "undefined" && !navigator.onLine) return (t) => t.offline; // la richiesta non è partita
  const m = (err as Error)?.message;
  if (!m) return (t) => t.routeError;
  for (const d of Object.values(DICT)) {
    if (m === d.serverTimeout) return (t) => t.serverTimeout;
    if (m === d.backendMissingApi) return (t) => t.backendMissingApi;
  }
  return () => m;
}

export default function VarcoApp() {
  return (
    <LangProvider>
      <App />
    </LangProvider>
  );
}

function App() {
  const { lang, t, setLang } = useLang();
  const [city, setCity] = useState<City>(DEFAULT_CITY); // città che si sta guardando
  const [fly, setFly] = useState<FlyTarget | null>(null);
  const [zoom, setZoom] = useState(CITY_ZOOM);
  const [start, setStart] = useState<Place | null>(null);
  const [end, setEnd] = useState<Place | null>(null);
  const [profile, setProfile] = useState<Profile>("wheelchair");
  const [routes, setRoutes] = useState<Routes>({ main: null, alt: null });
  const [which, setWhich] = useState<Which>("main");
  const [sheetMin, setSheetMin] = useState(false); // solo mobile: pannello ridotto a una barra
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Msg | null>(null);
  const [picking, setPicking] = useState<"start" | "end" | null>(null);
  const [layerOn, setLayerOn] = useState(true);
  const [legendOpen, setLegendOpen] = useState(false); // solo mobile: su schermi larghi la legenda è sempre visibile
  const [barrier, setBarrier] = useState<Selected | null>(null);
  const [focus, setFocus] = useState<LngLat | null>(null);
  const [nearby, setNearby] = useState<NearbyBarrier[]>([]);
  const [nearbyOpen, setNearbyOpen] = useState(false);
  const [navOn, setNavOn] = useState(false); // navigazione guidata a tutto schermo
  const [navView, setNavView] = useState<NavView | null>(null);
  const [online, setOnline] = useState(true); // l'app installata (PWA) si apre anche senza rete
  const avvia = useRef<HTMLButtonElement>(null);
  const wasNav = useRef(false);

  // dove riportare il focus quando si chiude il dettaglio di un ostacolo
  const results = useRef<HTMLElement>(null);
  const returnTo = useRef<string | null>(null);
  const profileBtns = useRef<(HTMLButtonElement | null)[]>([]);
  const profilesLabel = useId();

  // --- città: scelta dall'elenco, dall'indirizzo (?citta=padova) o spostando la mappa
  // L'indirizzo segue la città, così un collegamento apre la mappa giusta.
  const showCity = useCallback((c: City) => {
    setCity(c);
    const u = new URL(window.location.href);
    if (u.searchParams.get("citta") === c.slug) return;
    u.searchParams.set("citta", c.slug);
    window.history.replaceState(null, "", u);
  }, []);

  // letta dopo il primo disegno: sul server e nel browser la pagina parte uguale (Treviso)
  useEffect(() => {
    const c = cityBySlug(new URLSearchParams(window.location.search).get("citta"));
    if (c && c.slug !== DEFAULT_CITY.slug) {
      setCity(c);
      setFly({ center: c.center, zoom: CITY_ZOOM, instant: true });
    }
  }, []);

  const chooseCity = (c: City) => {
    showCity(c);
    setFly({ center: c.center, zoom: CITY_ZOOM });
    // partenza e arrivo in un'altra città non servono più
    if (start && cityAt(start.coords)?.slug !== c.slug) setStart(null);
    if (end && cityAt(end.coords)?.slug !== c.slug) setEnd(null);
    setBarrier(null);
    setPicking(null);
  };

  // chi sposta la mappa su un'altra città la sta scegliendo: l'elenco e la ricerca la seguono
  const onMoveEnd = useCallback(
    (center: LngLat, z: number, byUser: boolean) => {
      setZoom(z);
      const c = byUser ? cityAt(center) : undefined;
      if (c) showCity(c);
    },
    [showCity]
  );

  // --- calcolo del percorso (profilo scelto + il più breve per confronto)
  const compute = useCallback(async (s: Place, e: Place, prof: Profile) => {
    if (!backendConfigured) {
      setError(() => (d: Dict) => d.backendMissing);
      return;
    }
    // ogni città ha la sua rete: tra due città il percorso non c'è, inutile chiederlo
    const a = cityAt(s.coords);
    const b = cityAt(e.coords);
    if (a && b && a.slug !== b.slug) {
      setRoutes({ main: null, alt: null });
      setError(() => (d: Dict) => d.twoCities(a.name, b.name));
      return;
    }
    setLoading(true);
    setError(null);
    setBarrier(null);
    try {
      const [main, alt] = await Promise.all([
        getRoute(s.coords, e.coords, prof),
        prof === "shortest" ? Promise.resolve(null) : getRoute(s.coords, e.coords, "shortest"),
      ]);
      // se il più breve coincide col consigliato non ha senso proporlo
      const same =
        alt && main.features.map((f) => f.properties.segment_id).join() === alt.features.map((f) => f.properties.segment_id).join();
      setRoutes({ main, alt: same ? null : alt });
      setWhich("main");
    } catch (err) {
      setError(() => errorMsg(err));
      setRoutes({ main: null, alt: null });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (start && end) compute(start, end, profile);
    else {
      setRoutes({ main: null, alt: null });
      setError(null); // es. "due città diverse" non vale più se si toglie un punto
    }
  }, [start, end, profile, compute]);

  // --- connessione: senza rete l'app lo dice; quando torna, il percorso mancato si calcola da solo
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  const wasOffline = useRef(false);
  useEffect(() => {
    if (!online) {
      wasOffline.current = true;
      return;
    }
    if (!wasOffline.current) return;
    wasOffline.current = false;
    if (start && end && !routes.main) compute(start, end, profile);
  }, [online, start, end, profile, routes.main, compute]);

  // --- interazioni mappa
  const onMapClick = useCallback(
    async (c: LngLat) => {
      const target = picking ?? (!start ? "start" : !end ? "end" : null);
      if (!target) return;
      setPicking(null);
      const place = { label: t.pointOnMap, coords: c };
      target === "start" ? setStart(place) : setEnd(place);
      const label = await reversePlace(c);
      const named = { label, coords: c };
      target === "start" ? setStart(named) : setEnd(named);
    },
    [picking, start, end, t]
  );

  // cambio di lingua: i testi fissi messi dall'app nei campi seguono la lingua
  useEffect(() => {
    setStart((p) => relabel(p, t));
    setEnd((p) => relabel(p, t));
  }, [t]);

  // from: "t" tragitto o mappa, "n" elenco degli ostacoli della zona
  const openBarrier = useCallback((b: BarrierProps, coords: LngLat, from: "t" | "n" = "t") => {
    returnTo.current = `${from}-${b.id}`;
    setBarrier({ b, coords });
    setFocus(coords);
    setSheetMin(false);
  }, []);

  // chiuso il dettaglio, il focus torna sul pulsante che l'aveva aperto (o sui percorsi)
  useEffect(() => {
    if (barrier || !returnTo.current) return;
    const key = returnTo.current;
    returnTo.current = null;
    const el =
      document.querySelector<HTMLElement>(`[data-barrier="${key}"]`) ??
      document.querySelector<HTMLElement>(`[data-barrier="t-${key.slice(2)}"]`) ??
      results.current;
    el?.focus();
  }, [barrier]);

  // finita la guida il focus torna su "Avvia"
  useEffect(() => {
    if (navOn) wasNav.current = true;
    else if (wasNav.current) {
      wasNav.current = false;
      avvia.current?.focus();
    }
  }, [navOn]);

  const startNav = () => {
    unlockSpeech(); // dentro il clic: alcuni browser fanno parlare la pagina solo dopo un gesto
    setBarrier(null);
    setNavOn(true);
  };

  const useMyPosition = () => {
    if (!navigator.geolocation) return setError(() => (d: Dict) => d.noGeolocation);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const c: LngLat = [pos.coords.longitude, pos.coords.latitude];
        setStart({ label: t.myPosition, coords: c });
        // se sei in una delle città, la mappa ti raggiunge (anche se ne stavi guardando un'altra)
        const k = cityAt(c);
        if (k) {
          showCity(k);
          setFly({ center: c, zoom: 16 });
        }
      },
      () => setError(() => (d: Dict) => d.positionFailed),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  // profili come gruppo di scelte: le frecce spostano e selezionano, Tab entra ed esce dal gruppo
  const onProfileKey = (e: React.KeyboardEvent, i: number) => {
    const n = PROFILES.length;
    let j = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") j = (i + 1) % n;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") j = (i - 1 + n) % n;
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = n - 1;
    if (j < 0) return;
    e.preventDefault();
    setProfile(PROFILES[j].id);
    profileBtns.current[j]?.focus();
  };

  const selected = which === "alt" && routes.alt ? routes.alt : routes.main;
  const other = which === "alt" ? routes.main : routes.alt;
  const selectedProfile: Profile = which === "alt" && routes.alt ? "shortest" : profile;

  const sheetSummary = barrier
    ? categoryLabel(barrier.b.category)
    : loading
      ? t.computing
      : selected?.properties.found
        ? `${formatLength(selected.properties.length_m)} · ≈ ${minutes(selected.properties.length_m, selectedProfile)} min · ${routeStats(selected).verdict}`
        : t.whereTo;

  return (
    <div className={["app", sheetMin && "sheet-min", navOn && "navigating"].filter(Boolean).join(" ")}>
      <main className="panel" id="panel">
        <button
          type="button"
          className="sheet-handle"
          aria-expanded={!sheetMin}
          aria-controls="panel"
          onClick={() => setSheetMin(!sheetMin)}
        >
          <span className="grab" aria-hidden="true" />
          <span className="sheet-row">
            <span className="sheet-summary">{sheetMin ? sheetSummary : t.sheetExpand}</span>
            <Icon d={ICONS.chevron} size={18} />
          </span>
        </button>
        <header className="brand">
          <div className="brand-l">
            <Logo />
            <span className="wordmark">varco</span>
          </div>
          <div className="brand-r">
            {/* nome fisso: un <label> attorno al menu darebbe come nome anche il testo delle opzioni */}
            <select
              className="city-pick"
              aria-label={t.city}
              value={city.slug}
              onChange={(e) => chooseCity(cityBySlug(e.target.value) ?? DEFAULT_CITY)}
            >
              {CITIES.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
            {/* ogni lingua scritta nella sua lingua, così la si riconosce anche senza capire l'altra */}
            <select
              className="city-pick lang-pick"
              aria-label={t.language}
              value={lang}
              onChange={(e) => setLang(asLang(e.target.value) ?? lang)}
            >
              {LANGS.map((l) => (
                <option key={l.id} value={l.id} lang={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
        </header>

        {barrier ? (
          <BarrierDetail sel={barrier} onBack={() => setBarrier(null)} />
        ) : (
          <>
            <section className="stack-8">
              <h1 className="title">{t.whereTo}</h1>
              <div className="fields">
                <PlaceField
                  label={t.start}
                  kind="start"
                  city={city}
                  value={start}
                  onChange={setStart}
                  picking={picking === "start"}
                  onPick={() => setPicking(picking === "start" ? null : "start")}
                />
                <PlaceField
                  label={t.end}
                  kind="end"
                  city={city}
                  value={end}
                  onChange={setEnd}
                  picking={picking === "end"}
                  onPick={() => setPicking(picking === "end" ? null : "end")}
                />
                <button
                  type="button"
                  className="swap"
                  aria-label={t.swap}
                  onClick={() => {
                    setStart(end);
                    setEnd(start);
                  }}
                >
                  <Icon d={ICONS.swap} size={18} color={COLORS.brandText} />
                </button>
              </div>
              <div className="chips">
                <button type="button" className="chip" onClick={useMyPosition}>
                  <Icon d={ICONS.locate} size={16} /> {t.myPosition}
                </button>
                {!start && !end && (
                  <button
                    type="button"
                    className="chip"
                    onClick={() => {
                      setStart(city.demo.start);
                      setEnd(city.demo.end);
                      // il pulsante sparisce: il focus passa ai risultati invece di tornare a inizio pagina
                      results.current?.focus();
                    }}
                  >
                    {t.tryDemo(city.demo.label[lang])}
                  </button>
                )}
              </div>
            </section>

            <fieldset className="profiles">
              <legend className="eyebrow" id={profilesLabel}>
                {t.profilesLegend}
              </legend>
              <div className="grid-3" role="radiogroup" aria-labelledby={profilesLabel}>
                {PROFILES.map((p, i) => {
                  const on = p.id === profile;
                  return (
                    <button
                      key={p.id}
                      ref={(el) => {
                        profileBtns.current[i] = el;
                      }}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      tabIndex={on ? 0 : -1}
                      className={on ? "tile on" : "tile"}
                      onClick={() => setProfile(p.id)}
                      onKeyDown={(e) => onProfileKey(e, i)}
                    >
                      <Icon d={ICONS[p.id]} size={28} width={1.9} />
                      <span>{t.profiles[p.id]}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <section
              ref={results}
              tabIndex={-1}
              aria-label={t.routesAria}
              aria-live="polite"
              aria-busy={loading}
              className="stack-14 focus-target"
            >
              {error && <div className="notice bad">{error(t)}</div>}
              {!online && !error && <div className="notice">{t.offline}</div>}
              {loading && <div className="notice">{t.computing}</div>}
              {!loading && !error && online && !routes.main && <div className="notice">{t.chooseHint}</div>}
              {!loading && routes.main && !routes.main.properties.found && (
                <div className="notice bad">{routeReason(routes.main.properties.reason) ?? t.noRoute}</div>
              )}
              {!loading && routes.main?.properties.found && (
                <>
                  <RouteCard
                    r={routes.main}
                    profile={profile}
                    on={which === "main"}
                    tag={profile === "shortest" ? t.shortest : t.recommended}
                    extraM={routes.alt ? routes.main.properties.length_m - routes.alt.properties.length_m : null}
                    onClick={() => setWhich("main")}
                  />
                  {routes.alt?.properties.found && (
                    <RouteCard
                      r={routes.alt}
                      profile="shortest"
                      on={which === "alt"}
                      tag={t.shortest}
                      extraM={null}
                      onClick={() => setWhich("alt")}
                    />
                  )}
                  <FarWarning r={routes.main} />
                  <button type="button" ref={avvia} className="start-nav" onClick={startNav}>
                    <span className="start-nav-ico" aria-hidden="true">
                      <Icon d={ICONS.navigate} size={22} width={2.2} />
                    </span>
                    <span className="start-nav-txt">
                      <span className="start-nav-t">{t.startNav}</span>
                      <span className="start-nav-s">{t.startNavSub(which === "alt")}</span>
                    </span>
                  </button>
                </>
              )}
            </section>

            {!loading && selected?.properties.found && (
              <Timeline
                r={selected}
                start={start?.label ?? t.start}
                end={end?.label ?? t.end}
                onBarrier={(b, c) => openBarrier(b, c, "t")}
              />
            )}

            {layerOn && (
              <NearbyList
                items={nearby}
                open={nearbyOpen}
                onToggle={setNearbyOpen}
                onPick={(b, c) => openBarrier(b, c, "n")}
              />
            )}
          </>
        )}
      </main>

      <section className="map-wrap" aria-label={t.mapAria}>
        <MapView
          initialCenter={city.center}
          fly={fly}
          onMoveEnd={onMoveEnd}
          start={start?.coords ?? null}
          end={end?.coords ?? null}
          selected={selected?.properties.found ? selected : null}
          other={other?.properties.found ? other : null}
          layerOn={layerOn}
          enabled={backendConfigured}
          focus={focus}
          onMapClick={onMapClick}
          onBarrierClick={openBarrier}
          onNearby={setNearby}
          navOn={navOn}
          nav={navView}
          lang={lang}
        />
        {navOn && (
          <Navigation
            route={selected?.properties.found ? selected : null}
            loading={loading}
            profile={selectedProfile}
            destination={end?.label ?? t.end}
            city={((end && cityAt(end.coords)) || city).name}
            onView={setNavView}
            onReroute={(c) => setStart({ label: t.myPosition, coords: c })}
            onExit={() => {
              setNavOn(false);
              setNavView(null);
            }}
          />
        )}
        <div className="map-tools">
          <button
            type="button"
            className="pill legend-toggle"
            aria-expanded={legendOpen}
            aria-controls="map-legend"
            onClick={() => setLegendOpen(!legendOpen)}
          >
            {t.legend}
          </button>
          <button
            type="button"
            className={layerOn ? "pill dark" : "pill"}
            aria-pressed={layerOn}
            onClick={() => setLayerOn(!layerOn)}
          >
            <Icon d={ICONS.layers} size={18} /> {t.streetLayer}
          </button>
        </div>
        {picking && <div className="pick-hint">{t.pickHint(picking)}</div>}
        {!picking && layerOn && backendConfigured && zoom < DATA_MIN_ZOOM && <div className="map-hint">{t.zoomHint}</div>}
        <Legend open={legendOpen} />
      </section>
    </div>
  );

  function FarWarning({ r }: { r: RouteResult }) {
    const s = r.properties.start?.distance_m ?? 0;
    const e = r.properties.end?.distance_m ?? 0;
    if (s < FAR_M && e < FAR_M) return null;
    const parts = [];
    if (s >= FAR_M) parts.push(t.farStart(formatLength(s)));
    if (e >= FAR_M) parts.push(t.farEnd(formatLength(e)));
    return <div className="notice">{t.farNotice(parts, selectedProfile === "wheelchair")}</div>;
  }
}

// Legenda: per ogni voce lo stesso spessore, tratteggio e forma usati sulla mappa, non solo il colore.
function Legend({ open }: { open: boolean }) {
  const t = useT();
  return (
    <div id="map-legend" className={open ? "legend open" : "legend"}>
      <p className="legend-h" id="legend-streets">
        {t.legendStreets}
      </p>
      <ul aria-labelledby="legend-streets">
        {NET_LEVELS.map((l) => {
          const w = (l.width[0] + l.width[1]) / 2;
          return (
            <li key={l.key}>
              <svg width="30" height="12" aria-hidden="true">
                <line
                  x1="3"
                  y1="6"
                  x2="27"
                  y2="6"
                  stroke={l.color}
                  strokeWidth={w}
                  strokeLinecap={l.dash ? "butt" : "round"}
                  strokeDasharray={l.dash ? l.dash.map((d) => d * w).join(" ") : undefined}
                />
              </svg>
              {t.netLevels[l.key]}
            </li>
          );
        })}
      </ul>
      <p className="legend-h" id="legend-barriers">
        {t.legendObstacles}
      </p>
      <ul aria-labelledby="legend-barriers">
        <li>
          <span className="lg-sym serious" style={{ background: COLORS.bad }} aria-hidden="true" />
          {t.serious}
        </li>
        <li>
          <span className="lg-sym minor" style={{ background: COLORS.fair }} aria-hidden="true" />
          {t.minor}
        </li>
      </ul>
    </div>
  );
}

// Gli ostacoli seri visibili sulla mappa, in elenco: si aprono anche da tastiera e con il lettore di schermo.
function NearbyList({
  items,
  open,
  onToggle,
  onPick,
}: {
  items: NearbyBarrier[];
  open: boolean;
  onToggle: (open: boolean) => void;
  onPick: (b: BarrierProps, c: LngLat) => void;
}) {
  const t = useT();
  if (!items.length) return null;
  const shown = items.slice(0, NEARBY_MAX);
  return (
    <details className="nearby" open={open} onToggle={(e) => onToggle(e.currentTarget.open)}>
      <summary>{t.nearbySummary(items.length)}</summary>
      <ul className="nearby-list">
        {shown.map(({ b, coords }) => (
          <li key={b.id}>
            <button type="button" className="nearby-btn" data-barrier={`n-${b.id}`} onClick={() => onPick(b, coords)}>
              <span className="step-t">{categoryLabel(b.category)}</span>
              <span className="step-s">
                <Description text={b.description} /> · {t.severity(Math.round(b.severity))}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {items.length > shown.length && (
        <p className="muted small">{t.nearbyMore(shown.length)}</p>
      )}
    </details>
  );
}

function RouteCard({
  r,
  profile,
  on,
  tag,
  extraM,
  onClick,
}: {
  r: RouteResult;
  profile: Profile;
  on: boolean;
  tag: string;
  extraM: number | null;
  onClick: () => void;
}) {
  const t = useT();
  const st = routeStats(r);
  const p = r.properties;
  const meta = [formatLength(p.length_m), `≈ ${minutes(p.length_m, profile)} min`];
  if (extraM != null && extraM > 0) meta.push(t.extraM(Math.round(extraM)));
  if (p.impassable_segments > 0) meta.push(t.impassableSegments(p.impassable_segments));
  return (
    <button type="button" className={on ? "route on" : "route"} aria-pressed={on} onClick={onClick}>
      <ScoreRing score={p.avg_score} dark={on} good={st.good} />
      <span className="route-txt">
        <span className={`tag ${on ? "tag-on" : st.good ? "tag-good" : "tag-bad"}`}>{tag}</span>
        <span className="verdict">{st.verdict}</span>
        <span className="meta">{meta.join(" · ")}</span>
      </span>
    </button>
  );
}

// Tragitto: vie percorse in ordine, con gli ostacoli sul tratto in cui si trovano.
function Timeline({
  r,
  start,
  end,
  onBarrier,
}: {
  r: RouteResult;
  start: string;
  end: string;
  onBarrier: (b: BarrierProps, c: LngLat) => void;
}) {
  type Step =
    | { kind: "place"; title: string; sub: string; icon: string }
    | { kind: "street"; title: string; sub: string; color: string; icon: string }
    | { kind: "barrier"; b: BarrierProps; coords: LngLat };

  const t = useT();
  const steps = useMemo<Step[]>(() => {
    const out: Step[] = [{ kind: "place", title: start, sub: t.start, icon: ICONS.start }];
    const bySeg = new Map<number, { b: BarrierProps; coords: LngLat }[]>();
    for (const f of r.properties.barriers.features) {
      const k = f.properties.segment_id;
      bySeg.set(k, [...(bySeg.get(k) ?? []), { b: f.properties, coords: f.geometry.coordinates }]);
    }
    let run: { name: string; len: number; min: number | null } | null = null;
    const flush = () => {
      if (run && run.len >= 15) {
        out.push({
          kind: "street",
          title: run.name,
          sub: `${formatLength(run.len)}${run.min == null ? ` · ${t.noPhotos}` : run.min >= 85 ? ` · ${t.verified}` : ""}`,
          color: scoreColor(run.min),
          icon: run.min == null ? ICONS.dots : run.min >= 85 ? ICONS.ok : ICONS.caution,
        });
      }
      run = null;
    };
    for (const f of r.features) {
      const name = f.properties.name || t.unnamed;
      const sc = f.properties.score;
      if (!run || run.name !== name) {
        flush();
        run = { name, len: 0, min: sc };
      }
      run.len += f.properties.length_m;
      if (sc != null) run.min = run.min == null ? sc : Math.min(run.min, sc);
      const bs = bySeg.get(f.properties.segment_id!);
      if (bs) {
        flush();
        for (const x of bs) out.push({ kind: "barrier", ...x });
        bySeg.delete(f.properties.segment_id!);
      }
    }
    flush();
    out.push({ kind: "place", title: end, sub: t.end, icon: ICONS.end });
    return out;
  }, [r, start, end, t]);

  return (
    <section>
      <h2 className="eyebrow">{t.journey}</h2>
      <ol className="timeline">
        {steps.map((s, i) => {
          const last = i === steps.length - 1;
          if (s.kind === "barrier") {
            const c = severityColor(s.b.severity);
            return (
              <li key={`b${s.b.id}`}>
                <div className="rail">
                  <span className="node" style={{ background: c }}>
                    <Icon d={categoryIcon(s.b.category)} size={16} color="#fff" width={2.4} />
                  </span>
                  {!last && <span className="bar" />}
                </div>
                <button
                  type="button"
                  className="step step-btn"
                  data-barrier={`t-${s.b.id}`}
                  onClick={() => onBarrier(s.b, s.coords)}
                >
                  <span className="step-t">{categoryLabel(s.b.category)}</span>
                  <span className="step-s">
                    <Description text={s.b.description} /> · {t.severity(Math.round(s.b.severity))}
                  </span>
                </button>
              </li>
            );
          }
          const color = s.kind === "place" ? COLORS.brand : s.color;
          const icon = s.icon;
          return (
            <li key={`${s.kind}${i}`}>
              <div className="rail">
                <span className="node" style={{ background: color }}>
                  <Icon d={icon} size={16} color="#fff" width={2.4} />
                </span>
                {!last && <span className="bar" />}
              </div>
              <div className="step">
                <span className="step-t">{s.title}</span>
                <span className="step-s">{s.sub}</span>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

// Descrizione di un ostacolo: dato del backend in italiano, tradotto dove segue uno schema fisso (OSM).
// Il testo dell'AI resta in italiano e lo si dice al lettore di schermo con lang="it".
function Description({ text, fallback = true }: { text: string | null | undefined; fallback?: boolean }) {
  const t = useT();
  const d = barrierDescription(text);
  if (!d) return fallback ? <>{t.noDescription}</> : null;
  return <span lang={d.lang}>{d.text}</span>;
}

function BarrierDetail({ sel, onBack }: { sel: Selected; onBack: () => void }) {
  const t = useT();
  const b = sel.b;
  const sev = Math.round(b.severity);
  const color = severityColor(b.severity);
  const photos = b.image_ids?.length ? b.image_ids : b.image_id ? [b.image_id] : [];
  const title = useRef<HTMLHeadingElement>(null);

  // aperto il dettaglio, il focus va sul titolo: chi usa tastiera o lettore di schermo sa dove si trova
  useEffect(() => {
    title.current?.focus();
  }, [b.id]);

  return (
    <section className="stack-14">
      <button type="button" className="back" onClick={onBack}>
        <Icon d={ICONS.back} size={18} width={2.4} /> {t.backToRoute}
      </button>
      <div className="row-14">
        <span className="node big" style={{ background: color }}>
          <Icon d={categoryIcon(b.category)} size={28} color="#fff" width={2.4} />
        </span>
        <div>
          <h1 className="title focus-target" tabIndex={-1} ref={title}>
            {categoryLabel(b.category)}
          </h1>
          {b.description && (
            <p className="muted no-m">
              <Description text={b.description} fallback={false} />
            </p>
          )}
        </div>
      </div>

      <div className="card">
        <div className="row-between">
          <span className="strong">{t.howHard}</span>
          <span className="strong" style={{ color: sev >= SERIOUS ? "#B0141A" : "#8A4B00" }}>
            {t.outOf5(sev)}
          </span>
        </div>
        <div className="sev" role="img" aria-label={t.difficultyAria(sev)}>
          {[1, 2, 3, 4, 5].map((n) => (
            <span key={n} style={{ background: n <= sev ? color : "#E6E7EA" }} />
          ))}
        </div>
        <span className="muted">
          {sev >= 5 ? t.sev5 : sev >= SERIOUS ? t.sevSerious : t.sevMinor}
        </span>
      </div>

      <div className="chips">
        <span className="badge">
          <Icon d={b.source === "osm" ? ICONS.map : ICONS.sparkle} size={15} /> {sourceLabel(b.source)}
        </span>
        {b.n_images > 0 && <span className="badge">{t.seenIn(b.n_images)}</span>}
      </div>

      {photos.length > 0 && (
        <div className="stack-8">
          <h2 className="eyebrow">{t.mapillaryPhotos}</h2>
          <div className="chips">
            {photos.slice(0, 6).map((id, i) => (
              <a key={id} className="chip" href={mapillaryUrl(id)} target="_blank" rel="noreferrer">
                <Icon d={ICONS.photo} size={16} /> {t.photo(i + 1)}
                <span className="sr-only">{t.newTab}</span>
              </a>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
