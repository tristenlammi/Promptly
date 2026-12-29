import { Check, Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/utils/cn";

import { fmtEnergy } from "./lib";
import type { Settings } from "./types";

const calm = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** A number that rolls to its new value. */
export function Roll({ value, write = (n) => Math.round(n).toLocaleString() }: { value: number; write?: (n: number) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    if (start === value) return;
    if (calm() || document.hidden) {
      from.current = value;
      setShown(value);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / 520);
      const v = start + (value - start) * (1 - (1 - k) ** 3);
      from.current = v;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(tick);
      else from.current = value;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return (
    <>
      <span aria-hidden>{write(shown)}</span>
      <span className="sr-only">{write(value)}</span>
    </>
  );
}

/** "About" stands in front of every number nobody measured. */
export function Kcal({ kcal, guess, s, unit }: { kcal: number; guess?: boolean; s: Settings; unit?: boolean }) {
  const n = guess ? Math.round(kcal / 10) * 10 : kcal;
  return (
    <span className="mc-kcal">
      {guess && <small>about </small>}
      {fmtEnergy(n, s)}
      {unit && ` ${unitWord(s)}`}
    </span>
  );
}

export const unitWord = (s: Settings) => (s.energy_unit === "kJ" ? "kilojoules" : "calories");

export function Amount({ value, onLess, onMore, name, disabled }: { value: ReactNode; onLess: () => void; onMore: () => void; name: string; disabled?: boolean }) {
  return (
    <span className="mc-amount">
      <button type="button" aria-label={`Less ${name}`} disabled={disabled} onClick={onLess}>
        <Minus className="h-4 w-4" />
      </button>
      <b aria-live="polite">{value}</b>
      <button type="button" aria-label={`More ${name}`} disabled={disabled} onClick={onMore}>
        <Plus className="h-4 w-4" />
      </button>
    </span>
  );
}

/** The round plus. Dashed while it only offers something. */
export function PlusRound({ label, onClick, dashed, done, busy, className }: { label: string; onClick: () => void; dashed?: boolean; done?: boolean; busy?: boolean; className?: string }) {
  return (
    <button type="button" className={cn("mc-plus", className)} data-dashed={dashed || undefined} data-done={done || undefined} aria-label={label} disabled={busy} onClick={(e) => (e.stopPropagation(), onClick())}>
      <span>{busy ? <i className="ui-spin" /> : done ? <Check className="h-[18px] w-[18px]" /> : <Plus className="h-[18px] w-[18px]" />}</span>
    </button>
  );
}

const SIZES: [number, string, string][] = [
  [0.5, "½", "Half"],
  [1, "1", "One"],
  [1.5, "1½", "One and a half"],
  [2, "2", "Two"],
];

export function Sizes({ value, onChange, label }: { value: number; onChange: (n: number) => void; label: string }) {
  return (
    <span className="mc-sizes" role="group" aria-label={label}>
      {SIZES.map(([n, short, long]) => (
        <button key={n} type="button" aria-label={long} aria-pressed={Math.abs(value - n) < 0.01} onClick={() => onChange(n)}>
          {short}
        </button>
      ))}
    </span>
  );
}

export function MacroDots({ n }: { n: { protein: number; carbs: number; fat: number } }) {
  return (
    <span className="mc-dots">
      {(["protein", "carbs", "fat"] as const).map((k) => (
        <span key={k}>
          <i data-m={k} />
          {Math.round(n[k])} g {k}
        </span>
      ))}
    </span>
  );
}
