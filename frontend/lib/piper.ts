// Voce sintetizzata dentro il browser, per i dispositivi senza una voce di sistema nella lingua scelta
// (es. Windows in italiano senza voci inglesi: la guida in inglese avrebbe l'accento italiano).
// Usa Piper (modelli con licenza MIT) eseguito con ONNX Runtime in WebAssembly:
// - la libreria si carica solo quando serve (import dinamico, fuori dal pacchetto principale);
// - il modello si scarica una volta, solo se chi usa l'app lo chiede, e resta nel browser (OPFS);
// - gli annunci si sintetizzano e si suonano in ordine, come la coda di speechSynthesis.
import type { TtsSession } from "@mintplex-labs/piper-tts-web";

export type PiperState = "idle" | "loading" | "ready" | "error";

let session: TtsSession | null = null;
let sessionVoice = "";
let state: PiperState = "idle";
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

const setState = (s: PiperState) => {
  state = s;
  listeners.forEach((fn) => fn());
};

export const piperState = () => state;
export const piperReady = (voiceId: string) => state === "ready" && sessionVoice === voiceId;

export function onPiperChange(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const supported = () =>
  typeof window !== "undefined" && typeof WebAssembly !== "undefined" && !!navigator.storage?.getDirectory;

// Modello già scaricato in una visita precedente: si può usare senza chiedere di nuovo
export async function piperStored(voiceId: string): Promise<boolean> {
  if (!supported()) return false;
  try {
    const tts = await import("@mintplex-labs/piper-tts-web");
    return (await tts.stored()).includes(voiceId);
  } catch {
    return false;
  }
}

// Prepara la voce: scarica il modello se manca (onProgress: 0..1) e avvia il motore
export function piperLoad(voiceId: string, onProgress?: (p: number) => void): Promise<void> {
  if (!supported()) return Promise.reject(new Error("unsupported"));
  if (piperReady(voiceId)) return Promise.resolve();
  if (loading && sessionVoice === voiceId) return loading;
  sessionVoice = voiceId;
  setState("loading");
  loading = (async () => {
    const tts = await import("@mintplex-labs/piper-tts-web");
    // la libreria tiene una sola sessione: se un tentativo è fallito, o la voce è un'altra, si riparte
    tts.TtsSession._instance = null;
    try {
      session = await tts.TtsSession.create({
        voiceId,
        progress: (p) => {
          if (p.url.endsWith(".onnx") && p.total > 0) onProgress?.(Math.min(1, p.loaded / p.total));
        },
      });
      setState("ready");
    } catch (err) {
      tts.TtsSession._instance = null;
      session = null;
      setState("error");
      throw err;
    } finally {
      loading = null;
    }
  })();
  return loading;
}

// --- riproduzione: un solo elemento audio, sbloccato dal primo tocco (Safari su iPhone lo richiede)

let audio: HTMLAudioElement | null = null;
let queue: Promise<void> = Promise.resolve();
let generation = 0;

// WAV muto di pochi campioni: suonato dentro un clic, autorizza l'elemento per il resto della guida
const SILENT_WAV =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";

export function unlockAudio() {
  if (typeof window === "undefined") return;
  audio ??= new Audio();
  audio.src = SILENT_WAV;
  audio.play().catch(() => {});
}

function play(wav: Blob, gen: number): Promise<void> {
  return new Promise((resolve) => {
    if (gen !== generation) return resolve();
    audio ??= new Audio();
    const a = audio;
    const url = URL.createObjectURL(wav);
    const done = () => {
      a.removeEventListener("ended", done);
      a.removeEventListener("error", done);
      a.removeEventListener("pause", done);
      URL.revokeObjectURL(url);
      resolve();
    };
    a.addEventListener("ended", done);
    a.addEventListener("error", done);
    a.addEventListener("pause", done);
    a.src = url;
    a.play().catch(done);
  });
}

export function piperSpeak(text: string, interrupt = false) {
  const s = session;
  if (!s || state !== "ready") return;
  if (interrupt) piperStop();
  const gen = generation;
  queue = queue
    .then(async () => {
      if (gen !== generation) return;
      const wav = await s.predict(text);
      await play(wav, gen);
    })
    .catch(() => {});
}

export function piperStop() {
  generation++;
  queue = Promise.resolve();
  audio?.pause();
}
