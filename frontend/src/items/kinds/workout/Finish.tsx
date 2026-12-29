import { useQuery } from "@tanstack/react-query";
import { CircleCheckBig, HeartPulse } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { useDockAside } from "@/components/frame/dockState";
import { Button } from "@/components/shared/Button";
import { promptText } from "@/components/shared/PromptDialog";
import type { ItemHandle } from "@/items/useItem";
import { toast } from "@/store/toastStore";

import { workoutApi } from "./api";
import { better } from "./better";
import type { Ctx } from "./ctx";
import { groupOf, labelOf } from "./muscles";
import { inShort, listed, lower, upper } from "./say";
import type { Workout, WorkoutData } from "./types";
import { asRoutine } from "./WorkoutSheet";

/** After the last set: what it was, what went better, and where else it
 *  counts. It is saved already. */
export function Finish({ item, ctx, id, onDone, onReopen }: { item: ItemHandle<WorkoutData>; ctx: Ctx; id: string; onDone: () => void; onReopen: () => void }) {
  useDockAside();
  const w = item.data.workouts.find((x) => x.id === id);
  const s = item.data.settings;
  const rows = useMemo(() => (w ? better(w, ctx, s) : []), [ctx, s, w]);
  const sent = item.status === "saved" && item.connected;
  const { data: also } = useQuery({ queryKey: ["workout", "also", id], queryFn: workoutApi.also, enabled: sent, staleTime: Infinity, retry: 1 });
  const [kept, setKept] = useState(false);
  const asked = useRef(false);
  if (!w) return null;
  const minutes = w.duration_s ? `${Math.max(1, Math.round(w.duration_s / 60))} minutes` : "";
  const offer = !!w.fly && !kept && item.canEdit;
  const keep = async () => {
    if (asked.current) return;
    asked.current = true;
    const name = await promptText({ title: "What do you call it?", initialValue: nameFor(w, ctx), confirmLabel: "Save" });
    asked.current = false;
    if (!name?.trim()) return;
    const r = asRoutine(w, name.trim().slice(0, 80));
    item.update((d) => void (d.routines.some((x) => x.id === r.id) || d.routines.push(structuredClone(r))));
    setKept(true);
    toast.success("Saved. It's under Plan, to do again whenever.");
  };
  return (
    <div className="wk-end">
      <div className="wk-end-in">
        <svg className="wk-check" viewBox="0 0 64 64" aria-hidden>
          <circle cx="32" cy="32" r="30" />
          <path d="M20 33.5 28.5 42 45 24" pathLength={1} />
        </svg>
        <h1>Good work</h1>
        <p>{inShort(w, ctx.lib)}</p>
        {rows.length > 0 && (
          <section>
            <h2>{rows.every((r) => r.say === "First time") ? "New to you" : "Better than last time"}</h2>
            <ul className="wk-lines wk-big-lines">
              {rows.map((r) => (
                <li key={r.id}>
                  <span>
                    {r.name}
                    <small>{r.did}</small>
                  </span>
                  <span>{r.say}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {also && (also.habits.length > 0 || also.health) && (
          <section>
            <h2>{also.habits.length ? "Also ticked" : "It's also in"}</h2>
            <ul className="wk-lines">
              {also.habits.map((h) => (
                <li key={h}>
                  <span className="wk-also">
                    <CircleCheckBig aria-hidden />
                    {h}
                  </span>
                  <span>Habits</span>
                </li>
              ))}
              {also.health && (
                <li>
                  <span className="wk-also">
                    <HeartPulse aria-hidden />
                    {["Training", minutes].filter(Boolean).join(", ")}
                  </span>
                  <span>Health</span>
                </li>
              )}
            </ul>
          </section>
        )}
        {!sent && <p className="ui-small mt-6">It's kept on this device, and goes along when you're back online.</p>}
        {offer && (
          <button type="button" className="wk-keep" onClick={() => void keep()}>
            Save as a plan?
          </button>
        )}
      </div>
      <div className="wk-end-foot">
        <Button variant="primary" size="lg" block onClick={onDone}>
          Done
        </Button>
        <Button variant="ghost" size="lg" block onClick={onReopen}>
          Not finished yet
        </Button>
      </div>
    </div>
  );
}

/** "Chest and arms" */
function nameFor(w: Workout, ctx: Ctx): string {
  if (w.name !== "Workout") return w.name;
  const count = new Map<string, number>();
  for (const we of w.exercises) {
    const g = groupOf(ctx.lib.get(we.exercise_id));
    count.set(g, (count.get(g) ?? 0) + we.sets.length);
  }
  const top = [...count].sort((a, b) => b[1] - a[1]).map(([g]) => lower(labelOf(g)));
  return top.length > 3 ? "Whole body" : upper(listed(top)) || "My workout";
}
