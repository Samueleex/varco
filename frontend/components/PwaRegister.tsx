"use client";
// Registra il service worker della PWA (public/sw.js). Alla prima visita script e stili arrivano prima
// che il service worker controlli la pagina: gli passa l'elenco di quello che è già stato caricato,
// così ne tiene una copia e l'app si apre anche senza rete. La landing fa lo stesso in landing/js/main.js.
import { useEffect } from "react";

export default function PwaRegister() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const register = () => {
      navigator.serviceWorker
        .register("/sw.js", { scope: "/", updateViaCache: "none" })
        .then(() => navigator.serviceWorker.ready)
        .then((reg) => {
          const urls = performance.getEntriesByType("resource").map((e) => e.name);
          reg.active?.postMessage({ type: "CACHE_URLS", urls });
        })
        .catch(() => {}); // senza service worker l'app funziona come prima, solo non offline
    };
    if (document.readyState === "complete") {
      register();
      return;
    }
    window.addEventListener("load", register, { once: true });
    return () => window.removeEventListener("load", register);
  }, []);
  return null;
}
