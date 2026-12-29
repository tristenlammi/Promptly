import { ArrowDown, ArrowUp, ChevronDown, Plus, Repeat2, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { Dialog } from "@/components/shared/Dialog";
import { Field, Select, TextArea, TextInput } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { MenuButton } from "@/components/shared/Menu";
import type { ItemHandle } from "@/items/useItem";
import { addDays, todayISO, uid } from "@/items/ui";
import { toast } from "@/store/toastStore";

import type { Ctx } from "./ctx";
import { swapped } from "./fit";
import { Few } from "./parts";
import { PickDialog } from "./Pick";
import { newRx } from "./plans";
import { inShort, kitOf, nameOf, sayDay, sayPlan, weekday } from "./say";
import { defaultRest, estimateMinutes, isCardio } from "./science";
import { SwapSheet } from "./SwapSheet";
import type { PlannedSession, Prescription, Routine, WorkoutData } from "./types";

export type Target = { kind: "session" | "routine"; id: string };

export const byDate = (a: { date: string; time?: string | null }, b: { date: string; time?: string | null }) => (a.date + (a.time ?? "")).localeCompare(b.date + (b.time ?? ""));

/** One planned session, or one of their own workouts: when, what is in it,
 *  and into the gym with it. */
export function SessionSheet({ target, onClose, item, ctx, onStart, onOpen }: { target: Target | null; onClose: () => void; item: ItemHandle<WorkoutData>; ctx: Ctx; onStart: (what: { session?: PlannedSession; routine?: Routine }) => void; onOpen: (t: Target) => void }) {
  const { data } = item;
  const s = data.settings;
  const today = todayISO();
  const session = target?.kind === "session" ? data.planned.find((p) => p.id === target.id) : undefined;
  const routine = target?.kind === "routine" ? data.routines.find((r) => r.id === target.id) : undefined;
  const node = session ?? routine;
  const [at, setAt] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [swapping, setSwapping] = useState<string | null>(null);
  const [other, setOther] = useState(false);
  useEffect(() => {
    setAt(null);
    setOther(false);
  }, [target?.id]);
  const ro = !item.canEdit || session?.status === "done";

  const edit = (fn: (n: PlannedSession | Routine) => void) =>
    item.update((d) => {
      const n = target?.kind === "session" ? d.planned.find((p) => p.id === target.id) : d.routines.find((r) => r.id === target?.id);
      if (n) fn(n);
      if (target?.kind === "session") d.planned.sort(byDate);
    });
  const editRx = (id: string, fn: (rx: Prescription) => void) => edit((n) => void n.exercises.filter((x) => x.id === id).forEach(fn));
  const drop = () => {
    if (!node || !target) return;
    const was = structuredClone(node);
    item.update((d) => {
      if (target.kind === "session") d.planned = d.planned.filter((p) => p.id !== target.id);
      else d.routines = d.routines.filter((r) => r.id !== target.id);
    });
    onClose();
    toast.success(`${node.name}: taken out`, {
      action: {
        label: "Undo",
        onClick: () =>
          item.update((d) => {
            if (target.kind === "routine") return void (d.routines.some((r) => r.id === was.id) || d.routines.push(was as Routine));
            if (!d.planned.some((p) => p.id === was.id)) d.planned.push(was as PlannedSession);
            d.planned.sort(byDate);
          }),
      },
    });
  };
  const keepIt = () => {
    if (!session) return;
    const id = uid("r");
    const exercises = session.exercises.map((x) => ({ ...x, id: uid("x"), load_kg: null }));
    item.update((d) => void (d.routines.some((r) => r.id === id) || d.routines.push({ id, name: session.name, notes: session.notes ?? "", exercises: structuredClone(exercises) })));
    toast.success("Saved with your own workouts", { action: { label: "Open", onClick: () => onOpen({ kind: "routine", id }) } });
  };
  const planFor = (day: string) => {
    if (!routine) return;
    const made: PlannedSession = { id: uid("s"), date: day, time: null, name: routine.name, notes: routine.notes, exercises: routine.exercises.map((x) => ({ ...x, id: uid("x") })), program_id: null, week: null, deload: false, status: "planned", workout_id: null };
    item.update((d) => {
      if (!d.planned.some((p) => p.id === made.id)) d.planned.push(structuredClone(made));
      d.planned.sort(byDate);
    });
    toast.success(`${routine.name}: ${sayDay(day)}`, { action: { label: "Undo", onClick: () => item.update((d) => void (d.planned = d.planned.filter((p) => p.id !== made.id))) } });
  };

  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i));
  const done = session?.workout_id ? data.workouts.find((w) => w.id === session.workout_id) : undefined;
  const swapRx = node?.exercises.find((x) => x.id === swapping);
  const when = (d: string) => (d === today ? "Today" : weekday(d, "short"));
  return (
    <>
      <Dialog
        open={!!node && !adding && !swapRx}
        onClose={onClose}
        title={node?.name}
        description={
          node &&
          [session && (session.status === "skipped" ? `Left out on ${sayDay(session.date)}` : sayDay(session.date)), done ? inShort(done, ctx.lib) : node.exercises.length ? `about ${estimateMinutes(node.exercises, ctx.lib, s)} minutes` : "Nothing in it yet"].filter(Boolean).join(", ")
        }
        size="lg"
        footer={
          !ro && node ? (
            <>
              <MenuButton
                label="More"
                placement="top-start"
                items={[
                  session?.status === "planned" && { label: "Leave it out this time", onSelect: () => edit((n) => void ((n as PlannedSession).status = "skipped")) },
                  session?.status === "skipped" && { label: "Put it back in", onSelect: () => edit((n) => void ((n as PlannedSession).status = "planned")) },
                  session && { label: "Keep it with my own workouts", onSelect: keepIt },
                  { type: "divider" },
                  { label: "Take it out", danger: true, icon: Trash2, onSelect: drop },
                ]}
              />
              <Button variant="primary" size="lg" className="flex-1" disabled={!!data.active || !node.exercises.length} onClick={() => onStart(session ? { session } : { routine })}>
                {data.active ? "A workout is still going" : session && session.date !== today ? "Do it today" : "Start"}
              </Button>
            </>
          ) : undefined
        }
      >
        {node && (
          <div tabIndex={-1} data-autofocus className="flex flex-col gap-5 outline-none">
            {!ro && (
              <div>
                <div className="wk-days" role="group" aria-label={session ? "Move it to" : "Plan it for"}>
                  {days.map((d) => (
                    <Chip key={d} active={session?.date === d} onClick={() => (session ? edit((n) => void Object.assign(n, { date: d, status: "planned" })) : planFor(d))}>
                      {when(d)}
                    </Chip>
                  ))}
                  <Chip active={other} onClick={() => setOther(!other)}>
                    {session ? "Another day, or a time" : "Another day"}
                  </Chip>
                </div>
                {other && (
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <Field label="Day">
                      <TextInput type="date" value={session?.date ?? ""} onChange={(e) => /^\d{4}-\d{2}-\d{2}$/.test(e.target.value) && (session ? edit((n) => void ((n as PlannedSession).date = e.target.value)) : planFor(e.target.value))} />
                    </Field>
                    {session && (
                      <Field label="Time, if you like">
                        <TextInput type="time" value={session.time ?? ""} onChange={(e) => edit((n) => void ((n as PlannedSession).time = /^\d{2}:\d{2}$/.test(e.target.value) ? e.target.value : null))} />
                      </Field>
                    )}
                  </div>
                )}
              </div>
            )}
            <ul className="wk-rxs">
              {node.exercises.map((rx, i) => (
                <Rx
                  key={rx.id}
                  rx={rx}
                  ctx={ctx}
                  item={item}
                  ro={ro}
                  open={at === rx.id}
                  onOpen={() => setAt(at === rx.id ? null : rx.id)}
                  onChange={(fn) => editRx(rx.id, fn)}
                  onMove={(by) =>
                    edit((n) => {
                      const j = n.exercises.findIndex((x) => x.id === rx.id);
                      const [x] = n.exercises.splice(j, 1);
                      n.exercises.splice(Math.max(0, j + by), 0, x);
                    })
                  }
                  first={!i}
                  last={i === node.exercises.length - 1}
                  onSwap={() => setSwapping(rx.id)}
                  onDrop={() => edit((n) => void (n.exercises = n.exercises.filter((x) => x.id !== rx.id)))}
                />
              ))}
            </ul>
            {!ro && (
              <Button className="self-start" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)}>
                Add an exercise
              </Button>
            )}
            {!ro && (
              <div className="grid gap-4">
                <Field label="Name">
                  <TextInput key={node.id} defaultValue={node.name} maxLength={80} onBlur={(e) => e.target.value.trim() && e.target.value !== node.name && edit((n) => void (n.name = e.target.value.trim()))} />
                </Field>
                <Field label="Note">
                  <TextArea key={node.id} rows={2} defaultValue={node.notes ?? ""} maxLength={1000} onBlur={(e) => e.target.value !== (node.notes ?? "") && edit((n) => void (n.notes = e.target.value))} />
                </Field>
              </div>
            )}
          </div>
        )}
      </Dialog>
      <PickDialog
        open={adding}
        title="Add an exercise"
        onClose={() => setAdding(false)}
        ctx={ctx}
        s={s}
        workouts={data.workouts}
        beside={node?.exercises.map((x) => x.exercise_id)}
        onPick={(ex) => {
          const rx = newRx(ex.id, ctx.lib);
          edit((n) => void (n.exercises.some((x) => x.id === rx.id) || n.exercises.push({ ...rx })));
          setAdding(false);
          setAt(rx.id);
        }}
        onMake={(c) => item.update((d) => void (d.exercises.some((x) => x.id === c.id) || d.exercises.push({ ...c })))}
      />
      {swapRx && (
        <SwapSheet
          open
          plan
          onClose={() => setSwapping(null)}
          data={data}
          ctx={ctx}
          ex={ctx.lib.get(swapRx.exercise_id)}
          inIt={node?.exercises.map((x) => x.exercise_id) ?? []}
          next={null}
          onSwap={(to) => {
            editRx(swapRx.id, (rx) => void Object.assign(rx, swapped(rx, to)));
            setSwapping(null);
          }}
        />
      )}
    </>
  );
}

function Rx({ rx, ctx, item, ro, open, first, last, onOpen, onChange, onMove, onSwap, onDrop }: { rx: Prescription; ctx: Ctx; item: ItemHandle<WorkoutData>; ro: boolean; open: boolean; first: boolean; last: boolean; onOpen: () => void; onChange: (fn: (rx: Prescription) => void) => void; onMove: (by: number) => void; onSwap: () => void; onDrop: () => void }) {
  const ex = ctx.lib.get(rx.exercise_id);
  const s = item.data.settings;
  const cardio = isCardio(ex);
  const [more, setMore] = useState(false);
  return (
    <li data-open={open || undefined}>
      <button type="button" className="wk-rx" aria-expanded={open} disabled={ro} onClick={onOpen}>
        <span className="min-w-0 flex-1">
          <b>{nameOf(ex)}</b>
          <span>
            {sayPlan(rx, ex)}
            {kitOf(ex) ? `, ${kitOf(ex).toLowerCase()}` : ""}
            {rx.superset ? `, together with the others marked ${rx.superset}` : ""}
          </span>
        </span>
        {!ro && <ChevronDown className="h-4 w-4" aria-hidden />}
      </button>
      {open && !ro && (
        <div className="wk-rx-in">
          <div className="wk-fews">
            <Few label="Sets" value={rx.sets} max={20} onChange={(v) => v && onChange((x) => void (x.sets = v))} />
            {ex.log === "duration" || ex.log === "distance" ? (
              <>
                {ex.log === "distance" && <Few label={cardio ? "Kilometres" : "Metres"} quiet="Any" value={rx.meters ? (cardio ? +(rx.meters / 1000).toFixed(2) : rx.meters) : null} min={cardio ? 0.5 : 5} max={cardio ? 1000 : 10_000} step={cardio ? 0.5 : 5} onChange={(v) => onChange((x) => void (x.meters = v === null ? null : cardio ? v * 1000 : v))} />}
                {(cardio || ex.log === "duration") && <Few label={cardio ? "Minutes" : "Seconds"} quiet="Any" value={rx.seconds ? (cardio ? Math.round(rx.seconds / 60) : rx.seconds) : null} min={1} max={cardio ? 1440 : 3600} step={5} onChange={(v) => onChange((x) => void (x.seconds = v === null ? null : cardio ? v * 60 : v))} />}
              </>
            ) : (
              <>
                <Few label="From" value={rx.reps_min} max={100} onChange={(v) => v && onChange((x) => void Object.assign(x, { reps_min: v, reps_max: Math.max(v, x.reps_max) }))} />
                <Few label="To" value={rx.reps_max} max={100} onChange={(v) => v && onChange((x) => void Object.assign(x, { reps_max: v, reps_min: Math.min(v, x.reps_min) }))} />
              </>
            )}
          </div>
          <div className="flex items-center">
            <Button variant="ghost" className="-ml-3" aria-expanded={more} onClick={() => setMore(!more)}>
              {more ? "Less" : "More"}
            </Button>
            <span className="flex-1" />
            <IconButton label="Earlier" icon={ArrowUp} disabled={first} onClick={() => onMove(-1)} />
            <IconButton label="Later" icon={ArrowDown} disabled={last} onClick={() => onMove(1)} />
            <IconButton label="Another exercise instead" icon={Repeat2} onClick={onSwap} />
            <IconButton label="Take it out" icon={Trash2} onClick={onDrop} />
          </div>
          {more && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Few label="Rest, seconds" quiet={String(defaultRest(ex, s))} value={rx.rest_s ?? null} min={0} max={900} step={15} onChange={(v) => onChange((x) => void (x.rest_s = v))} />
              <Few label="Drop sets after the last one" value={rx.drop_sets ?? 0} min={0} max={3} onChange={(v) => onChange((x) => void (x.drop_sets = v ?? 0))} />
              {ex.log === "weight_reps" && (
                <Field label="Warm-up">
                  <Select value={rx.warmup == null ? "auto" : rx.warmup ? "on" : "off"} onChange={(e) => onChange((x) => void (x.warmup = e.target.value === "auto" ? null : e.target.value === "on"))}>
                    <option value="auto">When it's the first big one</option>
                    <option value="on">Always</option>
                    <option value="off">Never</option>
                  </Select>
                </Field>
              )}
              <Field label="Taking turns with">
                <Select value={rx.superset ?? ""} onChange={(e) => onChange((x) => void (x.superset = e.target.value || null))}>
                  <option value="">Nothing, on its own</option>
                  {["A", "B", "C", "D"].map((c) => (
                    <option key={c} value={c}>
                      Everything marked {c}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="A word to yourself" className="sm:col-span-2">
                <TextInput defaultValue={rx.notes ?? ""} maxLength={300} onBlur={(e) => e.target.value !== (rx.notes ?? "") && onChange((x) => void (x.notes = e.target.value))} />
              </Field>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

