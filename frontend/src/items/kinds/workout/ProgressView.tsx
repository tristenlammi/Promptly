import { ChevronDown, ChevronRight, Dumbbell } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { EmptyState } from "@/components/shared/EmptyState";
import { SearchField } from "@/components/shared/Field";
import { MenuButton } from "@/components/shared/Menu";
import type { ItemHandle } from "@/items/useItem";
import { parseDay, todayISO, uid } from "@/items/ui";

import type { Ctx } from "./ctx";
import { Spark } from "./Line";
import { MuscleSheet } from "./MuscleSheet";
import { ENOUGH, headline, lastWeek, lifts, parts, sinceWhen, strength } from "./going";
import { dayOf, inShort, nameOf, plural, weekday } from "./say";
import { dayAt, MAX_WORKOUTS } from "./science";
import type { WorkoutData } from "./types";

const PAGE = 8;

/** How it's going: a sentence, the big lifts, each part of the body, and
 *  everything done before. */
export function ProgressView({ item, ctx, wide, onLift, onWorkout, onStart }: { item: ItemHandle<WorkoutData>; ctx: Ctx; wide: boolean; onLift: (id: string) => void; onWorkout: (id: string) => void; onStart: () => void }) {
  const { data, canEdit } = item;
  const s = data.settings;
  const { since, list } = useMemo(() => lifts(data, ctx), [ctx, data.workouts]); // eslint-disable-line react-hooks/exhaustive-deps
  const week = lastWeek(s);
  const body = useMemo(() => parts(data, ctx, week), [ctx, data.workouts, week]); // eslint-disable-line react-hooks/exhaustive-deps
  const [part, setPart] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [n, setN] = useState(PAGE);
  const [year, setYear] = useState("");
  const before = useMemo(() => {
    const newest = [...data.workouts].reverse();
    return year ? newest.filter((w) => w.date.slice(0, 4) <= year) : newest;
  }, [data.workouts, year]);
  const years = useMemo(() => [...new Set(data.workouts.map((w) => w.date.slice(0, 4)))].reverse(), [data.workouts]);

  const past = () => {
    const id = uid("w");
    const date = todayISO();
    item.update((d) => {
      if (d.workouts.length >= MAX_WORKOUTS || d.workouts.some((w) => w.id === id)) return;
      d.workouts.push({ id, name: "Workout", date, started_at: dayAt(date, 12), ended_at: dayAt(date, 13), duration_s: 3600, exercises: [], notes: "", session_id: null, program_id: null, bodyweight_kg: s.bodyweight_kg });
    });
    onWorkout(id);
  };

  if (!data.workouts.length)
    return (
      <EmptyState
        icon={<Dumbbell />}
        title="Nothing to see yet"
        description="After a workout or two you'll see here what is getting better."
        action={
          canEdit && (
            <Button variant="primary" onClick={onStart}>
              Start a workout
            </Button>
          )
        }
      />
    );

  let last = "";
  const months = (d: string) => parseDay(d).toLocaleDateString(undefined, { month: "long", ...(d.slice(0, 4) !== todayISO().slice(0, 4) ? { year: "numeric" } : {}) });
  const trained = body.some((x) => x.is !== "none");
  return (
    <div className="wk-prog" data-wide={wide || undefined}>
      <section>
        <h1 className="wk-title">{headline(data, list)}</h1>
        {list.length > 0 && <p className="wk-sub">{sinceWhen(since)}</p>}
        <ul className="wk-list wk-lifts">
          {list.map((x) => (
            <li key={x.ex.id}>
              <div>
                <button type="button" onClick={() => onLift(x.ex.id)}>
                  <span className="min-w-0 flex-1">
                    <b>{nameOf(x.ex)}</b>
                    <span>{x.now}</span>
                  </span>
                  <Spark values={x.line} />
                  <span className="wk-w wk-by" data-up={x.up || undefined}>
                    {x.say}
                  </span>
                </button>
              </div>
            </li>
          ))}
        </ul>
        {ctx.hist.size > list.length && (
          <Button variant="ghost" className="mt-1 -ml-3" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? "Fewer" : `All ${ctx.hist.size} exercises`}
          </Button>
        )}
        {all && <AllLifts ctx={ctx} data={data} onLift={onLift} />}
        <h2>Last week, by muscle</h2>
        {trained ? (
          <ul className="wk-parts">
            {body.map((x) => (
              <li key={x.id}>
                <button type="button" onClick={() => setPart(x.id)} aria-label={`${x.label}: ${ENOUGH[x.is]}. The numbers`}>
                  <b>{x.label}</b>
                  <i aria-hidden>
                    <span style={{ width: `${Math.max(x.share * 100, x.is === "none" ? 0 : 6)}%` }} />
                  </i>
                  <span>{ENOUGH[x.is]}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="wk-sub">No lifting last week.</p>
        )}
      </section>
      <section>
        <div className="wk-weekhead">
          <h2 className="flex-1">Before this</h2>
          {years.length > 1 && (
            <MenuButton label="Go to a year" className="wk-place" placement="bottom-end" items={years.map((y) => ({ label: y, checked: y === (year || years[0]), onSelect: () => (setYear(y === years[0] ? "" : y), setN(PAGE)) }))}>
              {year || years[0]}
              <ChevronDown className="h-4 w-4" aria-hidden />
            </MenuButton>
          )}
        </div>
        <ul className="wk-agenda">
          {before.slice(0, n).map((w) => {
            const head = months(w.date);
            const show = head !== last;
            last = head;
            return (
              <li key={w.id}>
                {show && <h3>{head}</h3>}
                <span className="wk-date">
                  {weekday(w.date, "short")}
                  <b>{dayOf(w.date)}</b>
                </span>
                <div>
                  <button type="button" onClick={() => onWorkout(w.id)}>
                    <span className="min-w-0 flex-1">
                      <b>{w.name}</b>
                      <span>{inShort(w, ctx.lib)}</span>
                    </span>
                    <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" aria-hidden />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
        <div className="mt-2 flex flex-wrap gap-2">
          {before.length > n && <Button onClick={() => setN(n + 30)}>Show more</Button>}
          {canEdit && (
            <Button variant="ghost" onClick={past}>
              Write one down from before
            </Button>
          )}
        </div>
        <p className="ui-small mt-4">{plural(data.workouts.length, "workout")} altogether</p>
      </section>
      <MuscleSheet part={part} week={week} onClose={() => setPart(null)} data={data} ctx={ctx} />
    </div>
  );
}

function AllLifts({ ctx, data, onLift }: { ctx: Ctx; data: WorkoutData; onLift: (id: string) => void }) {
  const [text, setText] = useState("");
  const rows = useMemo(
    () =>
      [...ctx.hist.entries()]
        .map(([id, h]) => ({ ex: ctx.lib.get(id), h }))
        .sort((a, b) => b.h[b.h.length - 1].workout.date.localeCompare(a.h[a.h.length - 1].workout.date)),
    [ctx],
  );
  const t = text.trim().toLowerCase();
  const shown = rows.filter(({ ex }) => !t || ex.name.toLowerCase().includes(t) || nameOf(ex).toLowerCase().includes(t));
  return (
    <>
      {rows.length > 12 && (
        <SearchField className="mb-1" label="Find an exercise" value={text} onChange={setText} />
      )}
      <ul className="wk-list wk-lifts">
        {shown.map(({ ex, h }) => (
          <li key={ex.id}>
            <div>
              <button type="button" onClick={() => onLift(ex.id)}>
                <span className="min-w-0 flex-1">
                  <b>{nameOf(ex)}</b>
                  <span>{h.length === 1 ? "Once" : `${h.length} times`}</span>
                </span>
                {h.length > 1 && <Spark values={h.slice(-14).map((x) => strength(x, ex, data.settings))} />}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
