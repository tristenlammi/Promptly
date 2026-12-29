import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Field, TextArea, TextInput } from "@/components/shared/Field";
import { MenuButton } from "@/components/shared/Menu";
import type { ItemHandle } from "@/items/useItem";
import { todayISO, uid } from "@/items/ui";
import { toast } from "@/store/toastStore";

import type { Ctx } from "./ctx";
import { changeSet, removeWorkout } from "./live";
import { Few } from "./parts";
import { PickDialog } from "./Pick";
import { newRx } from "./plans";
import { HOW, inShort, isActivity, kitOf, nameOf, sayDay, saySet } from "./say";
import { dayAt, fmtBig, isCardio, isHard, newSetsFor, PR_LABEL, setType } from "./science";
import { SetSheet } from "./SetSheet";
import type { How, PlannedSession, Prescription, Routine, SetLog, Workout, WorkoutData } from "./types";
import { nowISO, useChange } from "./useGym";

/** The workout again, as something to do. */
export function asRoutine(w: Workout, name: string): Routine {
  return {
    id: uid("r"),
    name,
    notes: "",
    exercises: w.exercises.map((we): Prescription => {
      const hard = we.sets.filter(isHard);
      const reps = hard.map((x) => x.reps ?? 0).filter(Boolean);
      return {
        id: uid("x"),
        exercise_id: we.exercise_id,
        sets: Math.max(1, hard.filter((x) => setType(x) !== "drop").length),
        reps_min: we.rx?.reps_min ?? (reps.length ? Math.max(1, Math.min(...reps)) : 1),
        reps_max: we.rx?.reps_max ?? (reps.length ? Math.max(...reps) : 1),
        seconds: hard[0]?.seconds ?? null,
        meters: hard[0]?.meters ?? null,
        load_kg: null,
        load_pct: null,
        rest_s: we.rest_s ?? null,
        superset: we.superset ?? null,
        warmup: null,
        drop_sets: Math.min(3, hard.filter((x) => setType(x) === "drop").length),
        notes: "",
      };
    }),
  };
}

/** One finished workout: every set of it, to look at and put right. */
export function WorkoutSheet({ id, onClose, item, ctx, onAgain }: { id: string | null; onClose: () => void; item: ItemHandle<WorkoutData>; ctx: Ctx; onAgain: (r: Routine) => void }) {
  const { data, canEdit } = item;
  const s = data.settings;
  const w = id ? data.workouts.find((x) => x.id === id) : undefined;
  const change = useChange(item, id ?? undefined);
  const [fix, setFix] = useState<{ we: string; set: SetLog; n: number } | null>(null);
  const [adding, setAdding] = useState(false);
  const [more, setMore] = useState(false);
  useEffect(() => setMore(!!w && !w.exercises.length), [id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!w) return <Dialog open={false} onClose={onClose} />;
  const activity = isActivity(w, ctx.lib);
  const volume = w.exercises.reduce((n, we) => (ctx.lib.get(we.exercise_id).log === "weight_reps" ? n + we.sets.filter(isHard).reduce((m, x) => m + (x.kg ?? 0) * (x.reps ?? 0), 0) : n), 0);
  const prs = ctx.prs.get(w.id) ?? [];

  // Written down later and left empty: it was never one.
  const close = () => {
    if (canEdit && !w.exercises.length && !w.notes?.trim()) item.update((d) => void (d.workouts = d.workouts.filter((x) => x.id !== w.id || x.exercises.length > 0)));
    onClose();
  };
  const drop = () => {
    const was = structuredClone(w);
    const session: PlannedSession | undefined = data.planned.find((p) => p.workout_id === w.id);
    item.update((d) => removeWorkout(d, was.id));
    onClose();
    toast.success(`${was.name}: taken out, also where it was ticked`, {
      action: {
        label: "Undo",
        onClick: () =>
          item.update((d) => {
            if (d.workouts.some((x) => x.id === was.id)) return;
            d.workouts.push(structuredClone(was));
            d.workouts.sort((a, b) => (a.date + (a.started_at ?? "")).localeCompare(b.date + (b.started_at ?? "")));
            for (const p of d.planned) if (p.id === session?.id) Object.assign(p, { status: "done", workout_id: was.id });
          }),
      },
    });
  };
  const keep = () => {
    const r = asRoutine(w, w.name);
    item.update((d) => void (d.routines.some((x) => x.id === r.id) || d.routines.push(structuredClone(r))));
    toast.success("Kept with your own workouts, under Plan");
  };
  const toDay = (day: string) =>
    change((x, d) => {
      const move = (iso: string | null | undefined, h: number) => (iso ? day + iso.slice(10) : dayAt(day, h));
      x.started_at = move(x.started_at, 12);
      x.ended_at = move(x.ended_at, 13);
      x.date = day;
      d.workouts.sort((a, b) => (a.date + (a.started_at ?? "")).localeCompare(b.date + (b.started_at ?? "")));
    });

  return (
    <>
      <Dialog
        open={!!w && !adding && !fix}
        onClose={close}
        title={w.name}
        description={[sayDay(w.date), inShort(w, ctx.lib)].filter(Boolean).join(", ")}
        size="lg"
        footer={
          canEdit ? (
            <>
              <MenuButton label="More" placement="top-start" items={[!activity && w.exercises.length > 0 && { label: "Keep it with my own workouts", onSelect: keep }, { label: "Take it out", icon: Trash2, danger: true, onSelect: drop }]} />
              <span className="flex-1" />
              {!activity && w.exercises.length > 0 && !data.active && (
                <Button size="lg" onClick={() => onAgain(asRoutine(w, w.name))}>
                  Do it again
                </Button>
              )}
              <Button variant="primary" size="lg" onClick={close}>
                Done
              </Button>
            </>
          ) : undefined
        }
      >
        <div tabIndex={-1} data-autofocus className="flex flex-col gap-5 outline-none">
          <ul className="wk-did">
            {w.exercises.map((we) => {
              const ex = ctx.lib.get(we.exercise_id);
              const best = prs.filter((p) => p.exerciseId === we.exercise_id);
              return (
                <li key={we.id}>
                  <h3>
                    <span className="min-w-0 flex-1">
                      <b>{nameOf(ex)}</b>
                      <span>{[kitOf(ex), best.length ? "a best of yours" : ""].filter(Boolean).join(", ")}</span>
                    </span>
                    {canEdit && <MenuButton label={`${nameOf(ex)}: more`} items={[{ label: "Take it out", icon: Trash2, danger: true, onSelect: () => change((x) => void (x.exercises = x.exercises.filter((y) => y.id !== we.id))) }]} />}
                  </h3>
                  <div className="wk-sets">
                    {we.sets.map((x, i) => (
                      <button key={x.id} type="button" disabled={!canEdit} data-warm={!isHard(x) || undefined} aria-label={`${isHard(x) ? "Set" : "Warm-up"} ${i + 1}: ${saySet(x, ex, s, true)}. Change it`} onClick={() => setFix({ we: we.id, set: x, n: i + 1 })}>
                        {saySet(x, ex, s)}
                      </button>
                    ))}
                    {canEdit && !isCardio(ex) && (
                      <button
                        type="button"
                        className="wk-more"
                        aria-label="One more set"
                        onClick={() => {
                          const last = we.sets.at(-1);
                          const made: SetLog = { ...(last ?? {}), id: uid("t"), type: "working", done: true, at: last?.at ?? w.ended_at ?? nowISO() };
                          change((y) => void y.exercises.find((e) => e.id === we.id)?.sets.push({ ...made }));
                        }}
                      >
                        <Plus className="h-5 w-5" />
                      </button>
                    )}
                  </div>
                  {we.notes && <p className="ui-small mt-2">{we.notes}</p>}
                </li>
              );
            })}
          </ul>
          {!w.exercises.length && <p className="text-[var(--text-muted)]">What did you do?</p>}
          {canEdit && !activity && (
            <Button className="self-start" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)}>
              Add an exercise
            </Button>
          )}
          {w.notes && !more && <p>{w.notes}</p>}
          <Button variant="ghost" className="-ml-3 self-start" aria-expanded={more} onClick={() => setMore(!more)}>
            {more ? "Less" : canEdit ? "Day, name and numbers" : "The numbers"}
          </Button>
          {more && (
            <div className="flex flex-col gap-4">
              {canEdit && (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Name">
                      <TextInput defaultValue={w.name} maxLength={80} onBlur={(e) => e.target.value.trim() && change((x) => void (x.name = e.target.value.trim()))} />
                    </Field>
                    <Field label="Day">
                      <TextInput type="date" value={w.date} max={todayISO()} onChange={(e) => /^\d{4}-\d{2}-\d{2}$/.test(e.target.value) && e.target.value <= todayISO() && toDay(e.target.value)} />
                    </Field>
                  </div>
                  <div className="flex flex-wrap items-end gap-4">
                    <Few label="Minutes" value={w.duration_s ? Math.round(w.duration_s / 60) : null} quiet="Not known" max={1440} step={5} onChange={(v) => change((x) => void (x.duration_s = v ? v * 60 : null))} />
                    {activity && (
                      <div className="flex gap-2" role="group" aria-label="How it was">
                        {(Object.keys(HOW) as Exclude<How, "">[]).map((h) => (
                          <Button key={h} aria-pressed={w.how === h} variant={w.how === h ? "secondary" : "ghost"} onClick={() => change((x) => void (x.how = h))}>
                            {HOW[h]}
                          </Button>
                        ))}
                      </div>
                    )}
                  </div>
                  <Field label="Note">
                    <TextArea rows={2} defaultValue={w.notes ?? ""} maxLength={2000} onBlur={(e) => e.target.value !== (w.notes ?? "") && change((x) => void (x.notes = e.target.value))} />
                  </Field>
                </>
              )}
              {(volume > 0 || prs.length > 0) && (
                <dl className="wk-facts wk-facts-top">
                  {volume > 0 && (
                    <div>
                      <dt>Lifted altogether (volume)</dt>
                      <dd>{fmtBig(volume, s)}</dd>
                    </div>
                  )}
                  {prs.slice(0, 8).map((p, i) => (
                    <div key={i}>
                      <dt>{nameOf(ctx.lib.get(p.exerciseId))}</dt>
                      <dd>Best {PR_LABEL[p.kind]}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          )}
        </div>
      </Dialog>
      <SetSheet
        past
        set={fix?.set ?? null}
        n={fix?.n ?? 0}
        ex={ctx.lib.get(w.exercises.find((x) => x.id === fix?.we)?.exercise_id ?? w.exercises[0]?.exercise_id ?? "bench_press")}
        s={s}
        onClose={() => setFix(null)}
        onChange={(v) => fix && change((x) => changeSet(x, fix.we, fix.set.id, v))}
        onDrop={() => {
          if (!fix) return;
          change((x) => {
            for (const we of x.exercises) if (we.id === fix.we) we.sets = we.sets.filter((y) => y.id !== fix.set.id);
            x.exercises = x.exercises.filter((we) => we.sets.length > 0);
          });
          setFix(null);
        }}
      />
      <PickDialog
        open={adding}
        title="Add an exercise"
        onClose={() => setAdding(false)}
        ctx={ctx}
        s={s}
        workouts={data.workouts}
        beside={w.exercises.map((x) => x.exercise_id)}
        onPick={(ex) => {
          const at = w.ended_at ?? w.started_at ?? dayAt(w.date);
          const hist = ctx.hist.get(ex.id);
          const sets = newSetsFor(ex, newRx(ex.id, ctx.lib), hist, s, uid, { warm: false }).map(({ suggest_kg, ...x }): SetLog => ({ ...x, kg: x.kg ?? suggest_kg ?? null, reps: x.reps ?? (ex.log === "duration" || ex.log === "distance" ? null : 8), done: true, at }));
          const made = { id: uid("e"), exercise_id: ex.id, sets, notes: "", superset: null, rest_s: null, rx: null };
          change((x) => void (x.exercises.some((y) => y.id === made.id) || x.exercises.push(structuredClone(made))));
          setAdding(false);
        }}
        onMake={(c) => item.update((d) => void (d.exercises.some((x) => x.id === c.id) || d.exercises.push({ ...c })))}
      />
    </>
  );
}
