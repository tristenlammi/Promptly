import { Mic, Play, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/shared/Button";
import { ProgressBar } from "@/components/shared/Progress";

import { Md } from "../ui/Md";
import { isReady } from "./answers";
import { useEar } from "./listen";
import { Ask, CheckButton, type StepProps } from "./parts";
import { isBlack, knock, noteName, pluck } from "./sound";

/* Notes to tap, and something to do away from the screen. */

/** After which white key of the octave a black one lies. */
const BETWEEN: Record<number, number> = { 1: 1, 3: 2, 6: 4, 8: 5, 10: 6 };

export function NotesStep({ step, draft, setDraft, locked, sending, onCheck, missed }: StepProps<"tap_notes">) {
  const p = step.public;
  const r = step.reveal;
  const [hum, setHum] = useState<number | null>(null);
  const kept = r ? 0 : p.in_order ? (missed?.kept?.first ?? 0) : 0;
  const stays = r || p.in_order ? [] : (missed?.kept?.notes ?? []);
  const on = r ? r.notes : draft.notes;
  // What was tapped and wasn't it: it shakes once and falls back.
  const off = missed && !r && Array.isArray(missed.answer.notes) ? (missed.answer.notes as number[]).filter((n) => !draft.notes.includes(n)) : [];
  const octaves: number[] = [];
  for (let c = p.low; c <= p.high; c += 12) octaves.push(c);

  // Right: the notes ring together once, because they were just tapped.
  const won = !!r;
  const rang = useRef(false);
  useEffect(() => {
    if (!won || rang.current || step.grade?.outcome !== "correct" || !hum) return;
    rang.current = true;
    (r?.notes ?? []).forEach((n, i) => pluck(n, i * (p.in_order ? 0.22 : 0.03), 0.12));
  }, [won, r, hum, p.in_order, step.grade?.outcome]);

  const tap = (n: number) => {
    pluck(n);
    setHum(n);
    if (p.in_order) return draft.notes.length < p.count && setDraft({ ...draft, notes: [...draft.notes, n] });
    setDraft({ ...draft, notes: draft.notes.includes(n) ? draft.notes.filter((x) => x !== n) : [...draft.notes, n] });
  };
  const key = (n: number, i: number) => {
    const black = isBlack(n);
    const name = noteName(n);
    const places = p.in_order ? on.map((x, k) => (x === n ? k + 1 : 0)).filter(Boolean) : [];
    return (
      <button
        key={`${n}-${off.includes(n) ? "off" : ""}`}
        type="button"
        className="st-note"
        data-black={black ? "" : undefined}
        data-on={on.includes(n) ? "" : undefined}
        data-hum={hum === n ? "" : undefined}
        data-off={off.includes(n) ? "" : undefined}
        data-order={places.length ? places.join(" ") : undefined}
        style={black ? { left: `${(BETWEEN[n % 12] / 7) * 100}%` } : undefined}
        disabled={locked || stays.includes(n)}
        aria-pressed={p.in_order ? undefined : on.includes(n)}
        aria-label={`${p.names || r ? name : `${black ? "Black" : "White"} key ${i}`}${octaves.length > 1 ? (n < p.low + 12 ? ", lower" : ", higher") : ""}${places.length ? `, number ${places.join(" and ")}` : ""}`}
        onClick={() => tap(n)}
      >
        {p.names || r ? name : ""}
      </button>
    );
  };
  return (
    <>
      <Ask text={p.prompt_md} />
      <div className="st-keys" data-won={r ? "" : undefined} role="group" aria-label="The notes">
        {octaves.map((c) => {
          const keys = Array.from({ length: 12 }, (_, i) => c + i);
          return (
            <div key={c} className="st-octave">
              {keys.filter((n) => !isBlack(n)).map((n, i) => key(n, i + 1))}
              {keys.filter(isBlack).map((n, i) => key(n, i + 1))}
            </div>
          );
        })}
      </div>
      {!r && (
        <>
          <div className="mt-2 flex min-h-[44px] items-center justify-center gap-3 text-[15px] text-[var(--text-muted)]" aria-live="polite">
            <span>
              {draft.notes.length} of {p.count}
            </span>
            {p.in_order && draft.notes.length > kept && (
              <Button variant="ghost" onClick={() => setDraft({ ...draft, notes: draft.notes.slice(0, -1) })} disabled={locked}>
                Take one back
              </Button>
            )}
          </div>
          <CheckButton ready={isReady(step, draft)} sending={sending} onClick={() => onCheck()} />
        </>
      )}
    </>
  );
}

// ------------------------------------------------------ away from the screen

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const NOTHING: number[] = [];

export function DoStep({ step, draft, setDraft, locked, sending, onCheck }: StepProps<"do_it">) {
  const p = step.public;
  const r = step.reveal;
  const [going, setGoing] = useState(false);
  const [beat, setBeat] = useState(-1);
  const [left, setLeft] = useState(p.seconds ?? 0);
  const notes = useMemo(() => p.notes?.map((n) => n.midi) ?? NOTHING, [p.notes]);
  const latest = useRef(draft);
  latest.current = draft;
  const { ear, heard, start, stop } = useEar(notes, (n) => setDraft({ ...latest.current, heard: n }));

  useEffect(() => {
    if (!going || !p.beat) return;
    let n = 0;
    const go = () => {
      knock(n % 4 === 0);
      setBeat(n % 4);
      n += 1;
    };
    go();
    const t = window.setInterval(go, 60_000 / p.beat);
    return () => {
      window.clearInterval(t);
      setBeat(-1);
    };
  }, [going, p.beat]);
  useEffect(() => {
    if (!going || !p.seconds) return;
    const end = Date.now() + left * 1000;
    const t = window.setInterval(() => {
      const s = Math.max(0, Math.round((end - Date.now()) / 1000));
      setLeft(s);
      if (s === 0) setGoing(false);
    }, 250);
    return () => window.clearInterval(t);
    // ``left`` is where it carries on from, read once when it starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [going, p.seconds]);
  useEffect(() => {
    if (locked) {
      setGoing(false);
      stop();
    }
  }, [locked, stop]);

  const toggle = () => {
    if (!going && left === 0) setLeft(p.seconds ?? 0);
    setGoing(!going);
  };
  return (
    <>
      <Ask text={p.prompt_md} />
      {p.how.length > 0 && (
        <ol className="grid gap-3 text-[17px]">
          {p.how.map((x, i) => (
            <li key={i} className="grid grid-cols-[28px_minmax(0,1fr)] gap-2">
              <span aria-hidden className="font-semibold tabular-nums text-[var(--text-muted)]">
                {i + 1}
              </span>
              <Md text={x} line />
            </li>
          ))}
        </ol>
      )}
      {p.notes && (
        <div className="mt-7 flex flex-wrap justify-center gap-2" role="img" aria-label={`The notes to play: ${p.notes.map((n) => n.name).join(", ")}`}>
          {p.notes.map((n, i) => {
            const got = i < Math.max(heard, draft.heard ?? 0);
            return (
              <span key={i} className={`grid h-12 min-w-12 place-items-center rounded-xl px-2 text-[17px] font-semibold ${got ? "study-pop bg-[var(--accent)] text-[var(--on-accent)]" : ear === "on" && i === heard ? "bg-[var(--text)] text-[var(--bg)]" : "bg-[var(--surface-2)]"}`}>
                {n.name.replace(/\d$/, "").replace("#", "♯").replace(/b$/, "♭")}
              </span>
            );
          })}
        </div>
      )}
      {p.beat && (
        <div className="sd-beats" aria-hidden>
          {[0, 1, 2, 3].map((i) => (
            <i key={i} data-now={beat === i ? "" : undefined} />
          ))}
        </div>
      )}
      {p.seconds && !r && (
        <div className="mx-auto mt-7 max-w-[320px] text-center">
          <p className="mb-2 text-[28px] font-semibold tabular-nums" role="timer">
            {clock(left)}
          </p>
          <ProgressBar value={1 - left / p.seconds} label="Time gone" />
        </div>
      )}
      {!r && (p.beat || p.seconds || p.notes) && (
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          {(p.beat || p.seconds) && (
            <Button size="lg" leftIcon={going ? <Square className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current" />} onClick={toggle}>
              {going ? "Stop" : p.beat ? "Play along" : left < (p.seconds ?? 0) && left > 0 ? "Carry on" : "Start the clock"}
            </Button>
          )}
          {p.notes && ear !== "none" && (
            <Button size="lg" leftIcon={ear === "on" ? <Square className="h-4 w-4 fill-current" /> : <Mic className="h-4 w-4" />} loading={ear === "asking"} onClick={() => (ear === "on" ? stop() : void start())}>
              {ear === "on" ? "Stop listening" : "Listen to me play"}
            </Button>
          )}
        </div>
      )}
      {!r && p.notes && (
        <p className="mt-3 text-center text-sm text-[var(--text-muted)]" aria-live="polite">
          {ear === "on"
            ? `Play the notes one after the other. ${heard} of ${notes.length} heard.`
            : ear === "refused"
              ? "The microphone stays off. Play it anyway, and say yourself how it went."
              : ear === "none"
                ? "Play it, then say how it went."
                : "It listens here on this device. Nothing is recorded or sent."}
        </p>
      )}
      {!r && (
        <div className="mt-9">
          <p className="mb-2.5 text-center font-semibold">How did it go?</p>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ["easy", "Easy"],
                ["getting", "Getting there"],
                ["hard", "Hard"],
              ] as const
            ).map(([v, label]) => (
              <Button key={v} size="lg" className="!px-2" loading={sending && draft.went === v} disabled={locked} onClick={() => onCheck({ ...draft, went: v })} data-testid={`study-went-${v}`}>
                {label}
              </Button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
