import { ArrowLeft } from "lucide-react";
import { useState } from "react";

import type { ItemHandle } from "@/items/useItem";
import { Field, IconButton, ItemButton, Select, TextInput, fmtNum, uid } from "@/items/ui";
import { cn } from "@/utils/cn";

import { NumberInput } from "./components";
import { MACRO_COLOR, energy, fmtEnergy, kcalFromMacros, meals, portionText, scaleTotals, toKcal } from "./lib";
import type { Entry, Food, MealsData } from "./types";

/** Something without a food behind it: its numbers, by hand. */
export function FreeEntryEditor({
  onBack,
  entry,
  item,
  slot,
  onSlot,
  onSave,
}: {
  onBack: () => void;
  entry: Entry;
  item: ItemHandle<MealsData>;
  slot: string;
  onSlot: (s: string) => void;
  onSave: (patch: Partial<Entry>) => void;
}) {
  const s = meals(item.data).settings;
  const [name, setName] = useState(entry.name);
  const [mult, setMult] = useState(1);
  const [kcal, setKcal] = useState<number>(entry.n.kcal); // always kcal; shown in the person's unit
  const [p, setP] = useState(entry.n.protein);
  const [c, setC] = useState(entry.n.carbs);
  const [f, setF] = useState(entry.n.fat);
  const [saveFood, setSaveFood] = useState(false);
  const scaled = mult !== 1;
  const n = scaled ? scaleTotals({ ...entry.n, kcal, protein: p, carbs: c, fat: f }, mult) : { ...entry.n, kcal, protein: p, carbs: c, fat: f };
  const atwater = kcalFromMacros(p, c, f);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <IconButton label="Back" icon={ArrowLeft} onClick={onBack} />
        <p className="text-base font-semibold text-[var(--text)]">{entry.name}</p>
      </div>
      {entry.estimate && <p className="text-sm text-[var(--text-muted)]">{entry.why ? `A guess: ${entry.why}. ` : "A guess. "}Know better? Write it here.</p>}
      <Field label="Name">
        <TextInput value={name} onChange={(e) => setName(e.target.value)} disabled={!item.canEdit} />
      </Field>
      <p className="text-xs text-[var(--text-muted)]">{portionText(entry)}{entry.grams ? ` · ${fmtNum(entry.grams)} g` : ""}</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Field label={s.energy_unit === "kJ" ? "Kilojoules" : "Calories"}>
          <NumberInput ariaLabel="Energy" value={Math.round(energy(kcal, s))} onChange={(v) => setKcal(Math.max(0, toKcal(v ?? 0, s)))} />
        </Field>
        <Field label="Protein (g)">
          <NumberInput ariaLabel="Protein" value={p} onChange={(v) => setP(Math.max(0, v ?? 0))} />
        </Field>
        <Field label="Carbs (g)">
          <NumberInput ariaLabel="Carbs" value={c} onChange={(v) => setC(Math.max(0, v ?? 0))} />
        </Field>
        <Field label="Fat (g)">
          <NumberInput ariaLabel="Fat" value={f} onChange={(v) => setF(Math.max(0, v ?? 0))} />
        </Field>
      </div>
      {Math.abs(atwater - kcal) > Math.max(40, kcal * 0.25) && <p className="text-xs text-[var(--text-muted)]">The macros add up to about {fmtEnergy(atwater, s, true)}.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-[var(--text-muted)]">How much</span>
        {[0.5, 1, 1.5, 2].map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mult === m}
            onClick={() => setMult(m)}
            className={cn(
              "h-9 min-w-[44px] rounded-full border px-3 text-sm",
              mult === m ? "border-[var(--highlight)] bg-[var(--highlight-soft)]" : "border-[var(--border)]",
            )}
          >
            {m === 0.5 ? "½" : m === 1.5 ? "1½" : m}
          </button>
        ))}
      </div>
      <div className="rounded-xl bg-[var(--surface-2)] px-3 py-2 text-sm tabular-nums text-[var(--text)]">
        {fmtEnergy(n.kcal, s, true)} · <span style={{ color: MACRO_COLOR.protein }}>P</span> {fmtNum(n.protein)} g · <span style={{ color: MACRO_COLOR.carbs }}>C</span> {fmtNum(n.carbs)} g ·{" "}
        <span style={{ color: MACRO_COLOR.fat }}>F</span> {fmtNum(n.fat)} g
      </div>
      {entry.grams ? (
        <label className="flex items-center gap-2 text-sm text-[var(--text)]">
          <input type="checkbox" checked={saveFood} onChange={(e) => setSaveFood(e.target.checked)} className="h-4 w-4 accent-[var(--item-accent)]" />
          Also save to my foods
        </label>
      ) : null}
      <div className="flex items-end gap-2">
        <Field label="Meal" className="flex-1">
          <Select value={slot} onChange={(e) => onSlot(e.target.value)} aria-label="Meal">
            {s.meal_slots
              .filter((x) => !x.hidden || x.id === entry.slot)
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                  {x.hidden ? " (removed)" : ""}
                </option>
              ))}
          </Select>
        </Field>
        <ItemButton
          variant="primary"
          size="lg"
          disabled={!item.canEdit}
          onClick={() => {
            const changedNumbers = Math.abs(kcal - entry.n.kcal) > 0.5 || p !== entry.n.protein || c !== entry.n.carbs || f !== entry.n.fat;
            const patch: Partial<Entry> = {
              name: name.trim() || entry.name,
              n,
              amount: scaled ? Math.round(entry.amount * mult * 100) / 100 : entry.amount,
              grams: entry.grams && scaled ? Math.round(entry.grams * mult * 10) / 10 : entry.grams,
              estimate: changedNumbers ? false : entry.estimate,
            };
            if (saveFood && entry.grams) {
              const grams = (patch.grams as number) || entry.grams;
              const food: Food = {
                id: uid("f"),
                name: patch.name as string,
                brand: entry.brand,
                barcode: null,
                servings: entry.serving_label && entry.unit === "serving" ? [{ id: "s1", label: entry.serving_label, grams: Math.round((grams / (patch.amount as number || 1)) * 10) / 10 }] : [],
                default_serving: entry.serving_label && entry.unit === "serving" ? "s1" : null,
                per100: scaleTotals(n, 100 / grams),
                liquid: entry.unit === "ml",
                source: entry.estimate ? "ai" : "custom",
                notes: entry.estimate ? "Estimated nutrition" : "",
                created: new Date().toISOString(),
              };
              item.update((dd) => {
                if (!dd.foods.some((x) => x.id === food.id)) dd.foods.push(food);
              });
              patch.food_ref = food.id;
            }
            onSave(patch);
          }}
        >
          Done
        </ItemButton>
      </div>
    </div>
  );
}
