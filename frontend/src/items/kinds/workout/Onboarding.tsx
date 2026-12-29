import { Dumbbell } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";

import { Button } from "@/components/shared/Button";
import { PageHeader } from "@/components/shared/PageHeader";
import { Segmented } from "@/components/shared/Segmented";
import type { ItemViewProps } from "@/items/types";

import { EQUIP_PRESETS } from "./catalog";
import { applyUnits, DaysPicker } from "./Settings";
import type { Settings, WorkoutData } from "./types";
import "./page.css";

const AIMS: { value: Settings["goal"]; label: string }[] = [
  { value: "general", label: "Feel fit and strong" },
  { value: "hypertrophy", label: "Build muscle" },
  { value: "strength", label: "Lift heavier" },
  { value: "fat_loss", label: "Lose weight, keep muscle" },
];
const WHERE = [
  { id: "gym", label: "In a gym" },
  { id: "db", label: "At home, with dumbbells" },
  { id: "home", label: "At home, with a rack and a bar" },
  { id: "bw", label: "At home, with nothing much" },
];

/** Three questions, one at a time, and it can start. */
export function Onboarding({ item }: ItemViewProps<WorkoutData>) {
  const [, setParams] = useSearchParams();
  const [step, setStep] = useState(0);
  const s = item.data.settings;
  const set = (fn: (st: Settings) => void) => item.update((d) => fn(d.settings));
  const done = (plan: boolean) => {
    set((st) => void (st.onboarded = true));
    if (plan) setParams({ tab: "plan", choose: "1" }, { replace: true });
  };
  const same = (a: string[]) => a.length === s.equipment.length && a.every((x) => (s.equipment as string[]).includes(x));
  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Workout" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="wk-first" key={step}>
          <span className="wk-first-pic" aria-hidden>
            <Dumbbell />
          </span>
          {step === 0 && (
            <>
              <h1>What would you like?</h1>
              <div className="wk-kits" role="group" aria-label="What for">
                {AIMS.map((a) => (
                  <button key={a.value} type="button" aria-pressed={s.goal === a.value} onClick={() => (set((st) => void (st.goal = a.value)), setStep(1))}>
                    {a.label}
                  </button>
                ))}
              </div>
            </>
          )}
          {step === 1 && (
            <>
              <h1>Where do you train?</h1>
              <div className="wk-kits" role="group" aria-label="Where">
                {WHERE.map((w) => {
                  const kit = EQUIP_PRESETS.find((p) => p.id === w.id)!;
                  return (
                    <button key={w.id} type="button" aria-pressed={same(kit.equipment)} onClick={() => (set((st) => void (st.equipment = [...kit.equipment])), setStep(2))}>
                      {w.label}
                    </button>
                  );
                })}
              </div>
            </>
          )}
          {step === 2 && (
            <>
              <h1>Which days suit you?</h1>
              <p>Two or three is plenty to begin with. It's no promise, you can move everything.</p>
              <DaysPicker s={s} set={set} />
              <Segmented label="Weights in" value={s.units} onChange={(u) => item.update((d) => applyUnits(d, u))} options={[{ value: "kg", label: "Kilos" }, { value: "lb", label: "Pounds" }]} className="mt-6 w-full" />
              <div className="mt-8 flex flex-col gap-2">
                <Button variant="primary" size="lg" block onClick={() => done(true)}>
                  Choose a plan
                </Button>
                <Button size="lg" block onClick={() => done(false)}>
                  No plan, I pick as I go
                </Button>
              </div>
            </>
          )}
          <div className="mt-6 flex justify-between">
            {step > 0 ? (
              <Button variant="ghost" onClick={() => setStep(step - 1)}>
                Back
              </Button>
            ) : (
              <span />
            )}
            {step < 2 && (
              <Button variant="ghost" onClick={() => done(false)}>
                Skip this
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
