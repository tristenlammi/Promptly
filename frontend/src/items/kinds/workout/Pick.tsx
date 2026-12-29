import { Plus } from "lucide-react";
import { useDeferredValue, useMemo, useState, type ReactNode } from "react";

import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { Dialog } from "@/components/shared/Dialog";
import { SearchField } from "@/components/shared/Field";

import { recentIds, type Ctx } from "./ctx";
import { placeNow } from "./fit";
import { groupOf, GROUPS, labelOf } from "./muscles";
import { OwnExercise } from "./OwnExercise";
import { daysAgo, kitOf, musclesOf, nameOf, saySets, upper } from "./say";
import { isAvailable, lastSession } from "./science";
import type { CustomExercise, Exercise, Settings, Workout } from "./types";

/** How well a name fits what was typed: 0 not at all. */
function fits(ex: Exercise, words: string[]): number {
  const names = [ex.short ?? "", ex.name, ...ex.aliases].map((x) => x.toLowerCase());
  const all = [...names, musclesOf(ex.primary), kitOf(ex).toLowerCase(), labelOf(groupOf(ex)).toLowerCase()].join(" ");
  if (!words.every((w) => all.includes(w))) return 0;
  const said = words.join(" ");
  if (names.some((n) => n === said)) return 4;
  if (names.some((n) => n.startsWith(said))) return 3;
  return names.some((n) => words.every((w) => n.includes(w))) ? 2 : 1;
}

/** For who has done nothing yet: the whole body, machines and dumbbells before
 *  the bar, and something for a room without any of it. */
const FIRST = ["leg_press", "machine_chest_press", "lat_pulldown", "goblet_squat", "db_bench", "seated_cable_row", "db_shoulder_press", "pushup", "bodyweight_squat", "glute_bridge", "plank"];

/** What to show and in which order. ``beside`` are the exercises of now: what
 *  they usually did together with those comes first. */
function found(ctx: Ctx, s: Settings, { text, group, not, beside, workouts }: { text: string; group: string | null; not: Set<string>; beside: string[]; workouts: Workout[] }): { lately: Exercise[]; rest: Exercise[] } {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const all = ctx.lib.list.filter((ex) => !ex.archived && !not.has(ex.id) && (!group || groupOf(ex) === group) && !(s.avoid_exercises ?? []).includes(ex.id));
  if (words.length) {
    const hits = all.map((ex) => [fits(ex, words), ex] as const).filter(([n]) => n > 0);
    return { lately: [], rest: hits.sort((a, b) => b[0] - a[0] || Number(ctx.hist.has(b[1].id)) - Number(ctx.hist.has(a[1].id)) || nameOf(a[1]).localeCompare(nameOf(b[1]))).map((x) => x[1]) };
  }
  const here = all.filter((ex) => isAvailable(ex, s) && (group === "cardio" || !ex.class));
  const byId = new Map(here.map((ex) => [ex.id, ex]));
  const together = new Map<string, number>();
  if (beside.length)
    for (const w of workouts.slice(-40)) {
      const ids = w.exercises.map((x) => x.exercise_id);
      if (ids.some((id) => beside.includes(id))) for (const id of ids) together.set(id, (together.get(id) ?? 0) + 1);
    }
  const recent = recentIds(ctx, 60).filter((id) => byId.has(id) && !beside.includes(id));
  if (together.size) recent.sort((a, b) => (together.get(b) ?? 0) - (together.get(a) ?? 0));
  const from = ctx.hist.size || group ? recent.slice(0, group ? 6 : 10) : FIRST.filter((id) => byId.has(id) && !beside.includes(id)).slice(0, 7);
  const lately = from.flatMap((id) => byId.get(id) ?? []);
  const shown = new Set(lately.map((x) => x.id));
  return { lately, rest: here.filter((x) => !shown.has(x.id)).sort((a, b) => Number(b.compound) - Number(a.compound) || nameOf(a).localeCompare(nameOf(b))) };
}

/**
 * Find an exercise: by name, by what it's for, or one done lately. Used on the
 * spot at the gym, in a plan, and for "something else" when one is taken.
 */
export function PickList({ ctx, s, workouts, not, beside = [], chosen, onPick, onMake, start = null }: { ctx: Ctx; s: Settings; workouts: Workout[]; not?: string[]; beside?: string[]; chosen?: string | null; onPick: (ex: Exercise) => void; onMake?: (c: CustomExercise) => void; start?: string | null }) {
  const [text, setText] = useState("");
  const [group, setGroup] = useState<string | null>(start);
  const [making, setMaking] = useState(false);
  const typed = useDeferredValue(text);
  const { lately, rest } = useMemo(() => found(ctx, s, { text: typed, group, not: new Set(not), beside, workouts }), [ctx, s, typed, group, not, beside, workouts]);
  const row = (ex: Exercise) => <PickRow key={ex.id} ex={ex} ctx={ctx} s={s} on={chosen === ex.id} onPick={() => onPick(ex)} />;
  const shown = typed.trim() ? rest.slice(0, 60) : rest;
  return (
    <div className="wk-pick">
      <SearchField value={text} onChange={setText} label="Search" placeholder="Bench, curl, legs…" />
      <div className="wk-groups" role="group" aria-label="For which part">
        {[...GROUPS, { id: "cardio", label: "Cardio" }].map((g) => (
          <Chip key={g.id} active={group === g.id} onClick={() => setGroup(group === g.id ? null : g.id)}>
            {g.label}
          </Chip>
        ))}
      </div>
      {lately.length > 0 && (
        <>
          <h3>{!ctx.hist.size ? "Good to start with" : beside.length ? "You often do" : "Lately"}</h3>
          <ul>{lately.map(row)}</ul>
        </>
      )}
      {shown.length > 0 && (
        <>
          {lately.length > 0 && <h3>{group ? `All for ${labelOf(group).toLowerCase()}` : "All"}</h3>}
          <ul>{shown.map(row)}</ul>
        </>
      )}
      {!shown.length && !lately.length && <p className="wk-none">Nothing by that name.</p>}
      {onMake && (
        <button type="button" className="wk-own" onClick={() => setMaking(true)}>
          <Plus className="h-4 w-4" />
          {typed.trim() ? `Make "${typed.trim()}" your own exercise` : "Make your own exercise"}
        </button>
      )}
      {onMake && (
        <OwnExercise
          open={making}
          name={upper(typed.trim())}
          lib={ctx.lib}
          onClose={() => setMaking(false)}
          onSave={(c) => {
            setMaking(false);
            setText("");
            onMake(c);
          }}
        />
      )}
    </div>
  );
}

function PickRow({ ex, ctx, s, on, onPick }: { ex: Exercise; ctx: Ctx; s: Settings; on: boolean; onPick: () => void }) {
  const last = lastSession(ctx.hist.get(ex.id));
  const here = isAvailable(ex, s);
  const kit = kitOf(ex);
  return (
    <li>
      <button type="button" className="wk-row" data-on={on || undefined} aria-pressed={on} onClick={onPick}>
        <span className="wk-row-t">
          <b>{nameOf(ex)}</b>
          <span>
            {here ? [upper(musclesOf(ex.primary)), ex.name.toLowerCase().includes(kit.toLowerCase()) && nameOf(ex).toLowerCase().includes(kit.toLowerCase().replace(/s$/, "")) ? "" : kit.toLowerCase()].filter(Boolean).join(", ") : `Not at ${placeNow(s).name}: ${kit.toLowerCase()}`}
          </span>
        </span>
        {last && <span className="wk-row-e">{saySets(last.we.sets.slice(-1), ex, s) || `${daysAgo(last.workout.date)} days ago`}</span>}
      </button>
    </li>
  );
}

/** The list in a dialog. */
export function PickDialog({ open, title, onClose, above, footer, ...rest }: { open: boolean; title: string; onClose: () => void; above?: ReactNode; footer?: ReactNode } & Parameters<typeof PickList>[0]) {
  return (
    <Dialog open={open} onClose={onClose} title={title} size="md" footer={footer ?? <Button variant="ghost" onClick={onClose}>Cancel</Button>}>
      {above}
      <PickList {...rest} />
    </Dialog>
  );
}
