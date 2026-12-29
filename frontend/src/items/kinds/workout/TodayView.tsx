import { Check, ChevronDown, ChevronRight, CircleEllipsis, MapPin, Shuffle } from "lucide-react";
import { useMemo } from "react";

import { Button } from "@/components/shared/Button";
import { MenuButton } from "@/components/shared/Menu";
import { Segmented } from "@/components/shared/Segmented";
import type { ItemHandle } from "@/items/useItem";
import { parseDay } from "@/items/ui";

import { KINDS, type Kind } from "./Activity";
import type { Ctx } from "./ctx";
import { lifted, now, weekOf } from "./days";
import { fit, goToPlace, minutesToday, placeNow, placesOf, times } from "./fit";
import { clock, dayOf, inShort, isActivity, kitOf, lower, nameOf, plural, sayClock, sayDay, sayPlan, setsIn, weekday } from "./say";
import { estimateMinutes, fmtW, isHard, lastSession, prefill } from "./science";
import type { Exercise, PlannedSession, Prescription, WorkoutData } from "./types";
import { useSecond } from "@/clock/now";

export interface TodayProps {
  item: ItemHandle<WorkoutData>;
  ctx: Ctx;
  isPhone: boolean;
  wide: boolean;
  onStart: (session: PlannedSession) => void;
  onFly: () => void;
  onBack: () => void;
  onActivity: (k: Kind) => void;
  onPlaces: () => void;
  onSession: (id: string) => void;
  onWorkout: (id: string) => void;
  onExercise: (id: string) => void;
  onPlan: () => void;
}

export function TodayView(p: TodayProps) {
  const { item, ctx, isPhone, wide } = p;
  const { data, canEdit } = item;
  const s = data.settings;
  const n = now(data);
  const minutes = minutesToday(data, n.today);
  const did = data.workouts.filter((w) => w.date === n.today);
  const done = lifted(data, ctx, n.today).at(-1) ?? did.at(-1) ?? null;
  const session = n.session;
  // Lifting first: a run doesn't take the planned session's place.
  const showPlan = !!session;
  const planned = data.planned.some((x) => x.status === "planned" && x.date >= n.today);
  const title = data.active ? data.active.name : session ? session.name : done ? `${done.name}, done` : planned ? "Rest day" : "Ready when you are";
  const rows = useMemo(() => (session ? fitted(data, ctx, session, minutes) : []), [ctx, data, minutes, session]);
  const left = rows.filter((r) => !r.out);
  const long = session ? estimateMinutes(left.map((r) => r.rx), ctx.lib, s) : 0;
  const places = placesOf(s);
  const here = placeNow(s);
  // The plan as it is comes first, by its real length when that is more than
  // the usual time; then what it can be made shorter to.
  const whole = useMemo(() => (session ? estimateMinutes(fit(data, ctx.lib, session.exercises).exercises, ctx.lib, s) : 0), [ctx.lib, data, s, session]);
  const usual = times(s);
  const choice = whole > usual[0] * 1.1 ? [5 * Math.round(whole / 5), ...usual] : usual;

  const goes = data.active && <Going item={item} onBack={p.onBack} />;
  const fly = canEdit && !data.active && (
    <Button size="lg" variant={session || done ? "secondary" : "primary"} leftIcon={<Shuffle className="h-5 w-5" />} onClick={p.onFly} block={!session}>
      {session ? "Pick as I go" : done ? "Some more, picking as I go" : "Start, and pick as I go"}
    </Button>
  );
  const start = canEdit && !data.active && (
    <div className="wk-start" data-two={session ? "" : undefined}>
      {session && (
        <Button size="lg" variant="primary" onClick={() => p.onStart(session)}>
          Start
        </Button>
      )}
      {fly}
    </div>
  );

  return (
    <div className="wk-today" data-wide={wide || undefined}>
      <section>
        <Week {...p} today={n.today} />
        {goes}
        {!data.active && (
          <>
            <h1 className="wk-title">{title}</h1>
            <p className="wk-sub">
              {session ? (
                [did.length ? `${did.map((w) => w.name).join(" and ")} is in.` : "", session.time ? `At ${sayClock(session.time)}, about ${long} minutes` : `About ${long} minutes`, session.deload ? "an easy one" : ""].filter(Boolean).join(did.length ? " " : ", ")
              ) : done ? (
                <button type="button" onClick={() => p.onWorkout(done.id)}>
                  {inShort(done, ctx.lib)}
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </button>
              ) : planned ? (
                n.next[0] && `${n.next[0].name} ${sayDay(n.next[0].date) === "Tomorrow" ? "tomorrow" : `on ${sayDay(n.next[0].date)}`}`
              ) : (
                "Pick one exercise, do it, pick the next."
              )}
            </p>
          </>
        )}
        {showPlan && !data.active && (
          <>
            <div className="wk-where">
              <MenuButton
                label="Where you are"
                placement="bottom-start"
                className="wk-place"
                items={[
                  ...places.map((x) => ({ label: x.name, checked: x.id === here.id, onSelect: () => item.update((d) => goToPlace(d.settings, x.id)) })),
                  { type: "divider" as const },
                  { label: places.length > 1 ? "What's there" : "Another place", onSelect: p.onPlaces },
                ]}
              >
                <MapPin className="h-4 w-4" aria-hidden />
                {here.name}
                <ChevronDown className="h-4 w-4" aria-hidden />
              </MenuButton>
              {choice.length > 1 && (
                <Segmented
                  label="How long you have"
                  value={String(minutes && choice.includes(minutes) ? minutes : choice[0])}
                  onChange={(v) => item.update((d) => void (d.today = Number(v) === choice[0] ? null : { date: n.today, minutes: Number(v) }))}
                  options={choice.map((m, i) => ({ value: String(m), label: i === choice.length - 1 ? `${m} min` : String(m) }))}
                />
              )}
            </div>
            <ul className="wk-list">
              {rows.map((r) => (
                <li key={r.rx.id} data-out={r.out || undefined} aria-hidden={r.out || undefined}>
                  <div>
                    <button type="button" tabIndex={r.out ? -1 : undefined} onClick={() => p.onExercise(r.ex.id)}>
                      <span className="min-w-0 flex-1">
                        <b>{nameOf(r.ex)}</b>
                        <span>
                          {sayPlan(r.rx, r.ex)}
                          {r.instead ? `, instead of ${lower(nameOf(r.instead))}` : kitOf(r.ex) ? `, ${kitOf(r.ex).toLowerCase()}` : ""}
                        </span>
                      </span>
                      {r.kg && (
                        <span className="wk-w">
                          {r.kg}
                          {r.up && <small>{r.up}</small>}
                        </span>
                      )}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            {canEdit && (
              <Button variant="ghost" className="-ml-3 mt-1" onClick={() => p.onSession(session!.id)}>
                Change it
              </Button>
            )}
          </>
        )}
        {!isPhone && start}
      </section>
      <section>
        {canEdit && (
          <>
            <h2>Something else today?</h2>
            <div className="wk-kinds">
              {[...KINDS, { id: "other" as Kind, label: "Other", icon: CircleEllipsis }].map((k) => (
                <button key={k.id} type="button" onClick={() => p.onActivity(k.id)}>
                  <k.icon aria-hidden />
                  {k.label}
                </button>
              ))}
            </div>
          </>
        )}
        {(n.next.length > 0 || n.open) && (
          <>
            <h2>Next</h2>
            <ul className="wk-list">
              {n.open && <NextRow x={n.open} when={`${weekday(n.open.date)}, still open`} onOpen={p.onSession} />}
              {n.next.map((x) => (
                <NextRow key={x.id} x={x} when={sayDay(x.date)} onOpen={p.onSession} />
              ))}
            </ul>
          </>
        )}
        {!planned && canEdit && (
          <div className="wk-noplan">
            <h2>A plan for the week</h2>
            <p>Which days, and what on each. The weights follow from what you lift.</p>
            <Button onClick={p.onPlan}>Choose a plan</Button>
          </div>
        )}
      </section>
      {isPhone && start && <div className="wk-float">{start}</div>}
    </div>
  );
}

const NextRow = ({ x, when, onOpen }: { x: PlannedSession; when: string; onOpen: (id: string) => void }) => (
  <li>
    <div>
      <button type="button" onClick={() => onOpen(x.id)}>
        <span className="min-w-0 flex-1">
          <b>{x.name}</b>
          <span>{[when, x.time && sayClock(x.time)].filter(Boolean).join(", ")}</span>
        </span>
        <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" aria-hidden />
      </button>
    </div>
  </li>
);

/** The seven days: done is full, planned is a ring. */
function Week({ item, ctx, today, onWorkout, onSession }: TodayProps & { today: string }) {
  const { data } = item;
  return (
    <div className="wk-week" role="group" aria-label="This week">
      {weekOf(today, data).map((d) => {
        const did = data.workouts.filter((w) => w.date === d);
        const plan = data.planned.find((x) => x.date === d && x.status === "planned");
        const best = did.find((w) => !isActivity(w, ctx.lib)) ?? did[0];
        const said = best ? `${did.map((w) => w.name).join(", ")}, done` : plan ? plan.name : "nothing planned";
        const face = (
          <>
            {weekday(d, "narrow")}
            <i data-is={best ? "done" : plan ? "plan" : undefined}>{best && <Check aria-hidden />}</i>
          </>
        );
        const label = `${parseDay(d).toLocaleDateString(undefined, { weekday: "long" })} ${dayOf(d)}: ${said}`;
        return best || plan ? (
          <button key={d} type="button" aria-label={label} data-now={d === today || undefined} onClick={() => (best ? onWorkout(best.id) : onSession(plan!.id))}>
            {face}
          </button>
        ) : (
          <span key={d} role="img" aria-label={label} data-now={d === today || undefined}>
            {face}
          </span>
        );
      })}
    </div>
  );
}

/** A workout that was put aside. */
function Going({ item, onBack }: { item: ItemHandle<WorkoutData>; onBack: () => void }) {
  const w = item.data.active!;
  const at = useSecond();
  const rest = w.rest_until ? (Date.parse(w.rest_until) - Math.max(at, Date.now() - 999)) / 1000 : 0;
  return (
    <div className="wk-going">
      <h1 className="wk-title">{w.name}</h1>
      <p className="wk-sub">
        {rest > 0 ? `Resting, ${clock(Math.ceil(rest))} left` : `Still going, ${plural(setsIn(w), "set")} done. Everything is kept.`}
      </p>
      <Button size="lg" variant="primary" block onClick={onBack}>
        Back to it
      </Button>
    </div>
  );
}

/* --------------------------------------------- the session, as it will be */

interface Row {
  rx: Prescription;
  ex: Exercise;
  out: boolean;
  instead: Exercise | null;
  kg: string;
  up: string;
}

/** The planned exercises, in their place also when there's no time for them,
 *  so the list can close up. */
export function fitted(data: WorkoutData, ctx: Ctx, session: PlannedSession, minutes: number | null): Row[] {
  const s = data.settings;
  const { exercises } = fit(data, ctx.lib, session.exercises, minutes);
  const by = new Map(exercises.map((x) => [x.id, x]));
  return session.exercises.map((was) => {
    const rx = by.get(was.id) ?? was;
    const ex = ctx.lib.get(rx.exercise_id);
    const hist = ctx.hist.get(ex.id);
    const kg = ex.log === "weight_reps" || ex.log === "assisted" ? prefill(ex, rx, hist, s, !!session.deload, false) : null;
    const last = Math.max(0, ...(lastSession(hist)?.we.sets.filter(isHard).map((x) => x.kg ?? 0) ?? []));
    return {
      rx,
      ex,
      out: !by.has(was.id),
      instead: rx.exercise_id !== was.exercise_id ? ctx.lib.get(was.exercise_id) : null,
      kg: kg ? fmtW(kg, s) : "",
      up: kg && last && ex.log === "weight_reps" && kg > last + 0.01 && !session.deload ? `up ${fmtW(+(kg - last).toFixed(3), s, false)}` : "",
    };
  });
}
