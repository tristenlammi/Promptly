import { CalendarDays, Check, ChevronLeft, ChevronRight, Ellipsis, Plus, Sparkles, Square } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/shared/Button";
import { EmptyState } from "@/components/shared/EmptyState";
import { IconButton } from "@/components/shared/IconButton";
import { MenuButton } from "@/components/shared/Menu";
import type { ItemHandle } from "@/items/useItem";
import { addDays, todayISO, uid } from "@/items/ui";
import { toast } from "@/store/toastStore";

import { GOALS } from "./catalog";
import type { Ctx } from "./ctx";
import { weekOf } from "./days";
import { dayOf, inShort, lower, plural, sayClock, weekday } from "./say";
import { byDate, type Target } from "./SessionSheet";
import { estimateMinutes, fmtWeekRange, weekStartOf } from "./science";
import type { WorkoutData } from "./types";

const weeksIn = (week: string, first: string) => Math.round((Date.parse(`${week}T12:00:00Z`) - Date.parse(`${first}T12:00:00Z`)) / (7 * 86_400_000)) + 1;

/** The week, day by day, and what the plan is. */
export function PlanView({ item, ctx, wide, onOpen, onWorkout, onChoose, onSettings, onAsk }: { item: ItemHandle<WorkoutData>; ctx: Ctx; wide: boolean; onOpen: (t: Target) => void; onWorkout: (id: string) => void; onChoose: () => void; onSettings: () => void; onAsk: (text: string) => void }) {
  const { data, canEdit } = item;
  const s = data.settings;
  const today = todayISO();
  const now = weekStartOf(today, s);
  const [week, setWeek] = useState(now);
  const program = data.programs.find((p) => p.status === "active");
  const nth = program ? weeksIn(week, weekStartOf(program.start_date, s)) : 0;
  const at = program?.weeks[nth - 1];
  const next = program?.weeks[nth];
  const planned = data.planned.some((p) => p.status === "planned" && p.date >= today);
  const inWeek = data.planned.some((p) => p.date >= week && p.date < addDays(week, 7));

  const add = (date: string) => {
    const id = uid("s");
    item.update((d) => {
      if (d.planned.some((p) => p.id === id)) return;
      d.planned.push({ id, date, time: null, name: "Workout", notes: "", exercises: [], program_id: null, week: null, deload: false, status: "planned", workout_id: null });
      d.planned.sort(byDate);
    });
    onOpen({ kind: "session", id });
  };
  const own = () => {
    const id = uid("r");
    item.update((d) => void (d.routines.some((r) => r.id === id) || d.routines.push({ id, name: "My workout", notes: "", exercises: [] })));
    onOpen({ kind: "routine", id });
  };
  const stop = () => {
    if (!program) return;
    const gone = data.planned.filter((p) => p.program_id === program.id && p.status === "planned" && p.date >= today);
    item.update((d) => {
      for (const p of d.programs) if (p.id === program.id) p.status = "done";
      d.planned = d.planned.filter((p) => !(p.program_id === program.id && p.status === "planned" && p.date >= today));
    });
    toast.success(`${program.name}: stopped. What you did stays.`, {
      action: {
        label: "Undo",
        onClick: () =>
          item.update((d) => {
            for (const p of d.programs) if (p.id === program.id) p.status = "active";
            d.planned.push(...structuredClone(gone.filter((g) => !d.planned.some((p) => p.id === g.id))));
            d.planned.sort(byDate);
          }),
      },
    });
  };

  const about = !program ? "" : at ? `Week ${nth} of ${program.weeks.length}, ${at.deload ? "an easy one" : "building up"}` : "";
  return (
    <div className="wk-plan" data-wide={wide || undefined}>
      <section>
        <div className="wk-weekhead">
          <div className="min-w-0 flex-1">
            <h1 className="wk-title">{week === now ? "This week" : week === addDays(now, 7) ? "Next week" : fmtWeekRange(week)}</h1>
            <p className="wk-sub">{about || (week === now || week === addDays(now, 7) ? fmtWeekRange(week) : "")}</p>
          </div>
          <IconButton label="The week before" icon={ChevronLeft} onClick={() => setWeek(addDays(week, -7))} />
          <IconButton label="The week after" icon={ChevronRight} onClick={() => setWeek(addDays(week, 7))} />
        </div>
        {!planned && !inWeek && week >= now && canEdit ? (
          <EmptyState
            compact
            title="Nothing planned"
            description="Choose a plan that fits your days, or put something on a day yourself."
            action={
              <Button variant="primary" onClick={onChoose}>
                Choose a plan
              </Button>
            }
          />
        ) : null}
        <ul className="wk-agenda">
          {weekOf(week, data).map((d) => {
            const did = data.workouts.filter((w) => w.date === d);
            const plan = data.planned.filter((p) => p.date === d && p.status !== "done");
            return (
              <li key={d} data-now={d === today || undefined}>
                <span className="wk-date">
                  {weekday(d, "short")}
                  <b>{dayOf(d)}</b>
                </span>
                <div>
                  {did.map((w) => (
                    <button key={w.id} type="button" onClick={() => onWorkout(w.id)}>
                      <span className="min-w-0 flex-1">
                        <b>{w.name}</b>
                        <span>{inShort(w, ctx.lib)}</span>
                      </span>
                      <Check className="h-5 w-5" aria-label="Done" />
                    </button>
                  ))}
                  {plan.map((p) => (
                    <button key={p.id} type="button" data-quiet={p.status === "skipped" || (d < today && p.status === "planned") || undefined} onClick={() => onOpen({ kind: "session", id: p.id })}>
                      <span className="min-w-0 flex-1">
                        <b>{p.name}</b>
                        <span>
                          {p.status === "skipped"
                            ? "Left out"
                            : d < today
                              ? "Not done"
                              : [p.time ? sayClock(p.time) : "", p.exercises.length ? `${plural(p.exercises.length, "exercise")}, about ${estimateMinutes(p.exercises, ctx.lib, s)} minutes` : "Nothing in it yet"].filter(Boolean).join(", ")}
                        </span>
                      </span>
                      <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" aria-hidden />
                    </button>
                  ))}
                  {!did.length &&
                    !plan.length &&
                    (canEdit && d >= today ? (
                      <button type="button" className="wk-rest-day" aria-label={`Rest. Plan something on ${weekday(d)}`} onClick={() => add(d)}>
                        <span className="flex-1">{planned || inWeek ? "Rest" : "Nothing yet"}</span>
                        <Plus className="h-4 w-4" aria-hidden />
                      </button>
                    ) : (
                      <p className="wk-rest-day">Rest</p>
                    ))}
                </div>
              </li>
            );
          })}
        </ul>
        {next?.deload && week === now && (
          <p className="wk-aside">
            <b>Next week is an easy one.</b> Fewer sets and a little less weight, so your body catches up with the weeks before it. You come back stronger.
          </p>
        )}
      </section>
      <section>
        <h2>Your plan</h2>
        <dl className="wk-facts wk-facts-top">
          {program && (
            <div>
              <dt>Plan</dt>
              <dd>{program.name}</dd>
            </div>
          )}
          <div>
            <dt>Days</dt>
            <dd>{s.training_days.length ? s.training_days.map((i) => weekday(addDays("2026-01-05", i), "short")).join(", ") : `${s.days_per_week} a week`}</dd>
          </div>
          <div>
            <dt>Aim</dt>
            <dd>{GOALS.find((g) => g.value === s.goal)?.label}</dd>
          </div>
        </dl>
        {canEdit && (
          <div className="mt-3 flex flex-wrap gap-2">
            {planned ? (
              <>
                <Button leftIcon={<Sparkles className="h-4 w-4" />} onClick={() => onAsk("I'd like to change my plan: ")}>
                  Change it
                </Button>
                <Button variant="ghost" onClick={onChoose}>
                  A different one
                </Button>
              </>
            ) : (
              <>
                <Button onClick={onChoose}>Choose a plan</Button>
                <Button variant="ghost" leftIcon={<Sparkles className="h-4 w-4" />} onClick={() => onAsk("Make me a plan for the coming weeks: ")}>
                  Make one with me
                </Button>
              </>
            )}
            <MenuButton label="More about your plan" placement="bottom-end" className="wk-dots" items={[{ label: "Days and aim", icon: CalendarDays, onSelect: onSettings }, program && planned && { label: "Stop this plan", icon: Square, onSelect: stop }]}>
              <Ellipsis className="h-5 w-5" aria-hidden />
            </MenuButton>
          </div>
        )}
        <h2>Your own workouts</h2>
        {data.routines.length > 0 ? (
          <ul className="wk-list">
            {data.routines.map((r) => (
              <li key={r.id}>
                <div>
                  <button type="button" onClick={() => onOpen({ kind: "routine", id: r.id })}>
                    <span className="min-w-0 flex-1">
                      <b>{r.name}</b>
                      <span className="block truncate">{r.exercises.length ? r.exercises.slice(0, 4).map((x, i) => (i ? lower(ctx.lib.get(x.exercise_id).short ?? ctx.lib.get(x.exercise_id).name) : ctx.lib.get(x.exercise_id).short ?? ctx.lib.get(x.exercise_id).name)).join(", ") : "Nothing in it yet"}</span>
                    </span>
                    <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" aria-hidden />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="wk-sub">A workout you like can be kept here, to do again whenever.</p>
        )}
        {canEdit && (
          <Button variant="ghost" className="mt-1 -ml-3" leftIcon={<Plus className="h-4 w-4" />} onClick={own}>
            Make one
          </Button>
        )}
      </section>
    </div>
  );
}
