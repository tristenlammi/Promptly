import { Delete, Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";

import { barFor, fromUnit, loadEquipment, platesPerSide, toUnit } from "./science";
import type { Exercise, Settings } from "./types";

/** A number whose digits roll to the new one, up when it grows. */
export function Rolling({ value }: { value: string }) {
  const was = useRef(value);
  const turn = useRef({ n: 0, up: true });
  if (was.current !== value) {
    turn.current = { n: turn.current.n + 1, up: (parseFloat(value.replace(":", ".")) || 0) >= (parseFloat(was.current.replace(":", ".")) || 0) };
    was.current = value;
  }
  const { n, up } = turn.current;
  return (
    <b className="wk-roll" data-long={value.length > 5 || undefined}>
      {n === 0 ? value : <span key={n} data-up={up || undefined}>{value}</span>}
    </b>
  );
}

/** One big number between a minus and a plus. A tap on the number types it;
 *  holding a button goes on. */
export function Dial({ value, unit, names, onStep, onType }: { value: string; unit: string; names: [less: string, more: string, type: string]; onStep: (dir: 1 | -1) => void; onType: () => void }) {
  const step = useRef(onStep);
  step.current = onStep;
  const timer = useRef<number>();
  const stop = () => window.clearTimeout(timer.current);
  useEffect(() => stop, []);
  const press = (dir: 1 | -1) => ({
    onPointerDown: (e: PointerEvent) => {
      if (e.button) return;
      stop();
      step.current(dir);
      const again = (ms: number) => (timer.current = window.setTimeout(() => (step.current(dir), again(110)), ms));
      again(420);
    },
    onPointerUp: stop,
    onPointerLeave: stop,
    onPointerCancel: stop,
    // From the keyboard there is no pointer.
    onClick: (e: { detail: number }) => void (e.detail === 0 && step.current(dir)),
    onContextMenu: (e: { preventDefault: () => void }) => e.preventDefault(),
  });
  return (
    <div className="wk-dial">
      <button type="button" className="wk-turn" aria-label={names[0]} {...press(-1)}>
        <Minus />
      </button>
      <button type="button" className="wk-val" aria-label={`${value} ${unit}. ${names[2]}`} onClick={onType}>
        <Rolling value={value} />
        <small>{unit}</small>
      </button>
      <button type="button" className="wk-turn" aria-label={names[1]} {...press(1)}>
        <Plus />
      </button>
    </div>
  );
}

export interface Typing {
  what: "kg" | "reps" | "seconds" | "minutes" | "km" | "meters";
  value: number | null;
}

/** Type the number. For a barbell it draws what goes on it. */
export function Keypad({ typing, unit, ex, s, onClose, onSet }: { typing: Typing | null; unit: string; ex: Exercise; s: Settings; onClose: () => void; onSet: (v: number) => void }) {
  const [text, setText] = useState("");
  const what = typing?.what;
  useEffect(() => setText(""), [typing]);
  const whole = what === "reps" || what === "seconds" || what === "meters";
  const eq = loadEquipment(ex, s);
  const bar = what === "kg" && ex.log === "weight_reps" && ["barbell", "ez_bar", "trap_bar", "rack"].includes(eq) ? barFor(eq === "rack" ? "barbell" : eq, s) : null;
  const shown = text === "" ? typing?.value ?? null : parseFloat(text) || 0;
  const add = (k: string) =>
    setText((t) => {
      if (k === "<") return t.slice(0, -1);
      if (k === "." && (whole || t.includes("."))) return t;
      return t.length < 6 ? (t === "" && k === "." ? "0." : t + k) : t;
    });
  const done = () => {
    if (text !== "" && Number.isFinite(parseFloat(text))) onSet(parseFloat(text));
    onClose();
  };
  return (
    <Dialog open={!!typing} onClose={onClose} label="Type a number" size="sm" footer={<Button variant="primary" size="lg" block onClick={done}>Done</Button>}>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        role="group"
        aria-label="Type a number"
        data-autofocus
        tabIndex={-1}
        className="outline-none"
        onKeyDown={(e) => {
          if (/^[0-9]$/.test(e.key)) add(e.key);
          else if (e.key === "." || e.key === ",") add(".");
          else if (e.key === "Backspace") add("<");
          else if (e.key === "Enter") done();
          else return;
          e.preventDefault();
        }}
      >
        {bar !== null && <Plates kg={shown === null ? bar : fromUnit(shown, s)} bar={bar} s={s} />}
        <p className="wk-typed" aria-live="polite">
          {text === "" ? shown ?? 0 : text}
          <small>{unit}</small>
        </p>
        <div className="wk-keys">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "<"].map((k) => (
            <button key={k} type="button" aria-label={k === "<" ? "Delete" : k === "." ? "Point" : k} disabled={k === "." && whole} onClick={() => add(k)}>
              {k === "<" ? <Delete className="h-6 w-6" /> : k}
            </button>
          ))}
        </div>
      </div>
    </Dialog>
  );
}

/** What goes on each side of the bar, drawn and said. */
export function Plates({ kg, bar, s }: { kg: number; bar: number; s: Settings }) {
  const { perSide, remainder } = platesPerSide(kg, s, bar);
  const say = (x: number) => String(toUnit(x, s));
  const top = Math.max(20, ...(s.plates ?? []).map((p) => p.kg));
  if (kg < bar - 1e-6)
    return (
      <div className="wk-bar-box">
        <p className="ui-small">
          The bar alone is {say(bar)} {s.units}
        </p>
      </div>
    );
  return (
    <div className="wk-bar-box">
      <div className="wk-bar" aria-hidden>
        <i className="wk-rod" />
        <i className="wk-stop" />
        {perSide.slice(0, 8).map((p, i) => (
          <span key={`${i}:${p}`} style={{ height: 32 + (p / top) * 50, animationDelay: `${i * 40}ms` }}>
            {say(p)}
          </span>
        ))}
        <i className="wk-end" />
      </div>
      <p className="ui-small">
        {perSide.length ? `Each side: ${perSide.map(say).join(" + ")}` : "Just the bar"}
        {remainder > 0.01 && ` (${say(remainder)} ${s.units} short with your plates)`}
      </p>
    </div>
  );
}
