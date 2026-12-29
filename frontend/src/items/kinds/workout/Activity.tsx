import { Bike, ChevronRight, Footprints, Minus, Plus, Users, Waves } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { Dialog } from "@/components/shared/Dialog";
import { SearchField } from "@/components/shared/Field";
import { Segmented } from "@/components/shared/Segmented";
import type { ItemHandle } from "@/items/useItem";
import { addDays, todayISO, uid } from "@/items/ui";
import { toast } from "@/store/toastStore";

import type { Ctx } from "./ctx";
import { Rolling } from "./Dial";
import { removeWorkout } from "./live";
import { HOW, nameOf } from "./say";
import { dayAt, isCardio, MAX_WORKOUTS } from "./science";
import type { How, Workout, WorkoutData } from "./types";
import { nowISO } from "./useGym";

export type Kind = "run" | "swim" | "class" | "ride" | "other";
export const KINDS: { id: Kind; label: string; icon: typeof Waves }[] = [
  { id: "run", label: "Run", icon: Footprints },
  { id: "swim", label: "Swim", icon: Waves },
  { id: "class", label: "Class", icon: Users },
  { id: "ride", label: "Ride", icon: Bike },
];
const START: Record<Kind, { id: string; minutes: number; km: number }> = {
  run: { id: "run", minutes: 30, km: 5 },
  swim: { id: "swimming", minutes: 30, km: 1 },
  class: { id: "yoga", minutes: 60, km: 0 },
  ride: { id: "cycling", minutes: 45, km: 12 },
  other: { id: "", minutes: 30, km: 0 },
};
const CLASSES = ["yoga", "pilates", "spin_class", "hiit", "boxing", "dance", "fitness_class"];

/** A run, a swim, a class: what, how long, and how it felt. */
export function Activity({ kind, onClose, item, ctx, also }: { kind: Kind | null; onClose: () => void; item: ItemHandle<WorkoutData>; ctx: Ctx; also: string }) {
  const [id, setId] = useState("");
  const [minutes, setMinutes] = useState(30);
  const [km, setKm] = useState(0);
  const [how, setHow] = useState<Exclude<How, "">>("steady");
  const [ago, setAgo] = useState("0");
  const [text, setText] = useState("");
  // As long and as far as the last time, else a middling one.
  const was = (exId: string, k: Kind) => {
    const last = ctx.hist.get(exId)?.at(-1)?.we.sets.at(-1);
    setMinutes(last?.seconds ? Math.max(5, 5 * Math.round(last.seconds / 300)) : START[k].minutes);
    setKm(last?.meters ? +(last.meters / 1000).toFixed(1) : START[k].km);
  };
  useEffect(() => {
    if (!kind) return;
    const first = kind === "class" ? CLASSES.map((c) => ({ c, last: ctx.hist.get(c)?.at(-1)?.workout.date ?? "" })).sort((a, b) => b.last.localeCompare(a.last))[0].c : START[kind].id;
    setId(first);
    was(first, kind);
    setHow("steady");
    setAgo("0");
    setText("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);
  const all = useMemo(() => ctx.lib.catalog.exercises.filter(isCardio), [ctx.lib]);
  const ex = id ? ctx.lib.get(id) : null;
  const far = ex?.log === "distance";
  const found = all.filter((x) => !text.trim() || [x.name, ...x.aliases].some((n) => n.toLowerCase().includes(text.trim().toLowerCase())));

  const save = () => {
    if (!ex) return;
    if (item.data.workouts.length >= MAX_WORKOUTS) return void toast.error("This file is full. Archive older workouts first: the button is at the top.");
    const day = addDays(todayISO(), -Number(ago));
    const at = ago === "0" ? nowISO() : dayAt(day);
    const made: Workout = {
      id: uid("w"),
      name: nameOf(ex),
      date: day,
      started_at: at,
      ended_at: at,
      duration_s: minutes * 60,
      how,
      exercises: [{ id: uid("e"), exercise_id: ex.id, sets: [{ id: uid("t"), type: "working", seconds: minutes * 60, meters: far && km ? km * 1000 : null, done: true, at }] }],
      notes: "",
      session_id: null,
      program_id: null,
      bodyweight_kg: item.data.settings.bodyweight_kg,
    };
    item.update((d) => {
      if (d.workouts.some((w) => w.id === made.id)) return;
      d.workouts.push(structuredClone(made));
      d.workouts.sort((a, b) => (a.date + (a.started_at ?? "")).localeCompare(b.date + (b.started_at ?? "")));
    });
    onClose();
    toast.success(also ? `Saved. ${also}` : "Saved", { action: { label: "Undo", onClick: () => item.update((d) => removeWorkout(d, made.id)) } });
  };

  const amount = (value: string, unit: string, less: () => void, more: () => void, names: [string, string]) => (
    <div className="wk-amount">
      <button type="button" className="wk-turn" aria-label={names[0]} onClick={less}>
        <Minus />
      </button>
      <span aria-live="polite">
        <Rolling value={value} />
        <small>{unit}</small>
      </span>
      <button type="button" className="wk-turn" aria-label={names[1]} onClick={more}>
        <Plus />
      </button>
    </div>
  );

  return (
    <Dialog
      open={!!kind}
      onClose={onClose}
      title={ex ? (kind === "class" ? "Class" : nameOf(ex)) : "What did you do?"}
      size="sm"
      footer={
        ex ? (
          <Button variant="primary" size="lg" block onClick={save}>
            Save
          </Button>
        ) : undefined
      }
    >
      {!ex ? (
        <>
          <SearchField value={text} onChange={setText} label="Search" placeholder="Tennis, walking, climbing…" />
          <ul className="wk-things">
            {found.map((x) => (
              <li key={x.id}>
                <button type="button" onClick={() => (setId(x.id), was(x.id, "other"))}>
                  {nameOf(x)}
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </button>
              </li>
            ))}
            {!found.length && (
              <li>
                <button type="button" onClick={() => (setId("sport"), was("sport", "other"))}>
                  Something else
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </button>
              </li>
            )}
          </ul>
        </>
      ) : (
        <div className="flex flex-col gap-4">
          {kind === "class" && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Which class">
              {CLASSES.map((c) => (
                <Chip key={c} active={c === id} onClick={() => setId(c)}>
                  {c === "fitness_class" ? "Another one" : nameOf(ctx.lib.get(c))}
                </Chip>
              ))}
            </div>
          )}
          <div>
            {amount(String(minutes), "minutes", () => setMinutes(Math.max(5, minutes - 5)), () => setMinutes(Math.min(1440, minutes + 5)), ["Shorter", "Longer"])}
            {far && amount(String(+km.toFixed(1)), "km", () => setKm(Math.max(0, +(km - 0.5).toFixed(1))), () => setKm(+(km + 0.5).toFixed(1)), ["Less far", "Farther"])}
          </div>
          <Segmented label="How it was" value={how} onChange={setHow} options={(["easy", "steady", "hard"] as const).map((h) => ({ value: h, label: HOW[h] }))} className="w-full" />
          <Segmented
            label="When"
            value={ago}
            onChange={setAgo}
            options={[
              { value: "0", label: "Today" },
              { value: "1", label: "Yesterday" },
            ]}
            className="w-full"
          />
        </div>
      )}
    </Dialog>
  );
}
