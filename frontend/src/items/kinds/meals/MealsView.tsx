import { Plus } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { EmptyState } from "@/components/shared/EmptyState";
import type { ItemHandle } from "@/items/useItem";

import { useFoodPool } from "./api";
import { Kcal, PlusRound } from "./bits";
import { guessSlot, meals, portionOf, visibleSlots } from "./lib";
import { onPlate, Plate } from "./plate/Plate";
import { listWords, mealsByUse, unitTotal } from "./rows";
import type { MealsData, SavedMeal } from "./types";
import type { Macros } from "./useMacros";

/** What you eat often, by the time of day it's for, and the recipes by the serve. */
export function MealsView({ item, macros, today, onOpen, onNew }: { item: ItemHandle<MealsData>; macros: Macros; today: string; onOpen: (id: string) => void; onNew: () => void }) {
  const data = meals(item.data);
  const s = data.settings;
  const { recipes } = useFoodPool(data);
  const [done, setDone] = useState<Record<string, true>>({});
  const [all, setAll] = useState(false);
  const tick = (id: string) => {
    setDone((d) => ({ ...d, [id]: true }));
    window.setTimeout(() => setDone(({ [id]: _, ...rest }) => rest), 1600);
  };
  const groups = useMemo(() => {
    const list = mealsByUse(item.data);
    const slots = visibleSlots(s).filter((x) => x.id !== "snacks");
    const of = (id: string) => list.filter((m) => m.slot === id);
    const rest = list.filter((m) => !m.slot || !slots.some((x) => x.id === m.slot));
    return [...slots.map((x) => ({ name: x.name, list: of(x.id) })), { name: "Any time", list: rest }].filter((g) => g.list.length);
  }, [item.data, s]);
  const known = useMemo(() => recipes.filter((r) => r.recipe?.known).sort((a, b) => a.name.localeCompare(b.name)), [recipes]);

  const row = (m: SavedMeal) => (
    <div key={m.id} className="mc-meal">
      <button type="button" onClick={() => onOpen(m.id)} aria-label={`${m.name}: change it`}>
        <Plate foods={onPlate(m.items)} size={64} />
        <span>
          <b>{m.name}</b>
          <small>{listWords(m.items)}</small>
        </span>
        <Kcal kcal={unitTotal(m.items)} guess={m.items.some((i) => i.estimate)} s={s} />
      </button>
      {item.canEdit && (
        <PlusRound
          label={`Put ${m.name} in today`}
          done={done[m.id]}
          onClick={() => {
            macros.logMeal(m, 1, today);
            tick(m.id);
          }}
        />
      )}
    </div>
  );

  return (
    <div className="mc-scroll promptly-scroll">
      <div className="mc-page">
        <div className="mc-hd">
          <h1>Meals</h1>
          {item.canEdit && groups.length > 0 && (
            <Button variant="primary" onClick={onNew}>
              <Plus className="h-4 w-4" /> New meal
            </Button>
          )}
        </div>
        {groups.length ? (
          <>
            <p className="mc-sub">What you eat often. Tap plus and it's in today, or just write its name.</p>
            {groups.map((g) => (
              <section key={g.name} aria-label={g.name}>
                <h3>{g.name}</h3>
                {g.list.map(row)}
              </section>
            ))}
          </>
        ) : (
          <div className="mc-none">
            <Plate foods={[{ name: "Egg", count: 2 }, { name: "Toast" }, { name: "Tomato" }]} size={140} />
            <EmptyState
              title="Give what you eat often a name"
              description="Then it's one tap, or just its name: “my usual breakfast”."
              action={
                item.canEdit && (
                  <Button variant="primary" onClick={onNew}>
                    Make a meal
                  </Button>
                )
              }
            />
          </div>
        )}
        {known.length > 0 && (
          <section aria-label="From Recipes">
            <h3>From Recipes, by the serve</h3>
            {(all ? known : known.slice(0, 6)).map((r) => (
              <div key={r.id} className="mc-meal">
                <button type="button" disabled={!item.canEdit} onClick={() => (macros.logPortion(portionOf(r, 1, "serving", null), guessSlot(s.meal_slots), "mealplan", today), tick(r.id))}>
                  <Plate foods={[{ name: r.name }]} size={64} />
                  <span>
                    <b>{r.name}</b>
                    <small>One serve{r.recipe!.from ? `, from ${r.recipe!.from}` : ""}</small>
                  </span>
                  <Kcal kcal={r.per100.kcal} s={s} />
                </button>
                {item.canEdit && <PlusRound label={`Put a serve of ${r.name} in today`} done={done[r.id]} onClick={() => (macros.logPortion(portionOf(r, 1, "serving", null), guessSlot(s.meal_slots), "mealplan", today), tick(r.id))} />}
              </div>
            ))}
            {known.length > 6 && !all && (
              <Button variant="ghost" onClick={() => setAll(true)}>
                All {known.length} recipes
              </Button>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
