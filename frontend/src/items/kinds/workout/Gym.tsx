import { Check, ChevronDown, ChevronRight, Info, LayoutList, Minus, NotebookPen, Plus, Repeat2, Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";

import { useSecond } from "@/clock/now";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { TextArea } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { useBottomBarInset } from "@/components/shared/ToastViewport";
import { useDockAside } from "@/components/frame/dockState";
import { useWakeLock } from "@/hooks/useWakeLock";
import type { ItemHandle } from "@/items/useItem";
import { uid } from "@/items/ui";

import type { Ctx } from "./ctx";
import { Dial, Keypad, type Typing } from "./Dial";
import "./gym.css";
import { HowTo } from "./HowTo";
import { aimOf, allDone, anythingDone, bestOf, changeSet, doneSets, dropSet, later, logSet, makeExercise, nextAfter, nextOne, openSets, openWarmups, restAfter, setAim, start, swapIn, toWarmUp, usualSets, warmedUp, warmupFor, whereNow, type Values } from "./live";
import { PickList } from "./Pick";
import { clock, inEach, kitOf, listed, lower, nameOf, noteBefore, plural, sayAim, saySet, saySets, sayPlan, setsIn } from "./say";
import { achievable, buildActive, fromUnit, isCardio, lastSession, setType, toUnit } from "./science";
import { SetSheet } from "./SetSheet";
import { SwapSheet } from "./SwapSheet";
import type { Exercise, SetLog, Settings, Workout, WorkoutData, WorkoutExercise } from "./types";
import { nowISO, restUntil, startRest, stopRest, useChange } from "./useGym";

/* ---------------------------------------------------------------- dials */

type What = Typing["what"];

/** Which numbers an exercise has. */
function dialsOf(ex: Exercise, s: Settings, withKg: boolean): What[] {
  switch (ex.log) {
    case "duration":
      return isCardio(ex) ? ["minutes"] : achievable(ex, s) ? ["kg", "seconds"] : ["seconds"];
    case "distance":
      return achievable(ex, s) ? ["kg", "meters"] : ["km", "minutes"];
    case "bodyweight_reps":
      return withKg ? ["kg", "reps"] : ["reps"];
    default:
      return ["kg", "reps"];
  }
}

const field = (what: What): keyof Values => (what === "minutes" || what === "seconds" ? "seconds" : what === "km" || what === "meters" ? "meters" : what);

function read(v: Values, what: What, s: Settings): number {
  const raw = v[field(what)] ?? 0;
  if (what === "kg") return toUnit(raw, s) ?? 0;
  return what === "minutes" ? Math.round(raw / 60) : what === "km" ? +(raw / 1000).toFixed(2) : raw;
}

function write(what: What, n: number, s: Settings): Values {
  const v = Math.max(0, n);
  if (what === "kg") return { kg: +Math.min(1500, fromUnit(v, s)).toFixed(4) };
  if (what === "minutes") return { seconds: Math.min(86_400, Math.round(v * 60)) };
  if (what === "km") return { meters: Math.round(v * 1000) };
  return { [what]: Math.min(what === "reps" ? 1000 : 86_400, Math.round(v)) };
}

/** What a press on − or + does: the next dumbbell there is, a pin on a
 *  machine, a rep, five seconds. */
export function nextStep(what: What, v: Values, dir: 1 | -1, ex: Exercise, s: Settings): Values {
  if (what !== "kg") return write(what, read(v, what, s) + dir * { reps: 1, seconds: 5, minutes: 1, km: 0.5, meters: 10 }[what], s);
  const kg = v.kg ?? 0;
  const [kind, loads] = achievable(ex, s) ?? ["", []];
  if (kind === "dumbbell" || kind === "kettlebell") {
    const next = dir > 0 ? loads.find((x) => x > kg + 1e-6) : [...loads].reverse().find((x) => x < kg - 1e-6);
    return { kg: next ?? (dir > 0 ? kg + 2 : 0) };
  }
  const step = kind === "machine" || kind === "cable" ? s.machine_step_kg || 5 : s.weight_step_kg || 2.5;
  return { kg: +Math.max(0, kg + dir * step).toFixed(4) };
}

const UNIT: Record<Exclude<What, "kg">, string> = { reps: "reps", seconds: "seconds", minutes: "minutes", km: "km", meters: "metres" };
const NAMES: Record<What, [string, string, string]> = {
  kg: ["Lighter", "Heavier", "Type the weight"],
  reps: ["Fewer", "More", "Type how many"],
  seconds: ["Shorter", "Longer", "Type the seconds"],
  minutes: ["Shorter", "Longer", "Type the minutes"],
  km: ["Less far", "Farther", "Type the distance"],
  meters: ["Less far", "Farther", "Type the distance"],
};
const show = (n: number) => String(+n.toFixed(2));

/* ----------------------------------------------------------- the screen */

export interface GymProps {
  item: ItemHandle<WorkoutData>;
  ctx: Ctx;
  isPhone: boolean;
  /** Put aside: it goes on later. */
  onLeave: () => void;
  onFinish: () => void;
  /** Thrown away, with nothing in it. */
  onDrop: () => void;
  onAsk?: () => void;
  asking?: boolean;
}

/**
 * In the gym: one exercise, one set, one big button, always in the same place.
 * It fills up again while you rest, and logs the next set whenever you like.
 * With no workout yet, or one made up as it goes, it asks what comes next.
 */
export function Gym({ item, ctx, isPhone, onLeave, onFinish, onDrop, onAsk, asking }: GymProps) {
  const w = item.data.active;
  const [picking, setPicking] = useState(!!w?.fly && allDone(w));
  const [list, setList] = useState(false);
  const [swapped, setSwapped] = useState<Swapped | null>(null);
  // Nothing that pops up may cover the one big button.
  useBottomBarInset(132, isPhone);
  useDockAside();
  useWakeLock();
  const change = useChange(item, w?.id);
  const [at, setAt] = useState<string | null>(null);
  const here = w?.exercises.find((x) => x.id === at) ?? w?.exercises.find((x) => x.id === whereNow(w)) ?? null;
  const go = useCallback((id: string | null) => {
    setAt(id);
    setPicking(false);
    setList(false);
  }, []);
  const asksNext = !w || !here || picking;
  const now = useSecond();
  const elapsed = w?.started_at ? (now - Date.parse(w.started_at)) / 1000 : 0;

  const finish = () => {
    setList(false);
    onFinish();
  };
  const drop = () => {
    setList(false);
    onDrop();
  };
  const rows = w && <Exercises w={w} ctx={ctx} s={item.data.settings} here={asksNext ? null : here?.id ?? null} onGo={go} />;

  return (
    <div className="wk-gym" data-wide={!isPhone || undefined}>
      {!isPhone && w && (
        <aside className="wk-side">
          <h2>{w.name}</h2>
          <p>{progressOf(w)}</p>
          {rows}
          <AddOne w={w} onAdd={() => setPicking(true)} />
        </aside>
      )}
      <div className="wk-main">
        <div className="wk-top">
          <IconButton label="Put it aside, go on later" icon={ChevronDown} onClick={onLeave} />
          <span className="wk-elapsed">{w ? clock(elapsed) : ""}</span>
          <span className="flex items-center">
            {onAsk && <IconButton label="Ask the coach" icon={Sparkles} active={asking} onClick={onAsk} />}
            {isPhone ? w && <IconButton label="All exercises" icon={LayoutList} onClick={() => setList(true)} /> : w && <Button className="mr-2.5" onClick={finish}>Finish</Button>}
          </span>
        </div>
        {w && w.exercises.length > 0 && (
          <div className="wk-segs" aria-hidden>
            {w.exercises.map((we) => {
              const [done, all] = [doneSets(we).length, doneSets(we).length + openSets(we).length];
              return (
                <span key={we.id} style={{ flexGrow: Math.max(1, all) }}>
                  <i style={{ width: `${all ? (done / all) * 100 : 0}%` }} />
                </span>
              );
            })}
          </div>
        )}
        {asksNext ? (
          <NextUp item={item} ctx={ctx} w={w} onBack={w && here && !allDone(w) ? () => setPicking(false) : undefined} onStarted={go} onFinish={finish} />
        ) : (
          <OneExercise key={here.id} item={item} ctx={ctx} w={w} we={here} change={change} instead={swapped?.to === here.exercise_id ? swapped : null} onSwapped={setSwapped} onGo={go} onPickNext={() => setPicking(true)} onFinish={finish} />
        )}
      </div>
      {isPhone && w && (
        <Dialog open={list} onClose={() => setList(false)} title={w.name} description={progressOf(w)}>
          {rows}
          <AddOne w={w} onAdd={() => (setList(false), setPicking(true))} />
          <div className="mt-4 flex flex-col gap-2">
            <Button size="lg" block onClick={finish}>
              Finish here
            </Button>
            {!anythingDone(w) && (
              <Button variant="ghost" size="lg" block onClick={drop}>
                Not today after all
              </Button>
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
}

const progressOf = (w: Workout) => {
  const [done, all] = [setsIn(w), w.exercises.reduce((n, we) => n + doneSets(we).length + openSets(we).length, 0)];
  return w.fly ? `${plural(done, "set")} done` : `${done} of ${plural(all, "set")}`;
};

function AddOne({ w, onAdd }: { w: Workout; onAdd: () => void }) {
  if (w.exercises.length >= 40) return null;
  return (
    <button type="button" className="wk-own" onClick={onAdd}>
      <Plus className="h-4 w-4" />
      One more exercise
    </button>
  );
}

function Exercises({ w, ctx, s, here, onGo }: { w: Workout; ctx: Ctx; s: Settings; here: string | null; onGo: (id: string) => void }) {
  return (
    <ul className="wk-jump">
      {w.exercises.map((we) => {
        const ex = ctx.lib.get(we.exercise_id);
        const done = doneSets(we);
        const open = openSets(we);
        const kg = open[0]?.kg ?? open[0]?.suggest_kg;
        return (
          <li key={we.id}>
            <button type="button" onClick={() => onGo(we.id)} data-here={here === we.id || undefined} data-full={!open.length || undefined} aria-current={here === we.id || undefined}>
              <span className="wk-tick">{!open.length ? <Check className="h-4 w-4" /> : done.length || ""}</span>
              <span className="min-w-0 flex-1">
                <b>{nameOf(ex)}</b>
                <span>{done.length ? done.map((x) => saySet(x, ex, s)).join(", ") : we.rx ? sayPlan({ ...we.rx, sets: open.length }, ex) : plural(open.length, "set")}</span>
              </span>
              {!!kg && open.length > 0 && <span className="wk-kg">{saySet({ id: "", kg, reps: 0 }, ex, s, true).split(" × ")[0].replace(/^0 \+ |^0, /, "")}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/* ---------------------------------------------------------- one exercise */

/** One was taken, and this is done in its place. */
interface Swapped {
  from: string;
  to: string;
  always: boolean;
  /** The plan has the old one on other days as well. */
  again: boolean;
}

function OneExercise({ item, ctx, w, we, change, instead, onSwapped, onGo, onPickNext, onFinish }: { item: ItemHandle<WorkoutData>; ctx: Ctx; w: Workout; we: WorkoutExercise; change: ReturnType<typeof useChange>; instead: Swapped | null; onSwapped: (x: Swapped) => void; onGo: (id: string | null) => void; onPickNext: () => void; onFinish: () => void }) {
  const s = item.data.settings;
  const ex = ctx.lib.get(we.exercise_id);
  const hist = ctx.hist.get(ex.id);
  const [typing, setTyping] = useState<Typing | null>(null);
  const [sheet, setSheet] = useState<"swap" | "note" | "how" | null>(null);
  const [fixing, setFixing] = useState<SetLog | null>(null);
  const [fresh, setFresh] = useState<{ id: string; best: string | null } | null>(null);
  const [timing, setTiming] = useState<number | null>(null);
  const [addKg, setAddKg] = useState(false);
  const hit = useRef<HTMLButtonElement>(null);
  const pressed = useRef(0);
  const moving = useRef<number>();
  useEffect(() => () => window.clearTimeout(moving.current), []);

  const open = openSets(we);
  const done = doneSets(we);
  const aim = aimOf(we, ex, s);
  const dials = dialsOf(ex, s, addKg || !!aim.kg);
  const finished = allDone(w);
  const last = lastSession(hist);
  const earlier = noteBefore(hist);
  const note = we.notes?.trim() || earlier;
  const next = nextOne(w, we.id);
  const nextName = (id: string | null) => {
    const to = w.exercises.find((x) => x.id === id);
    return to ? nameOf(ctx.lib.get(to.exercise_id)) : "";
  };

  const turn = (what: What, v: Values) => {
    change((x) => setAim(x, we.id, v, what === "kg" ? { ex, s } : undefined));
  };

  const log = () => {
    if (!open.length) {
      if (next) onGo(next);
      else if (w.fly) onPickNext();
      else onFinish();
      return;
    }
    // A tired thumb presses twice.
    if (Date.now() - pressed.current < 900) return;
    const amounts: Values = { ...aim };
    if (timing !== null) amounts.seconds = Math.max(1, Math.round((Date.now() - timing) / 1000));
    if (!amounts.reps && !amounts.seconds && !amounts.meters) {
      const what = dials[dials.length - 1];
      setTyping({ what, value: null });
      return;
    }
    pressed.current = Date.now();
    const set: SetLog = { ...open[0], ...Object.fromEntries(Object.entries(amounts).filter(([, v]) => v != null)), done: true, at: nowISO() };
    delete set.suggest_kg;
    // Where that leaves things, to know the rest and what's next.
    const after = structuredClone(w);
    logSet(after, we.id, set);
    const seconds = restAfter(after, we.id, ctx.lib, s);
    const to = nextAfter(after, we.id);
    const rest = seconds ? restUntil(seconds) : null;
    change((x) => logSet(x, we.id, set, rest));
    if (s.vibrate) navigator.vibrate?.(12);
    startRest(w, s, seconds, !to ? "Then the next one" : to === we.id ? `Then set ${doneSets(after.exercises.find((x) => x.id === we.id) ?? we).length + 1}` : `Then ${lower(nextName(to))}`);
    setTiming(null);
    setFresh({ id: set.id, best: bestOf(set, we, ex, ctx.records.get(ex.id), s) });
    hit.current?.animate?.([{ transform: "none" }, { transform: "scale(0.965)" }, { transform: "none" }], { duration: 260, easing: "ease-out" });
    if (to === we.id) return;
    // A moment to see the set land, and then the next one comes in.
    moving.current = window.setTimeout(() => {
      if (to) onGo(to);
      else if (w.fly) onPickNext();
    }, 720);
  };

  const warmUp = () => {
    const at = nowISO();
    const had = openWarmups(we);
    const sets = warmupFor(we, ex, s, aim.kg || null).map((x, i): SetLog => ({ id: had[i]?.id ?? uid("t"), type: "warmup", ...x, done: true, at }));
    if (s.vibrate) navigator.vibrate?.(12);
    change((x) => warmedUp(x, we.id, sets));
  };

  const addSet = () => {
    const made: SetLog = { id: uid("t"), type: "working", kg: aim.kg, reps: aim.reps, seconds: aim.seconds, meters: aim.meters, done: false };
    change((x) => void x.exercises.find((y) => y.id === we.id)?.sets.push({ ...made }));
  };

  const swap = (to: Exercise, always: boolean) => {
    const did = done.length;
    const rx = we.rx ? { ...we.rx, exercise_id: to.id, load_kg: null, load_pct: null, sets: Math.max(1, open.length), ...(to.log === ex.log ? {} : { reps_min: to.compound ? 6 : 10, reps_max: to.compound ? 10 : 15 }) } : null;
    const made = makeExercise(to, ctx.hist.get(to.id), s, uid, { rx, sets: Math.max(1, open.length), warm: !did && openWarmups(we).length > 0 && to.log === "weight_reps", deload: w.deload, superset: we.superset });
    change((x) => swapIn(x, we.id, made));
    setSheet(null);
    onGo(made.id);
    const again = item.data.planned.some((p) => p.status === "planned" && p.id !== w.session_id && p.exercises.some((r) => r.exercise_id === ex.id));
    onSwapped({ from: ex.id, to: to.id, always, again });
    if (always) forGood(ex.id, to.id);
  };
  /** The rest of the plan too, not only today. */
  const forGood = (from: string, to: string) => {
    const today = w.date;
    item.update((d) => {
      for (const p of d.planned) if (p.status === "planned" && p.date >= today && p.id !== w.session_id) for (const r of p.exercises) if (r.exercise_id === from) Object.assign(r, { exercise_id: to, load_kg: null, load_pct: null });
      for (const r of d.routines.flatMap((x) => x.exercises)) if (r.exercise_id === from) Object.assign(r, { exercise_id: to, load_kg: null, load_pct: null });
    });
  };
  const doLater = () => {
    change((x) => later(x, we.id));
    setSheet(null);
    if (next) onGo(next);
  };

  const kit = kitOf(ex);
  const target = sayAim(we.rx, ex);
  const ramp = toWarmUp(we) ? warmupFor(we, ex, s, aim.kg || null) : [];
  const unit = (what: What) => (what !== "kg" ? UNIT[what] : ex.log === "assisted" ? `${s.units} help` : ex.log === "bodyweight_reps" ? `${s.units} more` : inEach(ex) ? `${s.units} each` : s.units);
  const holds = ex.log === "duration" && !isCardio(ex);
  const nth = done.length + 1;
  const type = open.length ? setType(open[0]) : null;
  const say = !open.length ? (next ? `Next: ${lower(nextName(next))}` : w.fly ? "Next exercise" : "Finish") : timing !== null ? "Stop" : isCardio(ex) ? "Done" : type === "drop" ? "Drop set done" : `Set ${nth} done`;

  return (
    <>
      <div className="wk-body">
        <div className="wk-who">
          <button type="button" className="wk-name" onClick={() => setSheet("how")} aria-label={`${nameOf(ex)}: about it`}>
            <h1>{nameOf(ex)}</h1>
            <Info aria-hidden />
          </button>
          <p className="wk-aim">{[kit, target && `${kit ? "aim" : "Aim"} for ${target}`, w.deload && "an easy one"].filter(Boolean).join(", ")}</p>
          <p className="wk-was">
            {last ? (
              <>
                Last time <b>{saySets(last.we.sets, ex, s)}</b>
              </>
            ) : ex.log === "weight_reps" ? (
              "First time: start light, with a weight you could lift twice more"
            ) : (
              (s.show_tips && ex.tips?.[0]) || ""
            )}
          </p>
          {instead && !done.length && (instead.always || instead.again) && (
            <p className="wk-instead" role="status">
              {instead.always ? "From now on" : "Just today"}, instead of {lower(nameOf(ctx.lib.get(instead.from)))}
              {!instead.always && (
                <button type="button" onClick={() => (forGood(instead.from, instead.to), onSwapped({ ...instead, always: true }))}>
                  Always
                </button>
              )}
            </p>
          )}
          {note && (
            <button type="button" className="wk-note" onClick={() => setSheet("note")}>
              <NotebookPen className="h-4 w-4" aria-hidden />
              <span>{note}</span>
            </button>
          )}
          {ramp.length > 0 && (
            <button type="button" className="wk-warm" onClick={warmUp}>
              <i aria-hidden />
              <span>Warm up: {ramp.map((x) => (x.kg ? `${show(toUnit(x.kg, s) ?? 0)} × ${x.reps}` : `${x.reps} a bit heavier`)).join(", ")}</span>
            </button>
          )}
        </div>
        <div className="wk-sets" role="group" aria-label="Sets">
          {done.map((x, i) => (
            <button key={x.id} type="button" data-new={fresh?.id === x.id || undefined} data-best={(fresh?.id === x.id && !!fresh.best) || undefined} aria-label={`Set ${i + 1}: ${saySet(x, ex, s, true)}. Change it`} onClick={() => setFixing(x)}>
              {saySet(x, ex, s)}
            </button>
          ))}
          {open.map((x, i) => (
            <span key={x.id} data-cur={!i || undefined} aria-label={`Set ${nth + i}, to do`}>
              {nth + i}
            </span>
          ))}
          {!open.length && (
            <button type="button" className="wk-more" onClick={addSet} aria-label="One more set">
              <Plus className="h-5 w-5" />
            </button>
          )}
        </div>
        <Resting w={w} s={s} change={change} moment={fresh?.best ?? null} timing={timing} onTime={holds && open.length ? () => setTiming(Date.now()) : undefined} />
        <div className="wk-dials">
          {open.length > 0 &&
            dials.map((what) => (
              <Dial key={what} value={show(read(aim, what, s))} unit={unit(what)} names={NAMES[what]} onStep={(dir) => turn(what, nextStep(what, aim, dir, ex, s))} onType={() => setTyping({ what, value: read(aim, what, s) })} />
            ))}
          {open.length > 0 && ex.log === "bodyweight_reps" && !dials.includes("kg") && (
            <button type="button" className="wk-add" onClick={() => (setAddKg(true), turn("kg", { kg: s.weight_step_kg || 2.5 }))}>
              With extra weight
            </button>
          )}
        </div>
      </div>
      <div className="wk-tools">
        <button type="button" onClick={() => setSheet("swap")} disabled={!open.length}>
          <Repeat2 />
          Taken?
        </button>
        <button type="button" onClick={() => setSheet("note")}>
          <NotebookPen />
          Note
        </button>
        <button type="button" onClick={() => (next ? onGo(next) : onPickNext())}>
          {next ? "Next" : "Add"}
          {next ? <ChevronRight /> : <Plus />}
        </button>
      </div>
      <BigButton ref_={hit} w={w} onClick={log} plain={!open.length && !!next}>
        {open.length > 0 && <Check />}
        {say}
      </BigButton>

      <Keypad typing={typing} unit={typing ? unit(typing.what) : ""} ex={ex} s={s} onClose={() => setTyping(null)} onSet={(v) => typing && turn(typing.what, write(typing.what, v, s))} />
      <SetSheet
        set={fixing}
        n={fixing ? done.findIndex((x) => x.id === fixing.id) + 1 : 0}
        ex={ex}
        s={s}
        onClose={() => setFixing(null)}
        onChange={(v) => fixing && change((x) => changeSet(x, we.id, fixing.id, v))}
        onDrop={(again) => {
          if (!fixing) return;
          change((x) => dropSet(x, we.id, fixing.id, again));
          setFixing(null);
        }}
      />
      <SwapSheet open={sheet === "swap"} onClose={() => setSheet(null)} data={item.data} ctx={ctx} ex={ex} inIt={w.exercises.map((x) => x.exercise_id)} next={next ? nextName(next) : null} onLater={next ? doLater : undefined} onSwap={swap} onMake={(c) => item.update((d) => void d.exercises.push({ ...c }))} />
      <NoteSheet open={sheet === "note"} onClose={() => setSheet(null)} name={nameOf(ex)} value={we.notes ?? ""} before={earlier} onSave={(t) => change((x) => void Object.assign(x.exercises.find((y) => y.id === we.id) ?? {}, { notes: t }))} />
      <HowTo open={sheet === "how"} onClose={() => setSheet(null)} ex={ex} ctx={ctx} s={s} />
      <span className="sr-only" role="status">
        {fresh?.best ?? ""}
        {finished ? "All sets done" : ""}
      </span>
    </>
  );
}

/* -------------------------------------------------------- rest, and the button */

const leftOf = (w: Workout, now: number) => (w.rest_until ? (Date.parse(w.rest_until) - now) / 1000 : 0);

function Resting({ w, s, change, moment, timing, onTime }: { w: Workout; s: Settings; change: ReturnType<typeof useChange>; moment: string | null; timing: number | null; onTime?: () => void }) {
  const now = useSecond();
  const left = leftOf(w, Math.max(now, Date.now() - 999));
  const on = left > 0;
  const more = (by: number) => {
    const seconds = Math.max(0, Math.round(left + by));
    if (!seconds) return skip();
    const { until } = restUntil(seconds);
    const total = Math.max(1, (w.rest_total_s ?? seconds) + by);
    change((x) => void Object.assign(x, { rest_until: until, rest_total_s: Math.max(total, seconds) }));
    startRest(w, s, seconds, "Next set");
  };
  const skip = () => {
    change((x) => void Object.assign(x, { rest_until: null, rest_total_s: null }));
    stopRest(w.id);
  };
  if (timing !== null)
    return (
      <div className="wk-rest" data-on>
        <time role="timer">{clock((Math.max(now, timing) - timing) / 1000)}</time>
        <p>Hold it</p>
      </div>
    );
  return (
    <div className="wk-rest" data-on={on || undefined} aria-hidden={!on && !onTime && !moment}>
      {moment && <p className="wk-moment">{moment}</p>}
      {on ? (
        <>
          <time role="timer" aria-label="Rest left">
            {clock(Math.ceil(left))}
          </time>
          <div>
            <button type="button" onClick={() => more(-15)} aria-label="15 seconds less">
              <Minus className="h-3.5 w-3.5" /> 15 s
            </button>
            <button type="button" onClick={skip}>
              Skip
            </button>
            <button type="button" onClick={() => more(15)} aria-label="15 seconds more">
              <Plus className="h-3.5 w-3.5" /> 15 s
            </button>
          </div>
        </>
      ) : (
        onTime && (
          <button type="button" className="wk-timeit" onClick={onTime}>
            Time it
          </button>
        )
      )}
    </div>
  );
}

/** It empties when a set is done and fills up again as you rest. */
function BigButton({ w, onClick, children, plain, ref_, disabled }: { w: Workout | null; onClick: () => void; children: ReactNode; plain?: boolean; ref_?: Ref<HTMLButtonElement>; disabled?: boolean }) {
  // Drawn again when the page comes back: what it missed asleep is caught up.
  const [woke, setWoke] = useState(0);
  useEffect(() => {
    const again = () => document.visibilityState === "visible" && setWoke((n) => n + 1);
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, []);
  const [until, total] = [w?.rest_until, w?.rest_total_s];
  const fill = useMemo(() => {
    const left = until ? (Date.parse(until) - Date.now()) / 1000 : 0;
    if (left <= 0.3) return null;
    const all = Math.max(total ?? left, left);
    return { "--all": `${all}s`, "--gone": `${left - all}s` } as CSSProperties;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [until, total, woke]);
  const now = useSecond();
  const resting = !!fill && !!until && Date.parse(until) > now;
  return (
    <button ref={ref_} type="button" className="wk-big" data-resting={resting || undefined} data-plain={plain || undefined} disabled={disabled} onClick={onClick}>
      {resting && <i key={`${until}${woke}`} style={fill} aria-hidden />}
      <span>{children}</span>
    </button>
  );
}

/* ------------------------------------------------------------ what's next */

/** "Next exercise?": pick one, say how many sets, and go. */
function NextUp({ item, ctx, w, onBack, onStarted, onFinish }: { item: ItemHandle<WorkoutData>; ctx: Ctx; w: Workout | null; onBack?: () => void; onStarted: (id: string) => void; onFinish: () => void }) {
  const s = item.data.settings;
  const [ex, setEx] = useState<Exercise | null>(null);
  const [sets, setSets] = useState(3);
  const since = useRef(Date.now());
  const have = useMemo(() => w?.exercises.map((x) => x.exercise_id) ?? [], [w?.exercises]);
  const pick = (x: Exercise) => {
    setEx(ex?.id === x.id ? null : x);
    setSets(usualSets(x, ctx.hist.get(x.id)));
  };
  const change = useChange(item, w?.id);
  const begin = () => {
    // The thumb that logged the last set may press once more.
    if (!ex) return void (Date.now() - since.current > 1500 && onFinish());
    const patterns = new Set(have.map((id) => ctx.lib.get(id).pattern));
    const made = makeExercise(ex, ctx.hist.get(ex.id), s, uid, { sets, warm: s.warmups && ex.compound && ex.log === "weight_reps" && !patterns.has(ex.pattern) });
    if (w) change((x) => void (x.exercises.some((y) => y.id === made.id) || x.exercises.push(structuredClone(made))));
    else {
      const fresh = { ...buildActive(item.data, ctx.lib, ctx.hist, uid, { name: "Workout", rxs: [], startedAt: nowISO() }), fly: true, exercises: [made] };
      item.update((d) => start(d, fresh));
    }
    onStarted(made.id);
  };
  const now = useSecond();
  const left = w ? leftOf(w, Math.max(now, Date.now() - 999)) : 0;
  const done = w ? w.exercises.filter((x) => doneSets(x).length).map((x) => lower(nameOf(ctx.lib.get(x.exercise_id)))) : [];
  return (
    <>
      <div className="wk-body wk-next">
        <div className="wk-who">
          <div className="flex items-end justify-between gap-4">
            <h1>{done.length ? "Next exercise?" : "What first?"}</h1>
            {left > 0 && (
              <time className="wk-left" role="timer" aria-label="Rest left">
                {clock(Math.ceil(left))}
              </time>
            )}
          </div>
          <p className="wk-was">{done.length ? `Done: ${listed(done)}` : "Pick one, and how many sets. Then the next one."}</p>
        </div>
        <PickList ctx={ctx} s={s} workouts={item.data.workouts} beside={have} chosen={ex?.id} onPick={pick} onMake={(c) => item.update((d) => void d.exercises.push({ ...c }))} />
      </div>
      {ex && (
        <div className="wk-chosen">
          <span className="min-w-0 flex-1">
            <b>{nameOf(ex)}</b>
          </span>
          <button type="button" aria-label="Fewer sets" disabled={sets <= 1} onClick={() => setSets(sets - 1)}>
            <Minus />
          </button>
          <span className="wk-count">
            <b>{sets}</b> {sets === 1 ? "set" : "sets"}
          </span>
          <button type="button" aria-label="More sets" disabled={sets >= 12} onClick={() => setSets(sets + 1)}>
            <Plus />
          </button>
        </div>
      )}
      {onBack && !ex && (
        <div className="wk-tools" data-one>
          <button type="button" onClick={onBack}>
            Back to the plan
          </button>
        </div>
      )}
      <BigButton w={w} onClick={begin} disabled={!ex && !w} plain={!ex}>
        {ex ? "Start" : w ? "Finish" : "Pick one to start"}
      </BigButton>
    </>
  );
}

function NoteSheet({ open, onClose, name, value, before, onSave }: { open: boolean; onClose: () => void; name: string; value: string; before: string; onSave: (t: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => {
    if (open) setText(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={name}
      size="sm"
      footer={
        <Button
          variant="primary"
          size="lg"
          block
          onClick={() => {
            onSave(text.trim());
            onClose();
          }}
        >
          Save
        </Button>
      }
    >
      <TextArea data-autofocus autoFocus rows={3} maxLength={500} aria-label="Note" value={text} onChange={(e) => setText(e.target.value)} placeholder="Seat on 4, elbows in" />
      <p className="ui-small mt-2">{before && before !== value ? `Last time: ${before}` : "You'll see it here again next time."}</p>
    </Dialog>
  );
}
