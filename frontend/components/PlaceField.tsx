"use client";
import { useEffect, useId, useRef, useState } from "react";
import type { City } from "@/lib/cities";
import { searchPlaces } from "@/lib/geocode";
import type { Place } from "@/lib/types";
import { useT } from "./LangProvider";

export default function PlaceField({
  label,
  kind,
  city,
  value,
  onChange,
  picking,
  onPick,
}: {
  label: string;
  kind: "start" | "end";
  city: City; // la ricerca resta dentro questa città
  value: Place | null;
  onChange: (p: Place | null) => void;
  picking: boolean;
  onPick: () => void;
}) {
  const t = useT();
  const id = useId();
  const [text, setText] = useState(value?.label ?? "");
  const [results, setResults] = useState<Place[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [empty, setEmpty] = useState(false); // ricerca fatta, nessun risultato
  const [status, setStatus] = useState(""); // annunciato dai lettori di schermo
  const typed = useRef(false);
  const optId = (i: number) => `${id}-opt-${i}`;

  useEffect(() => {
    setText(value?.label ?? "");
  }, [value]);

  useEffect(() => {
    if (!typed.current || text.trim().length < 3) {
      setResults([]);
      setEmpty(false);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      searchPlaces(text, city.bbox, ctrl.signal)
        .then((r) => {
          setResults(r);
          setEmpty(r.length === 0);
          setOpen(true);
          setActive(-1);
          setStatus(r.length === 0 ? t.noPlaces(city.name) : t.placesFound(r.length));
        })
        .catch(() => {});
    }, 350);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
    // t: lo stato annunciato è nella lingua attuale
  }, [text, city, t]);

  const choose = (p: Place) => {
    typed.current = false;
    onChange(p);
    setOpen(false);
    setEmpty(false);
    setStatus("");
  };

  const listOpen = open && results.length > 0;

  return (
    <div className="field">
      <span className={kind === "start" ? "dot dot-start" : "dot dot-end"} aria-hidden="true" />
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input
        id={id}
        type="text"
        role="combobox"
        aria-expanded={listOpen}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        // il lettore di schermo legge il suggerimento evidenziato mentre il focus resta nel campo
        aria-activedescendant={listOpen && active >= 0 ? optId(active) : undefined}
        autoComplete="off"
        placeholder={picking ? t.tapPoint : label}
        value={text}
        onChange={(e) => {
          typed.current = true;
          setText(e.target.value);
          if (!e.target.value) onChange(null);
        }}
        onFocus={() => results.length && setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (!results.length) return;
          if (!open) {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setOpen(true);
            }
            return;
          }
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, results.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter" && active >= 0) {
            e.preventDefault();
            choose(results[active]);
          } else if (e.key === "Escape") setOpen(false);
        }}
      />
      <button
        type="button"
        className={picking ? "pick on" : "pick"}
        aria-pressed={picking}
        aria-label={t.pickOnMap(kind)}
        onClick={onPick}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12zM12 6.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z" />
        </svg>
      </button>
      {listOpen && (
        <ul id={`${id}-list`} role="listbox" aria-label={t.placesFoundFor(kind)} className="suggest">
          {results.map((r, i) => (
            <li
              key={`${r.coords.join()}-${i}`}
              id={optId(i)}
              role="option"
              aria-selected={i === active}
              className={i === active ? "active" : ""}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(r);
              }}
            >
              {r.label}
            </li>
          ))}
        </ul>
      )}
      {open && empty && <div className="suggest suggest-empty">{t.noPlaces(city.name)}</div>}
      <span role="status" className="sr-only">
        {status}
      </span>
    </div>
  );
}
