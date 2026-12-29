import { ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Segmented } from "@/components/shared/Segmented";
import type { ItemHandle } from "@/items/useItem";
import { addDays, todayISO } from "@/items/ui";
import { toast } from "@/store/toastStore";

import type { Ctx } from "./ctx";
import { bestFirst, resolve, schedule, startPlan, trainingDays, undoPlan } from "./plans";
import { listed, nameOf, plural, sayPlan, weekday } from "./say";
import { estimateMinutes } from "./science";
import type { WorkoutData } from "./types";

const DAY = (i: number) => weekday(addDays("2026-01-05", i));

/** Choose a plan: what it's like in words, what's in it, and go. */
export function PlansSheet({ open, onClose, item, ctx, onAsk }: { open: boolean; onClose: () => void; item: ItemHandle<WorkoutData>; ctx: Ctx; onAsk?: () => void }) {
  const s = item.data.settings;
  const [picked, setPicked] = useState<string | null>(null);
  const [per, setPer] = useState<number | null>(null);
  const list = useMemo(() => bestFirst(s), [s]);
  const p = list.find((x) => x.id === picked) ?? null;
  // Worked out once per choice, so what is shown is what is saved.
  const routines = useMemo(() => (p ? resolve(p, ctx.lib, s) : []), [p, ctx.lib, s]);
  const want = s.training_days.length || s.days_per_week;
  const days = p ? (per ?? [...p.days].sort((a, b) => Math.abs(a - want) - Math.abs(b - want))[0]) : 0;
  const close = () => {
    onClose();
    setPicked(null);
    setPer(null);
  };
  const go = () => {
    if (!p) return;
    const made = schedule(p, routines, s, days);
    const today = todayISO();
    const was = { planned: item.data.planned.filter((x) => x.status === "planned" && x.date >= today), active: item.data.programs.filter((x) => x.status === "active").map((x) => x.id) };
    item.update((d) => startPlan(d, made));
    close();
    const first = made.sessions[0];
    toast.success(first ? `${p.name} it is. ${first.date === today ? "The first one is today" : `The first one is on ${weekday(first.date)}`}.` : p.name, {
      action: { label: "Undo", onClick: () => item.update((d) => undoPlan(d, made.program.id, was)) },
    });
  };
  const replaces = item.data.planned.some((x) => x.status === "planned" && x.date >= todayISO());
  return (
    <Dialog
      open={open}
      onClose={close}
      title={p ? p.name : "Choose a plan"}
      description={p ? p.say : "They fit the equipment you have. You can change everything in them later."}
      footer={
        p ? (
          <>
            <Button variant="ghost" size="lg" onClick={() => setPicked(null)}>
              Back
            </Button>
            <Button variant="primary" size="lg" className="flex-1" onClick={go}>
              Start this one
            </Button>
          </>
        ) : undefined
      }
    >
      {!p ? (
        <>
          <ul className="wk-opts">
            {list.map((x) => (
              <li key={x.id}>
                <button type="button" onClick={() => setPicked(x.id)}>
                  <span>
                    <b>{x.name}</b>
                    <span>
                      {x.for}, {[...x.days].sort((a, b) => a - b).join(" or ")} days a week
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          {onAsk && (
            <Button variant="ghost" className="mt-2 -ml-3" onClick={() => (close(), onAsk())}>
              Make one with the coach
            </Button>
          )}
        </>
      ) : (
        <div className="flex flex-col gap-5">
          {p.days.length > 1 && <Segmented label="Days a week" value={String(days)} onChange={(v) => setPer(Number(v))} options={[...p.days].sort((a, b) => a - b).map((n) => ({ value: String(n), label: `${n} days` }))} className="w-full" />}
          <p>
            On {listed(trainingDays(s, days).map(DAY))}, for six weeks. The last one is easy.
            {replaces ? " What you had planned from today on makes way for it." : ""}
          </p>
          {routines.map((r) => (
            <section key={r.id}>
              <h3 className="flex items-baseline justify-between gap-3">
                <b className="font-semibold">{r.name}</b>
                <span className="ui-small">about {plural(estimateMinutes(r.exercises, ctx.lib, s), "minute")}</span>
              </h3>
              <ul className="wk-lines">
                {r.exercises.map((rx) => (
                  <li key={rx.id}>
                    <span>{nameOf(ctx.lib.get(rx.exercise_id))}</span>
                    <span>{sayPlan(rx, ctx.lib.get(rx.exercise_id))}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </Dialog>
  );
}
