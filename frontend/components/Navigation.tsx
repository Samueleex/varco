"use client";
// Navigazione guidata sul percorso: segue la posizione (o la simula per le prove), dà le indicazioni
// a voce e a schermo, avvisa degli ostacoli in arrivo e ricalcola il percorso se si esce di strada.
import { useEffect, useMemo, useRef, useState } from "react";
import { barrierDescription } from "@/lib/i18n";
import { onPiperChange, piperLoad, piperReady, piperState, piperStored } from "@/lib/piper";
import { COLORS, ICONS, PROFILES, SERIOUS, categoryIcon, categoryLabel, minutes } from "@/lib/labels";
import {
  barrierSpeech,
  bearingAt,
  buildNavRoute,
  lowerFirst,
  missingVoice,
  onVoicesChanged,
  pointAt,
  shortDistance,
  sliceTo,
  snap,
  speak,
  spokenDistance,
  stopSpeaking,
} from "@/lib/nav";
import type { ManeuverKind, NavRoute, NavView } from "@/lib/nav";
import type { LngLat, Profile, RouteResult } from "@/lib/types";
import { Icon } from "./Icon";
import { useLang } from "./LangProvider";

const ON_ROUTE_M = 50; // entro questa distanza dal percorso si parte con la guida
const OFF_ROUTE_M = 35; // oltre, per 3 letture di fila, si ricalcola
const REROUTE_PAUSE_MS = 20000; // tra un ricalcolo automatico e il successivo
const FAR_CITY_M = 5000; // oltre, ricalcolare non ha senso: si è lontani dalla città del percorso
const ARRIVE_M = 15;
const PREP_M = 50; // primo avviso di una svolta
const NOW_M = 12; // "ora gira..."
const BARRIER_WARN_M = 40;
const SIM_SPEEDUP = 4; // la simulazione cammina 4 volte più veloce

const MANEUVER_ICON: Record<ManeuverKind, string> = {
  start: "M12 20V4M6 10l6-6 6 6",
  straight: "M12 20V4M6 10l6-6 6 6",
  left: "M16 20v-7a4 4 0 0 0-4-4H5M9 5L5 9l4 4",
  right: "M8 20v-7a4 4 0 0 1 4-4h7M15 5l4 4-4 4",
  "slight-left": "M15 20v-6.5a3 3 0 0 0-.9-2.1L7.5 5M7.5 11V5h6",
  "slight-right": "M9 20v-6.5a3 3 0 0 1 .9-2.1L16.5 5M16.5 11V5h-6",
  uturn: "M8 20V10a5 5 0 0 1 10 0v6M14 13l4 4 4-4",
  arrive: ICONS.end,
};

type Phase = "locating" | "far" | "error" | "guiding" | "arrived";
interface Fix {
  c: LngLat;
  acc: number;
}

export default function Navigation({
  route,
  loading,
  profile,
  destination,
  city,
  onView,
  onReroute,
  onExit,
}: {
  route: RouteResult | null;
  loading: boolean;
  city: string; // città del percorso, per dire a chi è lontano dove si trova il percorso
  profile: Profile;
  destination: string;
  onView: (v: NavView | null) => void;
  onReroute: (from: LngLat) => void;
  onExit: () => void;
}) {
  const { lang, t } = useLang();
  const tn = t.nav;
  // le indicazioni sono testi: si ricostruiscono anche al cambio di lingua
  const nr = useMemo(() => (route ? buildNavRoute(route, destination) : null), [route, destination, lang]);
  const [phase, setPhase] = useState<Phase>("locating");
  const [mode, setMode] = useState<"gps" | "sim">("gps");
  const [along, setAlong] = useState(0);
  const [far, setFar] = useState(0);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [error, setError] = useState<"" | "noGeo" | "denied" | "notFound">(""); // testo da t.nav
  const [voiceOn, setVoiceOn] = useState(true);
  // nessuna voce per la lingua scelta: lo si dice, altrimenti l'accento sbagliato sembra un errore dell'app
  const [noVoice, setNoVoice] = useState(false);
  // voce dell'app (Piper) al posto di quella mancante: pronta, in download (0..1) o fallita
  const [appVoice, setAppVoice] = useState(() => piperReady(t.piperVoice));
  const [voicePct, setVoicePct] = useState<number | null>(null);
  const [voiceErr, setVoiceErr] = useState(false);
  const [said, setSaid] = useState(""); // ultimo annuncio, letto anche dai lettori di schermo
  const [rerouting, setRerouting] = useState(false);
  const [gpsTry, setGpsTry] = useState(0);
  const head = useRef<HTMLHeadingElement>(null);

  // stato letto dalle callback del GPS e del timer della simulazione (sempre aggiornato)
  const S = useRef({
    nr,
    phase: "locating" as Phase,
    mode: "gps" as "gps" | "sim",
    along: 0,
    simAlong: 0,
    off: 0,
    // distanza dalla strada al momento della partenza o del ricalcolo (es. si parte da un cortile):
    // finché non si raggiunge il percorso non conta come "uscita di strada"
    offFloor: 0,
    rerouteAt: 0,
    rerouting: false,
    voiceOn: true,
    spoken: new Set<string>(),
    last: null as Fix | null,
  });
  const cb = useRef({ onView, onReroute });
  cb.current = { onView, onReroute };

  const go = (p: Phase) => {
    S.current.phase = p;
    setPhase(p);
  };

  useEffect(() => {
    const check = () => setNoVoice(missingVoice(t.speechLang));
    check();
    return onVoicesChanged(check);
  }, [t.speechLang]);

  useEffect(() => {
    const sync = () => setAppVoice(piperReady(t.piperVoice));
    sync();
    return onPiperChange(sync);
  }, [t.piperVoice]);

  // voce già scaricata in una visita precedente: si prepara da sola, senza chiedere di nuovo
  useEffect(() => {
    if (!noVoice || piperReady(t.piperVoice) || piperState() === "loading") return;
    let alive = true;
    piperStored(t.piperVoice).then((yes) => {
      if (alive && yes) piperLoad(t.piperVoice).catch(() => {});
    });
    return () => {
      alive = false;
    };
  }, [noVoice, t.piperVoice]);

  const downloadVoice = () => {
    setVoiceErr(false);
    setVoicePct(0);
    piperLoad(t.piperVoice, setVoicePct)
      .then(() => {
        setVoicePct(null);
        if (S.current.voiceOn) speak(tn.voiceReady, true);
      })
      .catch(() => {
        setVoicePct(null);
        setVoiceErr(true);
      });
  };

  const announce = (text: string, key?: string, interrupt = false) => {
    const s = S.current;
    if (key) {
      if (s.spoken.has(key)) return;
      s.spoken.add(key);
    }
    setSaid(text);
    if (s.voiceOn) speak(text, interrupt);
  };

  const vibrate = (serious: boolean) => {
    // il browser permette la vibrazione solo dopo che l'utente ha toccato la pagina
    if ("vibrate" in navigator && navigator.userActivation?.hasBeenActive) {
      navigator.vibrate(serious ? [250, 120, 250] : 150);
    }
  };

  const startGuiding = (r: NavRoute) => {
    go("guiding");
    const left = r.length - S.current.along;
    announce(tn.started(r.maneuvers[0].text, spokenDistance(left), minutes(left, profile)), "start");
  };

  const reroute = (c: LngLat) => {
    const s = S.current;
    s.rerouting = true;
    s.rerouteAt = Date.now();
    setRerouting(true);
    cb.current.onReroute(c);
  };

  const guidance = (r: NavRoute, a: number) => {
    const i = r.maneuvers.findIndex((m) => m.along > a + 2);
    const m = i >= 0 ? r.maneuvers[i] : null;
    if (m) {
      const d = m.along - a;
      if (m.kind === "arrive") {
        if (d <= ARRIVE_M) {
          go("arrived");
          announce(tn.arrived(destination), "arrive", true);
          return;
        }
        if (d <= PREP_M) announce(tn.arrivingIn(spokenDistance(d)), `m${i}-prep`);
      } else if (d <= NOW_M) {
        announce(`${m.text}.`, `m${i}-now`, true);
      } else if (d <= PREP_M) {
        announce(tn.inDistance(spokenDistance(d), lowerFirst(m.text)), `m${i}-prep`);
      }
    }
    const b = r.barriers.find((x) => x.along > a - 3);
    if (b && b.along - a <= BARRIER_WARN_M && !S.current.spoken.has(`b${b.b.id}`)) {
      vibrate(b.b.severity >= SERIOUS);
      announce(barrierSpeech(b, Math.max(b.along - a, 5)), `b${b.b.id}`);
    }
  };

  const onFix = (fix: Fix) => {
    const s = S.current;
    s.last = fix;
    setAccuracy(fix.acc);
    const r = s.nr;
    if (!r || s.rerouting || s.phase === "arrived" || s.phase === "error") return;
    const sp = snap(r, fix.c, s.phase === "guiding" ? s.along : undefined);

    if (s.phase === "locating" || s.phase === "far") {
      if (sp.offset > Math.max(ON_ROUTE_M, Math.min(fix.acc, 100))) {
        setFar(sp.offset);
        go("far");
        return;
      }
      s.along = sp.along;
      s.offFloor = sp.offset;
      startGuiding(r);
    }

    // fuori percorso per tre letture di fila (con un GPS abbastanza preciso): si ricalcola,
    // ma non più spesso di ogni 20 secondi e non finché ci si sta ancora avvicinando alla strada
    if (sp.offset <= 15) s.offFloor = 0;
    const limit = Math.max(OFF_ROUTE_M, s.offFloor + 20);
    const away = s.mode === "gps" && sp.offset > limit && fix.acc <= 50;
    s.off = away ? s.off + 1 : 0;
    if (s.off >= 3 && Date.now() - s.rerouteAt > REROUTE_PAUSE_MS) {
      s.off = 0;
      announce(tn.offRoute, undefined, true);
      reroute(fix.c);
      return;
    }
    // piccoli passi indietro sono rumore del GPS
    if (sp.along >= s.along || s.along - sp.along > 8) s.along = sp.along;
    setAlong(s.along);
    cb.current.onView({
      me: sp.offset <= OFF_ROUTE_M ? sp.point : fix.c,
      bearing: bearingAt(r, s.along),
      done: sliceTo(r, s.along),
    });
    guidance(r, s.along);
  };
  const fixRef = useRef(onFix);
  fixRef.current = onFix;

  // nuovo percorso (dopo un ricalcolo): si riparte dal punto in cui si è
  useEffect(() => {
    const s = S.current;
    s.nr = nr;
    if (!nr || !s.rerouting) return;
    // (un cambio di lingua ricostruisce nr ma non è un ricalcolo: s.rerouting è falso)
    s.rerouting = false;
    setRerouting(false);
    s.spoken.clear();
    s.spoken.add("start");
    s.off = 0;
    const sp = s.last ? snap(nr, s.last.c) : null;
    s.along = sp?.along ?? 0;
    s.offFloor = sp?.offset ?? 0;
    s.simAlong = s.along;
    go("guiding");
    announce(tn.rerouted(nr.maneuvers[0].text), undefined, true);
    if (s.last) fixRef.current(s.last);
  }, [nr]);

  // posizione reale
  useEffect(() => {
    if (mode !== "gps") return;
    if (!("geolocation" in navigator)) {
      setError("noGeo");
      go("error");
      return;
    }
    const id = navigator.geolocation.watchPosition(
      (p) => fixRef.current({ c: [p.coords.longitude, p.coords.latitude], acc: p.coords.accuracy }),
      (e) => {
        if (S.current.phase !== "locating") return; // a guida iniziata si tiene l'ultima posizione
        setError(e.code === e.PERMISSION_DENIED ? "denied" : "notFound");
        go("error");
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 }
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [mode, gpsTry]);

  // simulazione: si cammina lungo il percorso, utile per provare la guida lontano dalla città
  useEffect(() => {
    if (mode !== "sim") return;
    const speed = (PROFILES.find((p) => p.id === profile)?.speed ?? 1.1) * SIM_SPEEDUP;
    const step = () => {
      const s = S.current;
      if (!s.nr || s.phase === "arrived") return;
      fixRef.current({ c: pointAt(s.nr, s.simAlong), acc: 5 });
      s.simAlong = Math.min(s.simAlong + speed, s.nr.length);
    };
    step();
    const t = setInterval(step, 1000);
    return () => clearInterval(t);
  }, [mode, profile]);

  // schermo sempre acceso durante la guida
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    const get = async () => {
      try {
        lock = (await navigator.wakeLock?.request("screen")) ?? null;
      } catch {}
    };
    const onVisible = () => document.visibilityState === "visible" && get();
    get();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      lock?.release().catch(() => {});
    };
  }, []);

  // all'uscita: niente voce in sospeso, la mappa torna normale
  useEffect(
    () => () => {
      stopSpeaking();
      cb.current.onView(null);
    },
    []
  );

  // a ogni cambio di schermata il focus va sul suo titolo
  useEffect(() => {
    head.current?.focus();
  }, [phase]);

  const simulate = () => {
    const s = S.current;
    s.mode = "sim";
    s.along = 0;
    s.simAlong = 0;
    s.off = 0;
    s.spoken.clear();
    s.rerouting = false;
    setRerouting(false);
    go("locating");
    setMode("sim");
  };

  const toggleVoice = () => {
    const on = !voiceOn;
    S.current.voiceOn = on;
    setVoiceOn(on);
    if (!on) stopSpeaking();
    else speak(tn.voiceOn);
  };

  // --- schermate

  const card = (title: string, body: React.ReactNode, actions: React.ReactNode) => (
    <div className="nav-card">
      <h2 className="nav-card-t focus-target" tabIndex={-1} ref={head}>
        {title}
      </h2>
      {body}
      <div className="nav-card-actions">{actions}</div>
    </div>
  );
  const simButton = (
    <button type="button" className="nav-btn" onClick={simulate}>
      {tn.simulate}
    </button>
  );
  const cancelButton = (label = tn.cancel) => (
    <button type="button" className="nav-btn" onClick={onExit}>
      {label}
    </button>
  );

  let content: React.ReactNode;
  if (!nr && !loading) {
    content = card(tn.noRouteTitle, <p className="nav-card-p">{tn.noRouteBody}</p>, cancelButton(tn.finish));
  } else if (rerouting || (loading && phase !== "guiding")) {
    content = card(tn.computingFromHere, null, cancelButton(tn.finish));
  } else if (phase === "locating") {
    content = card(
      mode === "sim" ? tn.preparingSim : tn.locating,
      <p className="nav-card-p">
        {mode === "sim" ? tn.simBody : accuracy != null ? tn.accuracy(Math.round(accuracy)) : tn.allowPosition}
      </p>,
      <>
        {mode === "gps" && simButton}
        {cancelButton()}
      </>
    );
  } else if (phase === "far") {
    const veryFar = far > FAR_CITY_M;
    content = card(
      tn.farTitle(shortDistance(far)),
      <p className="nav-card-p">{veryFar ? tn.notInCity(city) : tn.farBody}</p>,
      <>
        {!veryFar && (
          <button
            type="button"
            className="nav-btn primary"
            onClick={() => S.current.last && reroute(S.current.last.c)}
          >
            {tn.rerouteHere}
          </button>
        )}
        {simButton}
        {cancelButton()}
      </>
    );
  } else if (phase === "error") {
    content = card(
      tn.unavailable,
      <p className="nav-card-p">{error === "denied" ? tn.permissionDenied : error === "noGeo" ? tn.noGeolocation : tn.notFound}</p>,
      <>
        <button
          type="button"
          className="nav-btn primary"
          onClick={() => {
            go("locating");
            setGpsTry((n) => n + 1);
          }}
        >
          {tn.retry}
        </button>
        {simButton}
        {cancelButton()}
      </>
    );
  } else if (phase === "arrived") {
    content = card(
      tn.arrivedTitle,
      <p className="nav-card-p">{destination}</p>,
      <button type="button" className="nav-btn primary" onClick={onExit}>
        {tn.done}
      </button>
    );
  } else if (nr) {
    content = <Guide nr={nr} along={along} profile={profile} head={head} />;
  }

  return (
    <section className="nav" aria-label={tn.aria}>
      {content}
      {phase === "guiding" && !rerouting && (
        <div className="nav-bottom">
          <Remaining nr={nr} along={along} profile={profile} />
          {mode === "sim" && <span className="nav-sim">{tn.simulation}</span>}
          <div className="nav-actions">
            <button type="button" className="nav-btn" aria-pressed={voiceOn} onClick={toggleVoice}>
              <Icon d={voiceOn ? ICONS.volume : ICONS.mute} size={18} /> {tn.voice}
            </button>
            <button type="button" className="nav-btn stop" onClick={onExit}>
              {tn.finish}
            </button>
          </div>
          {voiceOn && noVoice && !appVoice && (
            <div className="nav-voice-note">
              <p>{voiceErr ? tn.voiceFailed : tn.noVoice}</p>
              {voicePct == null ? (
                <button type="button" className="nav-btn" onClick={downloadVoice}>
                  <Icon d={ICONS.volume} size={18} /> {tn.downloadVoice(t.piperMB)}
                </button>
              ) : (
                <p role="status">
                  <progress max={1} value={voicePct} aria-hidden="true" /> {tn.downloadingVoice(Math.round(voicePct * 100))}
                </p>
              )}
            </div>
          )}
        </div>
      )}
      <p className="sr-only" role="status">
        {said}
      </p>
    </section>
  );
}

// Indicazione in alto: prossima manovra, distanza e ostacolo in arrivo
function Guide({
  nr,
  along,
  head,
}: {
  nr: NavRoute;
  along: number;
  profile: Profile;
  head: React.RefObject<HTMLHeadingElement | null>;
}) {
  const next = nr.maneuvers.find((m) => m.along > along + 2) ?? nr.maneuvers[nr.maneuvers.length - 1];
  const after = nr.maneuvers.find((m) => m.along > next.along + 1);
  const d = Math.max(0, next.along - along);
  const b = nr.barriers.find((x) => x.along > along - 3 && x.along - along <= 80);
  const serious = b ? b.b.severity >= SERIOUS : false;
  const t = useLang().t;
  const tn = t.nav;
  const desc = b ? barrierDescription(b.b.description) : null;
  return (
    <div className="nav-head">
      <div className="nav-top">
        <span className="nav-arrow" aria-hidden="true">
          <Icon d={MANEUVER_ICON[next.kind]} size={40} color="#fff" width={2.6} />
        </span>
        <div className="nav-instr">
          <p className="nav-dist">{d <= NOW_M ? tn.now : shortDistance(d)}</p>
          <h2 className="nav-text focus-target" tabIndex={-1} ref={head}>
            {next.text}
          </h2>
          {after && after.along - next.along < 60 && <p className="nav-then">{tn.then(lowerFirst(after.text))}</p>}
        </div>
      </div>
      {b && (
        <div className="nav-alert" style={{ borderColor: serious ? COLORS.bad : COLORS.fair }}>
          <span className="node" style={{ background: serious ? COLORS.bad : COLORS.fair }}>
            <Icon d={categoryIcon(b.b.category)} size={18} color="#fff" width={2.4} />
          </span>
          <div className="nav-alert-txt">
            <strong>{tn.within(shortDistance(Math.max(0, b.along - along)), lowerFirst(categoryLabel(b.b.category)))}</strong>
            <span>
              {desc ? <span lang={desc.lang}>{desc.text}</span> : serious ? tn.seriousObstacle : tn.minorObstacle} ·{" "}
              {t.severityOf5(Math.round(b.b.severity))}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function Remaining({ nr, along, profile }: { nr: NavRoute | null; along: number; profile: Profile }) {
  const t = useLang().t;
  if (!nr) return null;
  const left = Math.max(0, nr.length - along);
  const min = minutes(left, profile);
  const eta = new Date(Date.now() + min * 60000).toLocaleTimeString(t.locale, { hour: "2-digit", minute: "2-digit" });
  return (
    <p className="nav-stats">
      <strong>{shortDistance(left)}</strong> · {min} min · {t.nav.arriveAt(eta)}
    </p>
  );
}
