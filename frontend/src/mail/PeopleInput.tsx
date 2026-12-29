import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { mailApi, type Person } from "./api";
import { addresses } from "./starting";

/** An address box that suggests people you know and people you've emailed. */
export function PeopleInput({ label, lead, value, onChange, autoFocus, after, names }: { label: string; lead?: ReactNode; value: string; /** Who's behind an address, when it's known. */ names?: Record<string, string>; onChange: (v: string) => void; autoFocus?: boolean; after?: ReactNode }) {
  const [found, setFound] = useState<Person[]>([]);
  const [at, setAt] = useState(0);
  const [focused, setFocused] = useState(false);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const typing = value.split(/[,;\s]+/).pop() ?? "";
  useEffect(() => {
    if (!focused || typing.length < 2) { setFound([]); return; }
    let stale = false;
    const t = window.setTimeout(() => void mailApi.people(typing).then((p) => { if (!stale) { setFound(p.filter((x) => !value.toLowerCase().includes(x.addr.toLowerCase()))); setAt(0); } }).catch(() => undefined), 120);
    return () => { stale = true; window.clearTimeout(t); };
  }, [typing, focused]); // eslint-disable-line react-hooks/exhaustive-deps
  // Left alone, it says who and not where: "Priya Nair".
  const called = addresses(value).map((a) => picked[a.toLowerCase()] || names?.[a.toLowerCase()] || a);
  const byName = !focused && called.some((c) => !c.includes("@"));
  const pick = (p: Person) => {
    if (p.name) setPicked((all) => ({ ...all, [p.addr.toLowerCase()]: p.name }));
    onChange(`${value.slice(0, value.length - typing.length)}${p.addr}, `);
    setFound([]);
    input.current?.focus();
  };
  return (
    <div className="em-wrow relative">
      <span>{lead ?? label}</span>
      {byName && <span className="em-wnames" aria-hidden>{called.join(", ")}</span>}
      <input
        ref={input}
        data-named={byName || undefined}
        title={byName ? value : undefined}
        autoFocus={autoFocus}
        inputMode="email"
        autoCapitalize="none"
        autoComplete="off"
        spellCheck={false}
        role="combobox"
        aria-expanded={found.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => window.setTimeout(() => setFocused(false), 150)}
        onKeyDown={(e) => {
          if (found.length === 0) return;
          if (e.key === "Escape") { e.stopPropagation(); setFound([]); }
          else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((n) => (n + (e.key === "ArrowDown" ? 1 : found.length - 1)) % found.length); }
          else if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey) || e.key === "Tab") { e.preventDefault(); pick(found[at] ?? found[0]); }
        }}
      />
      {after}
      {found.length > 0 && (
        <div id={listId} role="listbox" aria-label="People" className="em-found promptly-scroll">
          {found.map((p, i) => (
            <button key={p.addr} type="button" role="option" aria-selected={i === at} tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)}>
              {p.name || p.addr}{p.name && <small>{p.addr}</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
