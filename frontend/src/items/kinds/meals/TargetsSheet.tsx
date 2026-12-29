import { ChevronLeft } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Select } from "@/components/shared/Field";
import { Segmented } from "@/components/shared/Segmented";
import type { ItemHandle } from "@/items/useItem";
import { fmtNum } from "@/items/ui";
import { toast } from "@/store/toastStore";

import { Amount, MacroDots, Roll, unitWord } from "./bits";
import { NumberInput } from "./components";
import { ACTIVITY_OPTIONS, energy, errorText, fmtWeight, meals, STYLE_OPTIONS, weightIn, weightOut } from "./lib";
import { ExactTargets } from "./Targets";
import type { Activity, DietStyle, Goal, MealsData, Profile } from "./types";

/** % of what you weigh, a week. */
const PACES = { lose: { gentle: 0.25, steady: 0.5, quick: 0.75 }, gain: { gentle: 0.1, steady: 0.25, quick: 0.5 } } as const;
type Pace = keyof (typeof PACES)["lose"];

const paceOf = (p: Profile): Pace => {
  if (p.goal === "maintain") return "steady";
  const at = Object.entries(PACES[p.goal]) as [Pace, number][];
  return at.reduce((a, b) => (Math.abs(b[1] - p.rate_pct) < Math.abs(a[1] - p.rate_pct) ? b : a))[0];
};
export const LOWEST = { female: 1200, male: 1500 } as const;
export const lowestFor = (p: Profile) => (p.sex ? LOWEST[p.sex] : 1350);

/** Under this weight for the height, losing isn't something an app should help with. */
const tooLight = (p: Profile) => !!p.height_cm && !!p.weight_kg && p.weight_kg / (p.height_cm / 100) ** 2 < 18.5;

/** Lose, keep or gain; how fast; how much protein. The rest is one tap further. */
export function TargetsSheet({ item, open, onClose }: { item: ItemHandle<MealsData>; open: boolean; onClose: () => void }) {
  const data = meals(item.data);
  const { profile: p, targets: t, settings: s } = data;
  const [page, setPage] = useState<"main" | "you" | "exact">("main");
  const [busy, setBusy] = useState(false);
  const known = !!(p.birth_year && p.height_cm && p.weight_kg);
  useEffect(() => {
    if (open) setPage("main");
  }, [open]);

  const work = async (change: Partial<Profile>) => {
    if (!item.canEdit) return;
    // Not without their age, height and weight: ask, and keep the choice.
    if (!known) {
      item.update((d) => void Object.assign(d.profile, change));
      setPage("you");
      return;
    }
    setBusy(true);
    const adaptive = t.basis?.tdee_source === "adaptive";
    const go = (use_adaptive: boolean) => item.runAction("compute_targets", { ...change, use_adaptive });
    try {
      await go(adaptive).catch((e) => (adaptive ? go(false) : Promise.reject(e)));
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const goal = (g: Goal) => void work({ goal: g, rate_pct: g === "maintain" ? 0 : PACES[g].steady });

  // Protein by the five grams; carbs make room, so the calories stay.
  const wait = useRef<number>();
  const protein = (by: number) => {
    const to = Math.max(20, Math.min(400, Math.round((t.protein + by) / 5) * 5));
    item.update((d) => {
      d.targets.protein = to;
      d.targets.carbs = Math.max(0, Math.round((d.targets.kcal - to * 4 - d.targets.fat * 9) / 4));
      const kg = d.profile.weight_kg;
      if (kg) d.profile.protein_per_kg = Math.max(0.6, Math.min(3.3, Math.round((to / kg) * 1000) / 1000));
    });
    window.clearTimeout(wait.current);
  };

  const pace = paceOf(p);
  const kg = p.weight_kg && p.goal !== "maintain" ? (p.weight_kg * PACES[p.goal][pace]) / 100 : null;
  const low = lowestFor(p);
  const atFloor = t.kcal <= low;
  const light = p.goal === "lose" && tooLight(p);

  return (
    <Dialog open={open} onClose={onClose} title={page === "main" ? "Targets" : page === "you" ? "About you" : "Every number"} widthClass="max-w-[480px]">
      <div className="mc">
        {page !== "main" && (
          <Button variant="ghost" size="sm" className="-ml-2 mb-2" onClick={() => setPage("main")}>
            <ChevronLeft className="h-4 w-4" /> Back
          </Button>
        )}
        {page === "exact" ? (
          <ExactTargets item={item} />
        ) : page === "you" ? (
          <You
            item={item}
            onDone={(change) => {
              setPage("main");
              setBusy(true);
              void item
                .runAction("compute_targets", change)
                .catch((e) => toast.error(errorText(e)))
                .finally(() => setBusy(false));
            }}
          />
        ) : (
          <div className="flex flex-col">
            <div className="mc-big !cursor-default" data-busy={busy || undefined}>
              <b>
                <Roll value={energy(t.kcal, s)} />
              </b>
              <span>{unitWord(s)} a day</span>
            </div>
            <div className="mb-5 mt-1">
              <MacroDots n={t} />
            </div>
            <Segmented
              label="What you'd like"
              className="w-full"
              value={p.goal}
              onChange={goal}
              options={[
                { value: "lose", label: "Lose" },
                { value: "maintain", label: "Keep" },
                { value: "gain", label: "Gain" },
              ]}
            />
            {p.goal !== "maintain" && (
              <div className="mt-3">
                <Segmented
                  label="How fast"
                  className="w-full"
                  value={pace}
                  onChange={(x: Pace) => void work({ rate_pct: PACES[p.goal as "lose" | "gain"][x] })}
                  options={[
                    { value: "gentle", label: "Gentle" },
                    { value: "steady", label: "Steady" },
                    { value: "quick", label: "Quick" },
                  ]}
                />
                {kg && <p className="mc-fine">About {fmtNum(weightOut(kg, s), kg < 0.15 ? 2 : 1)} {s.weight_unit} a week.</p>}
              </div>
            )}
            <div className="mc-line mt-3">
              <span className="mc-line-what">
                <b>Protein</b>
                {p.weight_kg && <small>{fmtNum(t.protein / weightOut(p.weight_kg, s), 1)} g for each {s.weight_unit === "lb" ? "pound" : "kilo"} you weigh</small>}
              </span>
              <Amount name="protein" value={`${Math.round(t.protein)} g`} disabled={!item.canEdit} onLess={() => protein(-5)} onMore={() => protein(5)} />
            </div>
            {light ? (
              <p className="mc-kind">For your height you're already light, and losing more could do harm. Please talk to a doctor or dietitian before you go on.</p>
            ) : (
              atFloor && <p className="mc-kind">{t.kcal < low ? `This is under ${fmtNum(energy(low, s))} ${unitWord(s)} a day, which is too little to do safely on your own.` : `This is as low as it goes. Less than ${fmtNum(energy(low, s))} ${unitWord(s)} a day isn't safe to do on your own.`} A doctor or dietitian can help you with it.</p>
            )}
            <p className="mc-fine">
              {!known
                ? "Say how old and tall you are and what you weigh, and this is worked out for you."
                : t.basis?.tdee_source === "adaptive"
                  ? `From what you ate and how your weight moved, you use about ${fmtNum(energy(Number(t.basis.tdee), s))} a day.`
                  : `Worked out from your age, height and weight (${fmtWeight(p.weight_kg, s)}), which you share with Body and Health.`}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant={known ? "ghost" : "primary"} onClick={() => setPage("you")}>
                About you
              </Button>
              <Button variant="ghost" onClick={() => setPage("exact")}>
                Every number
              </Button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function You({ item, onDone }: { item: ItemHandle<MealsData>; onDone: (change: Record<string, unknown>) => void }) {
  const { profile: p, settings: s } = meals(item.data);
  const [d, setD] = useState({ sex: p.sex, birth_year: p.birth_year, height_cm: p.height_cm, weight_kg: p.weight_kg, activity: p.activity, diet_style: p.diet_style });
  const ready = !!(d.birth_year && d.birth_year > 1900 && d.height_cm && d.height_cm >= 90 && d.weight_kg && d.weight_kg >= 25);
  return (
    <div className="flex flex-col">
      <label className="mc-field">
        <span>Born in</span>
        <NumberInput ariaLabel="Year you were born" allowEmpty className="w-32" value={d.birth_year} placeholder="1990" onChange={(v) => setD({ ...d, birth_year: v ? Math.round(v) : null })} />
      </label>
      <label className="mc-field">
        <span>Height</span>
        <NumberInput ariaLabel="Height in cm" allowEmpty className="w-32" suffix="cm" value={d.height_cm} placeholder="170" onChange={(v) => setD({ ...d, height_cm: v })} />
      </label>
      <label className="mc-field">
        <span>Weight</span>
        <NumberInput ariaLabel={`Weight in ${s.weight_unit}`} allowEmpty className="w-32" suffix={s.weight_unit} value={d.weight_kg ? Math.round(weightOut(d.weight_kg, s) * 10) / 10 : null} onChange={(v) => setD({ ...d, weight_kg: v ? Math.round(weightIn(v, s) * 10) / 10 : null })} />
      </label>
      <label className="mc-field">
        <span>
          Your body
          <small>The sum differs a little</small>
        </span>
        <Select aria-label="Your body" className="w-auto" value={d.sex ?? ""} onChange={(e) => setD({ ...d, sex: (e.target.value || null) as Profile["sex"] })}>
          <option value="">Rather not say</option>
          <option value="female">Female</option>
          <option value="male">Male</option>
        </Select>
      </label>
      <label className="mc-field">
        <span>How much you move</span>
        <Select aria-label="How much you move" className="w-auto max-w-[210px]" value={d.activity} onChange={(e) => setD({ ...d, activity: e.target.value as Activity })}>
          {ACTIVITY_OPTIONS.map((a) => (
            <option key={a.value} value={a.value}>
              {a.label}, {a.hint}
            </option>
          ))}
        </Select>
      </label>
      <label className="mc-field">
        <span>How you like to eat</span>
        <Select aria-label="How you like to eat" className="w-auto max-w-[210px]" value={d.diet_style} onChange={(e) => setD({ ...d, diet_style: e.target.value as DietStyle })}>
          {STYLE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </label>
      <Button
        variant="primary"
        className="mt-4 w-full"
        disabled={!ready || !item.canEdit}
        onClick={() => onDone({ ...Object.fromEntries(Object.entries(d).filter(([, v]) => v !== null)), goal: p.goal, rate_pct: p.goal === "maintain" ? 0 : p.rate_pct || 0.5 })}
      >
        Work it out
      </Button>
      <p className="mc-fine">Kept on your own server, and shared only with your own Body and Health and Workout.</p>
    </div>
  );
}
