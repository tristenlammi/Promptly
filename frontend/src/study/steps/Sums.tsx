import { Minus, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";


import { IconButton } from "@/components/shared/IconButton";

import { isReady } from "./answers";
import { Fr, Num, NumberEntry, type NumberDraft } from "./Digits";
import { add, decimal, exact, fits, frac, isDecimalStep, num, put, said, sub, times, typed, type Frac } from "./frac";
import { Ask, CheckButton, type StepProps } from "./parts";
import { tick } from "./sound";

/* School maths: typing a number, fraction bars, a number line. */

const wasText = (a: Record<string, unknown> | undefined) => (typeof a?.text === "string" ? a.text : "");

/** The right answer, back in the boxes. */
function filled(answer: string): NumberDraft {
  const m = /^(?:(\d+)\s+)?(-?\d+)\/(\d+)/.exec(answer);
  return { text: answer.replace(/^[$£€]/, ""), whole: m?.[1] ?? "", top: m ? m[2] : (/^-?\d+/.exec(answer)?.[0] ?? ""), bottom: m?.[3] ?? "" };
}

function YouSaid({ children }: { children: ReactNode }) {
  return <p className="flex flex-wrap items-center justify-center gap-x-1.5 pb-1 pt-4 text-[15px] text-[var(--text-muted)]">You said {children}</p>;
}

// ----------------------------------------------------------------- a number

export function NumberStep({ step, draft, setDraft, locked, sending, onCheck, missed }: StepProps<"number">) {
  const p = step.public;
  const r = step.reveal;
  const right = step.grade?.outcome === "correct";
  const unit = p.unit;
  // "3 kg" is answer and unit in one: the unit stands beside the box already.
  const bare = r ? (unit ? r.answer.replace(unit, "").trim() : r.answer) : "";
  return (
    <>
      <Ask text={p.question_md} />
      <NumberEntry kind={p.pad} unit={unit} value={r && !right ? filled(bare) : draft} onChange={(v) => setDraft({ ...draft, ...v })} onCheck={() => onCheck()} locked={locked} sending={sending} right={!!r} />
      {missed && !r && <YouSaid>{wasText(missed.answer)}</YouSaid>}
    </>
  );
}

// ------------------------------------------------------------ fraction bars

/** One bar: how much of it is filled, and where it is cut. All bars of a step
 *  share a scale, so longer is more. */
function Bar({ value, cuts, scale, tone, parts, label }: { value: Frac; cuts: number; scale: number; tone: string; parts?: { value: Frac; tone: string }[]; label: string }) {
  const n = cuts * scale;
  const fills = parts ?? [{ value, tone }];
  let from = 0;
  return (
    <div className="sf-bar" role="img" aria-label={label}>
      {fills.map((f, i) => {
        const left = from;
        from += num(f.value);
        return <span key={i} className="sf-fill" style={{ left: `${(left / scale) * 100}%`, width: `${(num(f.value) / scale) * 100}%`, background: f.tone }} />;
      })}
      {Array.from({ length: Math.max(0, n - 1) }, (_, i) => (
        <span key={i} className="sf-cut" style={{ left: `${((i + 1) / n) * 100}%`, ...((i + 1) % cuts === 0 ? { width: 3, marginLeft: -1.5, background: "var(--text)" } : {}) }} />
      ))}
    </div>
  );
}

function Stepper({ list, value, onChange, words, disabled }: { list: number[]; value: number; onChange: (n: number) => void; words: (n: number) => string; disabled?: boolean }) {
  const i = list.indexOf(value);
  return (
    <div className="sf-step" role="group" aria-label="How many pieces">
      <IconButton label="Fewer pieces" icon={Minus} disabled={disabled || i <= 0} onClick={() => onChange(list[i - 1])} />
      <span aria-live="polite">{words(value)}</span>
      <IconButton label="More pieces" icon={Plus} disabled={disabled || i >= list.length - 1} onClick={() => onChange(list[i + 1])} />
    </div>
  );
}

export function BarsStep(props: StepProps<"bars">) {
  return props.step.public.mode === "shade" ? <ShadeStep {...props} /> : <TwoBarsStep {...props} />;
}

function TwoBarsStep({ step, draft, setDraft, locked, sending, onCheck, missed }: StepProps<"bars">) {
  const p = step.public;
  const r = step.reveal;
  const [a, b] = (p.bars ?? []).map((x) => ({ top: x.top, bottom: x.bottom, value: frac(x.top, x.bottom) }));
  const pieces = draft.pieces ?? 1;
  const list = useMemo(() => [1, ...p.pieces.filter((n) => n > 1)], [p.pieces]);
  const answer = r ? exact(r.value) : null;
  const was = missed && !r ? typed(wasText(missed.answer)) : null;
  const wasOk = was && was.n > 0 && num(was) <= 3 && was.d <= 24;
  const scale = Math.max(1, Math.ceil(Math.max(num(a.value), num(b.value), answer ? num(answer) : 0, wasOk ? num(was) : 0)));
  const cutInto = r?.together ?? pieces;
  const bothFit = pieces > 1 && fits(a.value, pieces) && fits(b.value, pieces);

  const cut = (n: number) => {
    tick({});
    setDraft({ ...draft, pieces: n });
  };
  const row = (x: typeof a, tone: string, key: string) => {
    const cuts = cutInto > 1 ? cutInto : x.bottom;
    const fit = cutInto > 1 && fits(x.value, cutInto);
    const now = fit ? { top: (x.value.n * cutInto) / x.value.d, bottom: cutInto } : x;
    return (
      <div className="sf-row" key={key} data-fits={fit ? "" : undefined}>
        <Fr top={now.top} bottom={now.bottom} />
        <Bar value={x.value} cuts={cuts} scale={scale} tone={tone} label={`${x.top} over ${x.bottom} of a bar, cut into ${cuts} pieces${cutInto > 1 && !fit ? ". The colour ends between two cuts" : ""}`} />
      </div>
    );
  };
  return (
    <>
      <Ask text={p.question_md} />
      <div className="sf-rows">
        {row(a, "var(--st-one)", "a")}
        {row(b, "var(--st-two)", "b")}
        {wasOk && (
          <div className="sf-row study-in">
            <Num value={was} />
            <Bar value={was} cuts={was.d} scale={scale} tone="var(--st-try)" label={`You said ${said(was)}`} />
          </div>
        )}
        {answer && (
          <div className="sf-row study-in" data-fits="">
            <Num value={answer} />
            <Bar
              value={answer}
              cuts={cutInto > 1 ? cutInto : answer.d}
              scale={scale}
              tone="var(--accent)"
              parts={p.mode === "add" ? [{ value: a.value, tone: "var(--st-one)" }, { value: b.value, tone: "var(--st-two)" }] : [{ value: answer, tone: "var(--st-one)" }]}
              label={`Together that is ${said(answer)}`}
            />
          </div>
        )}
      </div>
      {!r && (
        <div className="mt-3 flex justify-center">
          <Stepper list={list} value={pieces} onChange={cut} disabled={locked} words={(n) => (n === 1 ? "Cut them again" : `Both in ${n} pieces`)} />
        </div>
      )}
      <p className="sr-only" aria-live="polite">
        {bothFit ? "Now both bars end exactly on a cut." : ""}
      </p>
      <NumberEntry
        kind="fraction"
        value={r && step.grade?.outcome !== "correct" ? filled(r.answer) : draft}
        onChange={(v) => setDraft({ ...draft, ...v })}
        onCheck={() => onCheck()}
        locked={locked}
        sending={sending}
        right={!!r}
        before={
          <>
            <Fr top={a.top} bottom={a.bottom} />
            <span aria-hidden>{p.mode === "add" ? "+" : "−"}</span>
            <Fr top={b.top} bottom={b.bottom} />
            <span aria-hidden>=</span>
          </>
        }
      />
    </>
  );
}

function ShadeStep({ step, draft, setDraft, locked, sending, onCheck, missed }: StepProps<"bars">) {
  const p = step.public;
  const r = step.reveal;
  const right = step.grade?.outcome === "correct";
  const list = useMemo(() => [1, ...p.pieces.filter((n) => n > 1)], [p.pieces]);
  const want = r ? exact(r.value) : null;
  const pieces = want && !right ? want.d : (draft.pieces ?? 1);
  const shaded = want && !right ? Array.from({ length: want.n }, (_, i) => i) : draft.shaded;
  const paint = useRef<boolean | null>(null);
  const latest = useRef(draft);
  latest.current = draft;

  const set = (i: number, on: boolean) => {
    const d = latest.current;
    if (d.shaded.includes(i) === on) return;
    const next = { ...d, shaded: on ? [...d.shaded, i] : d.shaded.filter((x) => x !== i) };
    latest.current = next;
    setDraft(next);
  };
  const under = (e: React.PointerEvent) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-piece]");
    return el ? Number(el.dataset.piece) : null;
  };
  const cut = (n: number) => {
    tick({});
    setDraft({ ...draft, pieces: n, shaded: [] });
  };
  const box = useRef<HTMLDivElement>(null);
  const keys = (e: React.KeyboardEvent, i: number) => {
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: pieces - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    box.current?.querySelector<HTMLElement>(`[data-piece="${Math.max(0, Math.min(pieces - 1, to))}"]`)?.focus();
  };
  return (
    <>
      <Ask text={p.question_md} how={r ? undefined : pieces === 1 ? "Cut the bar into equal pieces, then shade some." : "Tap the pieces to shade them, or draw across them."} />
      <div
        ref={box}
        key={pieces}
        className="sf-pieces"
        data-new={pieces > 1 && !r ? "" : undefined}
        role="group"
        aria-label={`A bar in ${pieces} equal ${pieces === 1 ? "piece" : "pieces"}`}
        onPointerDown={(e) => {
          if (locked || pieces === 1) return;
          const i = under(e);
          if (i === null) return;
          paint.current = !latest.current.shaded.includes(i);
          set(i, paint.current);
          tick(e);
        }}
        onPointerMove={(e) => {
          if (paint.current === null || locked) return;
          const i = under(e);
          if (i === null || latest.current.shaded.includes(i) === paint.current) return;
          set(i, paint.current);
          tick(e);
        }}
        onPointerUp={() => (paint.current = null)}
        onPointerCancel={() => (paint.current = null)}
        onPointerLeave={() => (paint.current = null)}
      >
        {Array.from({ length: pieces }, (_, i) =>
          locked || pieces === 1 ? (
            <span key={i} className="sf-piece" data-on={shaded.includes(i) ? "" : undefined} />
          ) : (
            <button
              key={i}
              type="button"
              className="sf-piece"
              data-piece={i}
              tabIndex={i === 0 ? 0 : -1}
              aria-pressed={shaded.includes(i)}
              aria-label={`Piece ${i + 1} of ${pieces}`}
              onKeyDown={(e) => keys(e, i)}
              // The pointer has painted it already; this is for the keyboard and screen readers.
              onClick={(e) => e.detail === 0 && set(i, !shaded.includes(i))}
            />
          )
        )}
      </div>
      <p className="mt-3 min-h-[24px] text-center font-semibold tabular-nums" aria-live="polite">
        {pieces > 1 && `${shaded.length} of ${pieces} shaded`}
      </p>
      {!r && (
        <div className="mt-2 flex justify-center">
          <Stepper list={list} value={pieces} onChange={cut} disabled={locked} words={(n) => (n === 1 ? "One whole bar" : `${n} pieces`)} />
        </div>
      )}
      {missed && !r && typeof missed.answer.shaded === "number" && (
        <div className="mt-3">
          <YouSaid>
            {missed.answer.shaded} of {String(missed.answer.pieces)}
          </YouSaid>
        </div>
      )}
      {!r && <CheckButton ready={isReady(step, draft)} sending={sending} onClick={() => onCheck()} />}
    </>
  );
}

// -------------------------------------------------------------- number line

export function LineStep({ step, draft, setDraft, locked, sending, onCheck, missed }: StepProps<"number_line">) {
  const p = step.public;
  const r = step.reveal;
  const [lo, hi, by] = [exact(p.from), exact(p.to), exact(p.step)];
  const count = Math.round(num(sub(hi, lo)) / num(by));
  const span = num(sub(hi, lo));
  const where = (v: Frac) => `${(num(sub(v, lo)) / span) * 100}%`;
  const stepOf = (v: Frac) => Math.round(num(sub(v, lo)) / num(by));
  const valueAt = (i: number) => add(lo, times(by, Math.max(0, Math.min(count, i))));
  const track = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState(false);
  const right = r ? exact(r.value) : null;
  const at = right ?? (draft.point !== null ? exact(draft.point) : exact(p.start));
  const now = stepOf(at);
  const latest = useRef(now);
  latest.current = now;
  const names = p.marks.map(exact);
  const write = (v: Frac) => (isDecimalStep(by) && v.d > 1 ? <span>{decimal(v)}</span> : <Num value={v} as="mixed" />);

  const move = (i: number, e?: { pointerType?: string }) => {
    const to = Math.max(0, Math.min(count, i));
    if (to !== latest.current) tick(e);
    latest.current = to;
    setDraft({ ...draft, point: put(valueAt(to)) });
  };
  const follow = (e: React.PointerEvent) => {
    const b = track.current!.getBoundingClientRect();
    move(Math.round(((e.clientX - b.left) / b.width) * count), e);
  };
  const keys = (e: React.KeyboardEvent) => {
    const big = Math.max(2, Math.round(count / 10));
    const to = { ArrowRight: now + 1, ArrowUp: now + 1, ArrowLeft: now - 1, ArrowDown: now - 1, PageUp: now + big, PageDown: now - big, Home: 0, End: count }[e.key];
    if (e.key === "Enter" && isReady(step, draft)) {
      e.preventDefault();
      e.stopPropagation();
      return onCheck();
    }
    if (to === undefined) return;
    e.preventDefault();
    move(to);
  };
  // The nearest number that is written on the line, and how far from it: what an eye would count.
  const from = names.reduce((best, m) => (Math.abs(stepOf(m) - now) < Math.abs(stepOf(best) - now) ? m : best), names[0] ?? lo);
  const off = now - stepOf(from);
  const words = off === 0 ? `On ${said(from)}` : `${Math.abs(off)} ${Math.abs(off) === 1 ? "mark" : "marks"} ${off > 0 ? "after" : "before"} ${said(from)}`;
  const was = missed && !r && typeof missed.answer.value === "string" ? exact(missed.answer.value) : null;
  const theirs = r && step.grade?.outcome !== "correct" && typeof step.answer?.value === "string" ? exact(step.answer.value) : was;

  useEffect(() => {
    if (!held) return;
    const up = () => setHeld(false);
    window.addEventListener("pointerup", up);
    return () => window.removeEventListener("pointerup", up);
  }, [held]);

  return (
    <>
      <Ask text={p.question_md} how={r ? undefined : "Drag the point along the line."} />
      <div
        ref={track}
        className="sf-track"
        onPointerDown={(e) => {
          if (locked) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          setHeld(true);
          follow(e);
        }}
        onPointerMove={(e) => held && !locked && follow(e)}
      >
        <span className="sf-axis" aria-hidden />
        <span className="sf-went" aria-hidden style={{ left: 0, width: where(at) }} />
        {Array.from({ length: count + 1 }, (_, i) => {
          const v = valueAt(i);
          const named = names.some((m) => m.n === v.n && m.d === v.d);
          return <span key={i} className="sf-tick" aria-hidden data-named={named ? "" : undefined} style={{ left: `${(i / count) * 100}%` }} />;
        })}
        {names.map((m) => (
          <span key={put(m)} className="sf-name" aria-hidden style={{ left: where(m) }}>
            {write(m)}
          </span>
        ))}
        {theirs && <span className="sf-point" data-was="" aria-hidden style={{ left: where(theirs) }} />}
        {right && (
          <span className="sf-flag" aria-hidden style={{ left: where(right) }}>
            {write(right)}
          </span>
        )}
        <span
          className="sf-point"
          role="slider"
          tabIndex={locked ? -1 : 0}
          aria-label="The point"
          aria-valuemin={0}
          aria-valuemax={count}
          aria-valuenow={now}
          aria-valuetext={words + (p.unit ? ` ${p.unit}` : "")}
          aria-disabled={locked || undefined}
          data-held={held ? "" : undefined}
          data-rest={!r && draft.point === null ? "" : undefined}
          style={{ left: where(at) }}
          onKeyDown={locked ? undefined : keys}
          data-testid="study-point"
        />
      </div>
      {p.unit && <p className="text-center text-[15px] text-[var(--text-muted)]">{p.unit}</p>}
      {!r && (
        <>
          <div className="mt-2 flex justify-center gap-2">
            <IconButton label="One mark back" icon={Minus} disabled={locked || now <= 0} onClick={() => move(now - 1)} />
            <IconButton label="One mark on" icon={Plus} disabled={locked || now >= count} onClick={() => move(now + 1)} />
          </div>
          <CheckButton ready={isReady(step, draft)} sending={sending} onClick={() => onCheck()} />
        </>
      )}
    </>
  );
}

