import { BookmarkPlus, CalendarDays, ChevronDown, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { MenuButton } from "@/components/shared/Menu";
import type { ItemHandle } from "@/items/useItem";
import { addDays } from "@/items/ui";
import { toast } from "@/store/toastStore";

import { PortionPicker, type Picked } from "./AddFood";
import { useFoodPool } from "./api";
import { Amount, Kcal, MacroDots, Roll, Sizes, unitWord } from "./bits";
import { NutrientTable } from "./components";
import { FreeEntryEditor } from "./FreeEntryEditor";
import { dayOf, energy, isRecipeRef, meals, microsCoverage, recipeAsLogged, scaleTotals, targetsFor, total, visibleSlots } from "./lib";
import type { MealStart } from "./MealSheet";
import { onPlate, Plate } from "./plate/Plate";
import { amountWords, clockWords, differs, onDay, perServe, rowsOf, shortName, slotName, stepped, times, type Row } from "./rows";
import type { Entry, MealsData } from "./types";
import type { Macros } from "./useMacros";

/** One line of the day, unfolded: how much of it, each food, and where it goes. */
export function EntrySheet({ item, macros, day, today, rowKey, onClose, onSave }: { item: ItemHandle<MealsData>; macros: Macros; day: string; today: string; rowKey: string | null; onClose: () => void; onSave: (start: MealStart) => void }) {
  const data = meals(item.data);
  const s = data.settings;
  const entries = dayOf(item.data, day).entries;
  const row = useMemo(() => (rowKey ? rowsOf(entries, s).find((r) => r.key === rowKey) ?? null : null), [rowKey, entries, s]);
  const [exact, setExact] = useState<string | null>(null);
  const one = exact ? row?.entries.find((e) => e.id === exact) ?? null : null;

  // Something else took it away (undo, another phone).
  useEffect(() => {
    if (rowKey && !row) onClose();
  }, [rowKey, row, onClose]);
  useEffect(() => setExact(null), [rowKey]);

  return (
    <Dialog open={!!row} onClose={() => (one ? setExact(null) : onClose())} label={row?.name} widthClass="max-w-[480px]">
      {row && (one ? <Exact key={one.id} item={item} macros={macros} day={day} e={one} onDone={() => setExact(null)} /> : <Whole key={row.key} {...{ item, macros, day, today, row, onClose, onSave }} onExact={setExact} />)}
    </Dialog>
  );
}

function Whole({ item, macros, day, today, row, onClose, onSave, onExact }: { item: ItemHandle<MealsData>; macros: Macros; day: string; today: string; row: Row; onClose: () => void; onSave: (start: MealStart) => void; onExact: (id: string) => void }) {
  const data = meals(item.data);
  const s = data.settings;
  const can = item.canEdit;
  // Sizes are reckoned from how it was, so half and back is what it was.
  const [base, setBase] = useState<{ entries: Entry[]; scale: number } | null>(null);
  const [size, setSize] = useState(row.scale);
  const [all, setAll] = useState(false);
  const meal = row.mealId ? data.meals.find((m) => m.id === row.mealId) : undefined;
  const changed = !!meal && differs(row, meal);
  const other = day === today ? addDays(today, -1) : today;

  const resize = (n: number) => {
    const from = base ?? { entries: row.entries.map((e) => ({ ...e })), scale: size };
    setBase(from);
    setSize(n);
    macros.resize(day, from.entries, from.scale, n);
  };
  const step = (e: Entry, by: 1 | -1) => {
    setBase(null);
    const f = stepped(e, by) / (e.amount || 1);
    macros.change(day, [e.id], (x) => {
      const y = times({ ...e, amount: x.amount, grams: x.grams ?? null, n: e.n }, f);
      return { amount: y.amount, grams: y.grams, n: y.n };
    });
  };
  const keep = () => {
    if (!meal) return;
    const items = perServe(row);
    const old = meal.items;
    const put = (to: typeof items) => item.update((d) => void d.meals.filter((m) => m.id === meal.id).forEach((m) => (m.items = to)));
    put(items);
    toast.success(`${meal.name} is this from now on`, { action: { label: "Undo", onClick: () => put(old) } });
  };

  return (
    <div className="mc-sheet">
      <div className="mc-sheet-top">
        <Plate foods={onPlate(row.entries)} size={104} />
        <div>
          <h2 tabIndex={-1} data-autofocus className="outline-none">
            {row.name}
          </h2>
          <span className="mc-when">
            {can ? (
              <MenuButton label="Which meal" placement="bottom-start" className="mc-where" items={visibleSlots(s).map((x) => ({ label: x.name, checked: x.id === row.slot, onSelect: () => macros.change(day, row.ids, () => ({ slot: x.id })) }))}>
                {slotName(s, row.slot)} <ChevronDown className="h-4 w-4" />
              </MenuButton>
            ) : (
              slotName(s, row.slot)
            )}
            <span>
              {onDay(day, today)}
              {can ? " at" : row.time && ` at ${clockWords(row.time)}`}
            </span>
            {can && (
              <input
                type="time"
                aria-label="At what time"
                value={row.time ?? ""}
                onChange={(e) => {
                  const time = e.target.value || null;
                  macros.change(day, row.ids, () => ({ time }));
                }}
              />
            )}
          </span>
        </div>
      </div>
      <button type="button" className="mc-big" aria-expanded={all} onClick={() => setAll(!all)}>
        <b>
          {row.guess && <small>about </small>}
          <Roll value={energy(row.guess ? Math.round(row.n.kcal / 10) * 10 : row.n.kcal, s)} />
        </b>
        <span>{unitWord(s)}</span>
      </button>
      <MacroDots n={row.n} />
      {all && (
        <div className="motion-fade-in mt-3">
          <NutrientTable n={row.n} settings={s} showMicros={s.show_micros} coverage={microsCoverage(row.entries)} />
        </div>
      )}
      {can && (
        <div className="mc-much">
          <span>How much of it</span>
          <Sizes value={size} onChange={resize} label={`How much of ${row.name}`} />
        </div>
      )}
      <ul className="mc-items">
        {row.entries.map((e) => (
          <li key={e.id} className="mc-line">
            <button type="button" className="mc-line-what" onClick={() => onExact(e.id)} aria-label={`${shortName(e)}: the exact amount`} disabled={!can}>
              <b>{shortName(e)}</b>
              <small>
                <Kcal kcal={e.n.kcal} guess={e.estimate} s={s} />
                {e.estimate && (e.why ? `, a guess: ${e.why}` : ", a guess")}
              </small>
            </button>
            {can ? <Amount name={shortName(e)} value={amountWords(e) || "1"} onLess={() => step(e, -1)} onMore={() => step(e, 1)} /> : <small>{amountWords(e)}</small>}
          </li>
        ))}
      </ul>
      {can && (
        <div className="mc-acts">
          {!row.mealId || !meal ? (
            <Button variant="ghost" onClick={() => onSave({ items: perServe(row), slot: row.slot, name: "" })}>
              <BookmarkPlus className="h-[18px] w-[18px]" /> Save as a meal
            </Button>
          ) : (
            changed && (
              <Button variant="ghost" onClick={keep}>
                <BookmarkPlus className="h-[18px] w-[18px]" /> Keep this as {meal.name}
              </Button>
            )
          )}
          <Button
            variant="ghost"
            onClick={() => {
              macros.move(day, row, other);
              onClose();
            }}
          >
            <CalendarDays className="h-[18px] w-[18px]" /> Move to {onDay(other, today)}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              macros.drop(day, row);
              onClose();
            }}
          >
            <Trash2 className="h-[18px] w-[18px]" /> Take it out
          </Button>
        </div>
      )}
    </div>
  );
}

/** One food to the gram, or its numbers by hand. */
function Exact({ item, macros, day, e, onDone }: { item: ItemHandle<MealsData>; macros: Macros; day: string; e: Entry; onDone: () => void }) {
  const data = meals(item.data);
  const { resolve } = useFoodPool(data);
  // A recipe keeps the numbers it was logged with, whatever it says now.
  const recipe = isRecipeRef(e.food_ref);
  const food = recipe ? recipeAsLogged({ ...e, n: scaleTotals(e.n, 1 / (e.amount || 1)) }) : resolve(e.food_ref);
  const [slot, setSlot] = useState(e.slot);
  const remaining = targetsFor(data.targets, day).kcal - total(dayOf(item.data, day).entries.filter((x) => x.id !== e.id)).kcal;
  const save = (patch: Partial<Entry>) => {
    macros.change(day, [e.id], () => ({ ...patch, slot }));
    onDone();
  };
  return food ? (
    <PortionPicker
      item={item}
      picked={{ food, origin: food.id.startsWith("b:") ? "builtin" : "library" } as Picked}
      slot={slot}
      onSlot={setSlot}
      remaining={remaining}
      onBack={onDone}
      initial={{ amount: e.amount, unit: e.unit === "kcal" ? "serving" : e.unit, serving_id: e.serving_id }}
      submitLabel="Done"
      onAdd={(p) => save({ ...p, ...(recipe ? { n: scaleTotals(e.n, p.amount / (e.amount || 1)) } : {}), estimate: recipe && e.estimate })}
    />
  ) : (
    <FreeEntryEditor entry={e} item={item} slot={slot} onSlot={setSlot} onBack={onDone} onSave={save} />
  );
}
