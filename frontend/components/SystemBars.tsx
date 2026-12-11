"use client";
// Alcuni telefoni Android (visto su Samsung, con l'app installata) disegnano la pagina anche sotto la barra di
// stato e sotto i tasti di sistema senza dire quanto spazio occupano: env(safe-area-inset-*) resta a 0 e la
// pagina è alta quanto tutto lo schermo. In quel caso riserva lo spazio che le barre hanno di solito
// (--safe-top e --safe-bottom in globals.css), così banner, pulsanti e pannelli non finiscono coperti.
// Anche la modalità dispositivo dei DevTools con un telefono Android ha la pagina alta quanto lo schermo:
// lì si vede lo stesso spazio riservato.
import { useEffect } from "react";

const STATUS_BAR = 28; // px: la barra di stato è alta 24-28 px sulla maggior parte dei telefoni
const NAV_BAR = 48; // px: la barra con i tre tasti; quella dei gesti è più bassa

export default function SystemBars() {
  useEffect(() => {
    if (!/Android/i.test(navigator.userAgent)) return;
    const root = document.documentElement;
    // lo spazio che il browser dichiara (0 se non lo dice)
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;" +
      "padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)";
    document.body.appendChild(probe);
    const set = (name: string, px: number | null) =>
      px === null ? root.style.removeProperty(name) : root.style.setProperty(name, `${px}px`);
    let width = -1;
    let underBars = false;
    const update = () => {
      const fullScreen = innerHeight > innerWidth && innerHeight >= screen.height - 2;
      // la tastiera cambia solo l'altezza e le barre restano dove sono: si ricontrolla quando cambia la larghezza
      if (innerWidth !== width) {
        width = innerWidth;
        underBars = fullScreen;
      }
      const declared = getComputedStyle(probe);
      set("--safe-top", underBars && parseFloat(declared.paddingTop) < 1 ? STATUS_BAR : null);
      // se la tastiera accorcia la pagina, i tasti di sistema restano sotto la tastiera: lo spazio in basso non serve
      set("--safe-bottom", underBars && fullScreen && parseFloat(declared.paddingBottom) < 1 ? NAV_BAR : null);
    };
    update();
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("resize", update);
      probe.remove();
      set("--safe-top", null);
      set("--safe-bottom", null);
    };
  }, []);
  return null;
}
