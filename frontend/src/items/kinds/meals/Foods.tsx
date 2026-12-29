import { useVirtualizer } from "@tanstack/react-virtual";
import { Apple, ChefHat, CopyPlus, ExternalLink, Pencil, Plus, Search, Star, } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import type { ItemViewProps } from "@/items/types";
import type { ItemHandle } from "@/items/useItem";
import {
  Card,
  Chip,
  EmptyState,
  Fab,
  Field,
  IconButton,
  ItemButton,
  ListRow,
  Page,
  ScrollRow,
  Segmented,
  Select,
  Sheet,
  TextInput,
  fmtNum,
} from "@/items/ui";
import { cn } from "@/utils/cn";

import { useFoodPool } from "./api";
import { today as todayNow } from "./clock";
import { EstBadge, NutrientTable, RecipeUnknown } from "./components";
import { FoodEditor } from "./FoodEditor";
import { defaultPortionText, fmtEnergy, foodLabel, guessSlot, meals, portionOf, scaleTotals, searchFoods, } from "./lib";
import { newDays, useOlder } from "./older";
import type { Food, MealsData } from "./types";
import type { Macros } from "./useMacros";

type View = "mine" | "recipes" | "builtin";

/** Every food there is to pick: your own, your recipes, the built-in list. */
export function Foods({ item, isPhone, macros }: ItemViewProps<MealsData> & { macros: Macros }) {
  const data = meals(item.data);
  const s = data.settings;
  const { builtins, recipes, categories, favs } = useFoodPool(data);
  const [view, setView] = useState<View>("mine");
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string | null>(null);
  const [onlyFavs, setOnlyFavs] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [editor, setEditor] = useState<Partial<Food> | null>(null);

  const list = useMemo(() => {
    const base = view === "mine" ? data.foods : view === "recipes" ? recipes : builtins.filter((f) => !cat || f.category === cat);
    let out = q.trim() ? searchFoods(base, q, favs, 3000) : [...base].sort((a, b) => a.name.localeCompare(b.name));
    if (onlyFavs) out = out.filter((f) => favs.has(f.id));
    return out;
  }, [view, data.foods, recipes, builtins, cat, q, favs, onlyFavs]);

  const sel = list.find((f) => f.id === selected) ?? (isPhone ? null : list[0] ?? null);

  const openFood = (f: Food) => {
    if (isPhone) {
      if (f.recipe || f.id.startsWith("b:")) setSelected(f.id);
      else setEditor(f);
    } else setSelected(f.id);
  };

  return (
    <Page wide={!isPhone}>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          value={view}
          onChange={(v) => {
            setView(v);
            setSelected(null);
          }}
          options={[
            { value: "mine", label: `My foods${data.foods.length ? ` · ${data.foods.length}` : ""}` },
            { value: "recipes", label: `Recipes${recipes.length ? ` · ${recipes.length}` : ""}` },
            { value: "builtin", label: "Built-in" },
          ]}
        />
        <div className="flex-1" />
        {!isPhone && item.canEdit && view === "mine" && (
          <ItemButton variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setEditor({})}>
            New food
          </ItemButton>
        )}
      </div>

        <div className={cn("grid gap-4", !isPhone && "grid-cols-[minmax(0,1fr)_minmax(300px,380px)]")}>
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                <TextInput type="search" aria-label="Filter foods" placeholder={view === "mine" ? "Filter my foods" : view === "recipes" ? "Filter recipes" : "Filter built-in foods"} value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" />
              </div>
              <IconButton label={onlyFavs ? "Show all" : "Only favourites"} icon={Star} active={onlyFavs} onClick={() => setOnlyFavs(!onlyFavs)} />
            </div>
            {view === "builtin" && (
              <ScrollRow>
                <Chip active={!cat} onClick={() => setCat(null)}>
                  All
                </Chip>
                {categories.map((c) => (
                  <Chip key={c} active={cat === c} onClick={() => setCat(cat === c ? null : c)}>
                    {c}
                  </Chip>
                ))}
              </ScrollRow>
            )}
            {list.length ? (
              <FoodList foods={list} favs={favs} settings={s} selected={isPhone ? null : sel?.id ?? null} onOpen={openFood} />
            ) : view === "mine" && !q ? (
              <EmptyState
                icon={Apple}
                title="Your own foods"
                text="Foods you make, scan or look up are kept here, with your own serving sizes."
                action={
                  item.canEdit && (
                    <ItemButton variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setEditor({})}>
                      Create a food
                    </ItemButton>
                  )
                }
              />
            ) : view === "recipes" && !q && !onlyFavs ? (
              <EmptyState icon={ChefHat} title="No recipes yet" text="Every recipe in your Recipes app shows here as a food, ready to log by the serving." />
            ) : (
              <p className="px-1 text-sm text-[var(--text-muted)]">No foods match.</p>
            )}
            {view === "builtin" && (
              <p className="px-1 text-xs text-[var(--text-muted)]">Generic foods per 100 g, rounded from USDA FoodData Central reference values. Copy one to adjust it.</p>
            )}
          </div>
          {!isPhone && (
            <div className="sticky top-4 self-start">
              {sel ? <FoodDetail key={sel.id} food={sel} item={item} macros={macros} fav={favs.has(sel.id)} onEdit={() => setEditor(sel.id.startsWith("b:") ? copyOf(sel) : sel)} /> : <Card className="text-sm text-[var(--text-muted)]">Pick a food to see its nutrition.</Card>}
            </div>
          )}
        </div>

      {isPhone && item.canEdit && view === "mine" && <Fab label="New food" icon={Plus} onClick={() => setEditor({})} />}
      {isPhone && sel && (
        <Sheet open onClose={() => setSelected(null)} title={sel.name}>
          <FoodDetail key={sel.id} food={sel} item={item} macros={macros} fav={favs.has(sel.id)} bare onEdit={() => (setSelected(null), setEditor(copyOf(sel)))} />
        </Sheet>
      )}
      <FoodEditor open={!!editor} onClose={() => setEditor(null)} item={item} food={editor} onSaved={(f) => setSelected(f.id)} />
    </Page>
  );
}

function copyOf(f: Food): Partial<Food> {
  const { id: _id, category: _c, ...rest } = f;
  void _id;
  void _c;
  return { ...rest, source: "copy", name: f.name };
}

function FoodList({ foods, favs, settings, selected, onOpen }: { foods: Food[]; favs: Set<string>; settings: MealsData["settings"]; selected: string | null; onOpen: (f: Food) => void }) {
  const parent = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({ count: foods.length, getScrollElement: () => parent.current, estimateSize: () => 57, overscan: 8 });
  return (
    <div ref={parent} className="max-h-[calc(100dvh-280px)] min-h-[200px] overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
      <div style={{ height: v.getTotalSize(), position: "relative" }}>
        {v.getVirtualItems().map((row) => {
          const f = foods[row.index];
          return (
            <div key={f.id} style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${row.start}px)` }} className="border-b border-[var(--border)]">
              <ListRow
                onClick={() => onOpen(f)}
                selected={selected === f.id}
                leading={favs.has(f.id) ? <Star className="h-4 w-4 fill-current text-[var(--item-accent)]" aria-label="Favourite" /> : <span className="w-4" />}
                title={
                  <span className="flex items-center gap-1.5">
                    <span className="truncate">{foodLabel(f)}</span>
                    {f.source === "ai" && <EstBadge />}
                  </span>
                }
                subtitle={[defaultPortionText(f, settings), f.servings.length ? `${fmtEnergy(f.per100.kcal, settings)} per 100 ${f.liquid ? "ml" : "g"}` : ""].filter(Boolean).join(" · ")}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FoodDetail({ food, item, macros, fav, onEdit, bare }: { food: Food; macros: Macros; item: ItemHandle<MealsData>; fav: boolean; onEdit: () => void; bare?: boolean }) {
  const s = meals(item.data).settings;
  const builtin = food.id.startsWith("b:");
  const recipe = food.recipe;
  const navigate = useNavigate();
  const [serving, setServing] = useState<string>(() => food.default_serving ?? food.servings[0]?.id ?? "100");
  const grams = serving === "100" ? 100 : food.servings.find((x) => x.id === serving)?.grams ?? 100;
  const n = recipe ? food.per100 : scaleTotals(food.per100, grams / 100);
  const older = useOlder(item);
  const used = useMemo(() => {
    if (!older) return 0; // not known yet: rather nothing than too few
    let times = older.foods[food.id] ?? 0;
    for (const d of newDays(item)) for (const e of d.entries ?? []) if (e.food_ref === food.id) times++;
    return times;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.data, item.apart, older, food.id]);
  const body = (
    <div className="flex flex-col gap-3">
      {!bare && (
        <div>
          <p className="text-base font-semibold text-[var(--text)]">{food.name}</p>
          <p className="text-xs text-[var(--text-muted)]">{[food.brand, recipe ? (recipe.from ? `Recipe from ${recipe.from}` : "Recipe") : builtin ? food.category : food.source === "off" ? "Open Food Facts" : "My food", food.barcode].filter(Boolean).join(" · ")}</p>
        </div>
      )}
      {recipe ? (
        <p className="text-sm text-[var(--text-muted)]">Per serving. The recipe makes {fmtNum(recipe.servings)}.</p>
      ) : (
      <Field label="Per">
        <Select value={serving} onChange={(e) => setServing(e.target.value)} aria-label="Serving">
          <option value="100">100 {food.liquid ? "ml" : "g"}</option>
          {food.servings.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label} ({fmtNum(x.grams)} {food.liquid ? "ml" : "g"})
            </option>
          ))}
        </Select>
      </Field>
      )}
      {recipe && !recipe.known ? <RecipeUnknown food={food} /> : <NutrientTable n={n} settings={s} showMicros={!recipe} />}
      {used > 0 && <p className="text-xs text-[var(--text-muted)]">You had it {used === 1 ? "once" : `${used} times`}.</p>}
      {food.notes && <p className="text-xs text-[var(--text-muted)]">{food.notes}</p>}
      {item.canEdit && (
        <div className="flex flex-wrap gap-2">
          <ItemButton
            size="sm"
            icon={<Star className={cn("h-4 w-4", fav && "fill-current")} />}
            onClick={() => {
              const on = !fav;
              item.update((d) => {
                if (on && !d.favourites.includes(food.id)) d.favourites.push(food.id);
                if (!on) d.favourites = d.favourites.filter((x) => x !== food.id);
              });
            }}
          >
            {fav ? "Unstar" : "Favourite"}
          </ItemButton>
          {!recipe && (
            <ItemButton size="sm" icon={builtin ? <CopyPlus className="h-4 w-4" /> : <Pencil className="h-4 w-4" />} onClick={onEdit}>
              {builtin ? "Copy to my foods" : "Edit"}
            </ItemButton>
          )}
          {recipe?.known && (
            <ItemButton size="sm" icon={<ExternalLink className="h-4 w-4" />} onClick={() => navigate(recipe.href)}>
              Open recipe
            </ItemButton>
          )}
          {(!recipe || recipe.known) && <ItemButton
            size="sm"
            variant="primary"
            icon={<Plus className="h-4 w-4" />}
            onClick={() => {
              const day = todayNow();
              const slot = guessSlot(s.meal_slots);
              const sv = food.servings.find((x) => x.id === serving);
              const p = recipe ? portionOf(food, 1, "serving", null) : {
                name: food.name,
                brand: food.brand,
                food_ref: food.id,
                amount: sv ? 1 : 100,
                unit: (sv ? "serving" : food.liquid ? "ml" : "g") as "serving" | "ml" | "g",
                serving_id: sv?.id ?? null,
                serving_label: sv?.label ?? "",
                grams,
                n,
                estimate: false,
              };
              macros.logPortion(p, slot, recipe ? "mealplan" : "food", day);
            }}
          >
            Put it in today
          </ItemButton>}
        </div>
      )}
    </div>
  );
  return bare ? body : <Card>{body}</Card>;
}
