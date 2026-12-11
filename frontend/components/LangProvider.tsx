"use client";
// Interface language for the whole app. Italian on the first render (same page on the server and in
// the browser), then the choice from the address (?lang=en) or from the last visit (localStorage).
// The choice is kept in both, and <html lang>, the page title and description follow it.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { DEFAULT_LANG, DICT, LANG_PARAM, LANG_STORAGE, asLang, setCurrentLang } from "@/lib/i18n";
import type { Dict, Lang } from "@/lib/i18n";

interface LangState {
  lang: Lang;
  t: Dict;
  setLang: (l: Lang) => void;
}

const LangContext = createContext<LangState>({ lang: DEFAULT_LANG, t: DICT[DEFAULT_LANG], setLang: () => {} });

export function useLang() {
  return useContext(LangContext);
}

export function useT() {
  return useContext(LangContext).t;
}

function storedLang(): Lang | undefined {
  try {
    return asLang(window.localStorage.getItem(LANG_STORAGE));
  } catch {
    return undefined; // storage blocked (e.g. some private modes)
  }
}

function browserLang(): Lang {
  const first = navigator.languages?.[0] ?? navigator.language ?? "";
  return /^it\b/i.test(first) ? "it" : "en";
}

export function LangProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>(DEFAULT_LANG);

  const setLang = useCallback((l: Lang) => {
    setCurrentLang(l); // before the re-render: plain modules read it while rendering
    setLangState(l);
    try {
      window.localStorage.setItem(LANG_STORAGE, l);
    } catch {}
    const u = new URL(window.location.href);
    if (u.searchParams.get(LANG_PARAM) === l) return;
    u.searchParams.set(LANG_PARAM, l);
    window.history.replaceState(null, "", u);
  }, []);

  // read after the first render, like ?citta=: the address wins over the last visit, and with neither the
  // browser's language decides (Italian only for an Italian browser), as on the landing (public/landing/js/i18n.js)
  useEffect(() => {
    const l = asLang(new URLSearchParams(window.location.search).get(LANG_PARAM)) ?? storedLang() ?? browserLang();
    if (l && l !== DEFAULT_LANG) {
      setCurrentLang(l);
      setLangState(l);
    }
  }, []);

  useEffect(() => {
    const t = DICT[lang];
    const apply = () => {
      if (document.documentElement.lang !== lang) document.documentElement.lang = lang;
      if (document.title !== t.meta.title) document.title = t.meta.title;
      const d = document.querySelector('meta[name="description"]');
      if (d && d.getAttribute("content") !== t.meta.description) d.setAttribute("content", t.meta.description);
    };
    apply();
    // Next writes the metadata of layout.tsx (in Italian) into <head> after hydration too: write it back
    const obs = new MutationObserver(apply);
    obs.observe(document.head, { subtree: true, childList: true, characterData: true, attributes: true });
    return () => obs.disconnect();
  }, [lang]);

  const value = useMemo(() => ({ lang, t: DICT[lang], setLang }), [lang, setLang]);
  return <LangContext.Provider value={value}>{children}</LangContext.Provider>;
}
