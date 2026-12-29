import { ArrowRight, Check, Delete } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { Frac } from "./frac";
import { mixed } from "./frac";
import type { Draft } from "./answers";
import { tick } from "./sound";

/*
 * Typing a number: large keys of our own (so no keyboard slides over the
 * question on a phone) and the real keyboard on a computer. The boxes are
 * ordinary fields, so a screen reader reads and fills them as such.
 */

export type NumberDraft = Pick<Draft, "text" | "whole" | "top" | "bottom">;
export type PadKind = "number" | "fraction" | "mixed";
type Box = "text" | "whole" | "top" | "bottom";

const SAID: Record<Box, string> = { text: "Your answer", whole: "Whole number", top: "Top number", bottom: "Bottom number" };
const finePointer = () => typeof window !== "undefined" && window.matchMedia?.("(pointer: fine)").matches === true;

/** A fraction as it is written on paper. */
export function Fr({ top, bottom, label }: { top: string | number; bottom: string | number; label?: string }) {
  return (
    <span className="sf-fr" role="img" aria-label={label ?? `${top} over ${bottom}`}>
      <b>{top}</b>
      <b>{bottom}</b>
    </span>
  );
}

/** An exact number: 3, a fraction, or a whole number and a fraction. */
export function Num({ value, as = "top" }: { value: Frac; as?: "top" | "mixed" }) {
  if (value.d === 1) return <span>{value.n < 0 ? `−${-value.n}` : value.n}</span>;
  const m = mixed(value);
  if (as === "top" || !m.whole)
    return (
      <span className="inline-flex items-center gap-1">
        {m.neg && "−"}
        <Fr top={Math.abs(value.n)} bottom={value.d} />
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1">
      {m.neg && "−"}
      {m.whole}
      <Fr top={m.top} bottom={m.bottom} />
    </span>
  );
}

export function NumberEntry({
  kind,
  unit,
  value,
  onChange,
  onCheck,
  locked,
  sending,
  right,
  before,
}: {
  kind: PadKind;
  unit?: string;
  value: NumberDraft;
  onChange: (v: NumberDraft) => void;
  onCheck: () => void;
  /** Nothing more to type. */
  locked: boolean;
  sending?: boolean;
  /** It was right: the boxes say so. */
  right?: boolean;
  /** What stands before the boxes: "1/2 + 1/3 =". */
  before?: React.ReactNode;
}) {
  const boxes: Box[] = kind === "number" ? ["text"] : kind === "mixed" ? ["whole", "top", "bottom"] : ["top", "bottom"];
  const [cur, setCur] = useState<Box>(boxes[0]);
  const refs = useRef<Partial<Record<Box, HTMLInputElement | null>>>({});
  const at = boxes.includes(cur) ? cur : boxes[0];

  useEffect(() => {
    if (!locked && finePointer()) refs.current[boxes[0]]?.focus({ preventScroll: true });
    // Once, when there is something to type again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked, kind]);

  const go = (b: Box) => {
    setCur(b);
    if (finePointer()) refs.current[b]?.focus({ preventScroll: true });
  };
  const set = (b: Box, raw: string) => {
    const clean = b === "text" ? raw.slice(0, 40) : raw.replace(/[^\d]/g, "").slice(0, 4);
    onChange({ ...value, [b]: clean });
  };
  const next = boxes[boxes.indexOf(at) + 1] as Box | undefined;
  /** The tick goes on to the next empty box first, then checks. */
  const forward = next && value[at] !== "" && value[next] === "" ? next : null;
  const typed = boxes.some((b) => value[b] !== "");
  const check = () => (forward ? go(forward) : typed && onCheck());

  const key = (k: string) => {
    if (locked) return;
    tick({});
    if (k === "back") {
      if (value[at] === "" && boxes.indexOf(at) > 0) return go(boxes[boxes.indexOf(at) - 1]);
      return set(at, value[at].slice(0, -1));
    }
    if (k === "−") return onChange({ ...value, text: value.text.startsWith("-") ? value.text.slice(1) : `-${value.text}` });
    if (k === "." && /[.,]/.test(value.text)) return;
    set(at, value[at] + k);
  };
  const onKeyDown = (e: React.KeyboardEvent, b: Box) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      return check();
    }
    if (b === "text") return;
    const i = boxes.indexOf(b);
    if (e.key === "/" || (e.key === " " && b === "whole")) {
      e.preventDefault();
      if (boxes[i + 1]) go(boxes[i + 1]);
    } else if (e.key === "ArrowDown" && b === "top") go("bottom");
    else if (e.key === "ArrowUp" && b === "bottom") go("top");
    else if (e.key === "Backspace" && value[b] === "" && i > 0) {
      e.preventDefault();
      go(boxes[i - 1]);
    }
  };

  const box = (b: Box) => (
    <input
      ref={(el) => {
        refs.current[b] = el;
      }}
      className="sn-box"
      data-small={b === "text" ? undefined : ""}
      data-yes={right ? "" : undefined}
      style={b === "text" ? { width: `${Math.max(4, Math.min(12, value.text.length + 2))}ch` } : { borderColor: !locked && at === b ? "var(--ring)" : undefined }}
      // Our own keys below; the phone's keyboard stays away.
      inputMode={finePointer() ? "text" : "none"}
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      aria-label={SAID[b] + (b === "text" && unit ? `, in ${unit}` : "")}
      value={value[b]}
      readOnly={locked}
      onFocus={() => setCur(b)}
      onChange={(e) => set(b, e.target.value)}
      onKeyDown={(e) => onKeyDown(e, b)}
      data-testid={`study-${b}`}
    />
  );
  const money = unit && ["$", "£", "€"].includes(unit);
  const press = (k: string, label: React.ReactNode, said?: string) => (
    <button key={k} type="button" tabIndex={-1} aria-label={said} onPointerDown={(e) => e.preventDefault()} onClick={() => key(k)}>
      {label}
    </button>
  );
  const back = press("back", <Delete className="h-5 w-5" aria-hidden />, "Rub out");
  const done = (
    <button key="go" type="button" className="go" aria-label={forward ? `On to the ${SAID[forward].toLowerCase()}` : "Check"} data-testid="study-check" disabled={!typed || sending} onPointerDown={(e) => e.preventDefault()} onClick={check}>
      {sending ? <span className="ui-spin" /> : forward ? <ArrowRight className="h-6 w-6" aria-hidden /> : <Check className="h-6 w-6" strokeWidth={2.6} aria-hidden />}
    </button>
  );
  return (
    <div>
      <div className="flex flex-wrap items-center justify-center gap-3 py-4 text-[28px] font-semibold">
        {before}
        {kind === "number" ? (
          <>
            {money && <span>{unit}</span>}
            {box("text")}
            {unit && !money && <span className="text-[22px]">{unit}</span>}
          </>
        ) : (
          <>
            {kind === "mixed" && box("whole")}
            <span className="sn-over">
              {box("top")}
              <hr aria-hidden />
              {box("bottom")}
            </span>
          </>
        )}
      </div>
      {!locked &&
        (kind === "number" ? (
          <div className="sn-pad" role="group" aria-label="Number keys">
            {["1", "2", "3"].map((n) => press(n, n))}
            {back}
            {["4", "5", "6"].map((n) => press(n, n))}
            {press("−", "−", "Minus")}
            {["7", "8", "9"].map((n) => press(n, n))}
            {press(".", ".", "Point")}
            <span className="col-span-3 grid">{press("0", "0")}</span>
            {done}
          </div>
        ) : (
          <div className="sn-pad" data-flat role="group" aria-label="Number keys">
            {["1", "2", "3", "4", "5"].map((n) => press(n, n))}
            {back}
            {["6", "7", "8", "9", "0"].map((n) => press(n, n))}
            {done}
          </div>
        ))}
    </div>
  );
}
