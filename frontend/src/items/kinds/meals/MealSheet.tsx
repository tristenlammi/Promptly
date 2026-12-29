import { Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { TextInput } from "@/components/shared/Field";
import { Segmented } from "@/components/shared/Segmented";
import type { ItemHandle } from "@/items/useItem";
import { uid } from "@/items/ui";
import { toast } from "@/store/toastStore";

import { macrosApi, useFoodPool } from "./api";
import { Amount, Kcal, MacroDots, PlusRound, unitWord } from "./bits";
import { portionOfLine } from "./Lines";
import { dayOf, errorText, fmtEnergy, fullPortion, meals, portionOf, searchFoods, servingOf, total, visibleSlots } from "./lib";
import { onPlate, Plate } from "./plate/Plate";
import { amountWords, listWords, perServe, portionOfEntry, rowsOf, shortName, stepped, times } from "./rows";
import type { Food, MealsData, Portion, SavedMeal } from "./types";
import type { Macros } from "./useMacros";

/** One to change, or what a new one starts with. */
export type MealStart = { id: string } | { items: Portion[]; slot?: string | null; name?: string };
type From = "foods" | "today" | "recipe";

const MOST = 40;
/** A food as a plain amount of it. */
const plain = (f: Food): Portion => (f.recipe ? portionOf(f, 1, "serving", null) : portionOf(f, servingOf(f, null) ? 1 : 100, servingOf(f, null) ? "serving" : f.liquid ? "ml" : "g", servingOf(f, null)?.id ?? null));

/** Make a meal, or change one. The days it was already in stay as they were. */
export function MealSheet({ item, macros, today, start, onClose }: { item: ItemHandle<MealsData>; macros: Macros; today: string; start: MealStart | null; onClose: () => void }) {
  const isNew = !!start && !("id" in start);
  const was = start && "id" in start ? meals(item.data).meals.find((m) => m.id === start.id) : undefined;
  return (
    <Dialog open={!!start && (isNew || !!was)} onClose={onClose} label={isNew ? "New meal" : was?.name} widthClass="max-w-[520px]">
      {start && (isNew || was) && <Editor key={was?.id ?? "new"} item={item} macros={macros} today={today} was={was} start={"id" in start ? undefined : start} onClose={onClose} />}
    </Dialog>
  );
}

function Editor({ item, macros, today, was, start, onClose }: { item: ItemHandle<MealsData>; macros: Macros; today: string; was?: SavedMeal; start?: Exclude<MealStart, { id: string }>; onClose: () => void }) {
  const data = meals(item.data);
  const s = data.settings;
  const can = item.canEdit;
  const [name, setName] = useState(was?.name ?? start?.name ?? "");
  const [nicks, setNicks] = useState((was?.nicknames ?? []).join(", "));
  const [slot, setSlot] = useState<string>(was?.slot ?? start?.slot ?? "");
  const [items, setItems] = useState<Portion[]>(() => (was?.items ?? start?.items ?? []).map((x) => fullPortion(x)));
  const [from, setFrom] = useState<From>("foods");
  const [asked, setAsked] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const { resolve } = useFoodPool(data);

  const add = (more: Portion[]) => setItems((xs) => [...xs, ...more].slice(0, MOST));
  const step = (i: number, by: 1 | -1) =>
    setItems((xs) =>
      xs.map((p, j) => {
        if (j !== i) return p;
        const to = stepped(p, by);
        const food = p.estimate ? null : resolve(p.food_ref);
        return food && !food.recipe ? portionOf(food, to, p.unit, p.serving_id) : times(p, to / (p.amount || 1));
      }),
    );
  const sum = total(items);
  const guess = items.some((p) => p.estimate);
  const nicknames = nicks
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 8);
  const taken = data.meals.find((m) => m.id !== was?.id && m.name.trim().toLowerCase() === name.trim().toLowerCase());

  const save = () => {
    if (!name.trim()) {
      setAsked(true);
      field.current?.focus();
      return;
    }
    const next = { name: name.trim().slice(0, 80), slot: slot || null, items, nicknames };
    if (was) {
      item.update((d) => {
        const m = d.meals.find((x) => x.id === was.id);
        if (m) Object.assign(m, next);
      });
      toast.success(`${next.name} is changed. The days you already had it stay as they were.`);
    } else {
      const made: SavedMeal = { id: uid("m"), created: new Date().toISOString(), ...next };
      item.update((d) => {
        if (!d.meals.some((m) => m.id === made.id)) d.meals.push(made);
      });
      toast.success(`${next.name} is saved. Next time, just write its name.`);
    }
    onClose();
  };
  const remove = () => {
    if (!was) return;
    const kept = was;
    const at = data.meals.findIndex((m) => m.id === was.id);
    item.update((d) => void (d.meals = d.meals.filter((m) => m.id !== kept.id)));
    toast.info(`${kept.name} is gone from your meals`, { action: { label: "Undo", onClick: () => item.update((d) => void (d.meals.some((m) => m.id === kept.id) || d.meals.splice(at, 0, kept))) } });
    onClose();
  };

  return (
    <div className="mc-sheet">
      <div className="mc-sheet-top">
        <Plate foods={onPlate(items)} size={104} />
        <div>
          <input
            ref={field}
            className="mc-name"
            aria-label="Name"
            aria-invalid={asked && !name.trim()}
            placeholder="Name it, like Usual breakfast"
            value={name}
            maxLength={80}
            disabled={!can}
            // eslint-disable-next-line jsx-a11y/no-autofocus
            autoFocus={!was}
            onChange={(e) => setName(e.target.value)}
          />
          {items.length > 0 && <MacroDots n={sum} />}
          {asked && !name.trim() && <small role="alert">It needs a name, so you can call it by it.</small>}
          {taken && <small>You already have one called {taken.name}. Then you'd be asked which.</small>}
        </div>
      </div>

      {can && (
        <>
          {was ? (
            <div className="h-4" />
          ) : (
            <Segmented
              label="Where from"
              className="mb-2 mt-4 w-full"
              value={from}
              onChange={setFrom}
              options={[
                { value: "foods", label: "Pick foods" },
                { value: "today", label: "From today" },
                { value: "recipe", label: "From a recipe" },
              ]}
            />
          )}
          <Finder key={from} item={item} from={from} today={today} have={items} onAdd={add} onName={(n) => !name.trim() && setName(n)} />
        </>
      )}

      {items.length > 0 && (
        <ul className="mc-items">
          {items.map((p, i) => (
            <li key={`${i}${p.name}`} className="mc-line">
              <span className="mc-line-what">
                <b>{shortName(p)}</b>
                <small>
                  <Kcal kcal={p.n.kcal} guess={p.estimate} s={s} />
                  {p.estimate && (p.why ? `, a guess: ${p.why}` : ", a guess")}
                </small>
              </span>
              {can && (
                <>
                  <Amount name={shortName(p)} value={amountWords(p) || "1"} onLess={() => step(i, -1)} onMore={() => step(i, 1)} />
                  <button type="button" className="ui-ib -ml-1 -mr-2" aria-label={`Leave out ${shortName(p)}`} onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))}>
                    <X className="h-4 w-4" />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {items.length > 0 && can && (
        <>
          <label className="mc-field">
            <span>You also call it</span>
            <TextInput aria-label="You also call it" placeholder="my brekkie, the usual" value={nicks} maxLength={200} onChange={(e) => setNicks(e.target.value)} />
          </label>
          <div className="mc-field mc-field-stack">
            <span>Usually</span>
            <div className="mc-picks" role="group" aria-label="Usually">
              {[...visibleSlots(s), { id: "", name: "Any time" }].map((x) => (
                <button key={x.id} type="button" aria-pressed={slot === x.id} onClick={() => setSlot(x.id)}>
                  {x.name}
                </button>
              ))}
            </div>
          </div>
          <div className="mc-foot">
            {was && (
              <Button variant="ghost" onClick={remove}>
                Delete
              </Button>
            )}
            {was && (
              <Button
                onClick={() => {
                  macros.logMeal({ ...was, name: name.trim() || was.name, slot: slot || null, items }, 1, today);
                  onClose();
                }}
              >
                Put it in today
              </Button>
            )}
            <Button variant="primary" className="flex-1" onClick={save}>
              Save, {guess ? "about " : ""}
              {fmtEnergy(guess ? Math.round(sum.kcal / 10) * 10 : sum.kcal, s)} {unitWord(s)}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** Where its foods come from: the list, what's in today, a recipe. */
function Finder({ item, from, today, have, onAdd, onName }: { item: ItemHandle<MealsData>; from: From; today: string; have: Portion[]; onAdd: (p: Portion[]) => void; onName: (n: string) => void }) {
  const data = meals(item.data);
  const s = data.settings;
  const { pool, recipes, favs, resolve } = useFoodPool(data);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const words = q.trim();
  // "two eggs" finds eggs.
  const bare = words.replace(/^(?:\d+(?:[.,]\d+)?\s*(?:g|ml|cups?|slices?|x)?|a|an|one|two|three|half an?)\s+/i, "");
  const found = useMemo(() => (from === "foods" && bare.length > 1 ? searchFoods(pool, bare, favs, 6) : []), [from, bare, pool, favs]);
  const rows = useMemo(() => (from === "today" ? rowsOf(dayOf(item.data, today).entries, s) : []), [from, item.data, today, s]);
  const known = useMemo(() => {
    const all = recipes.filter((r) => r.recipe?.known);
    return words ? searchFoods(all, words, favs, 8) : [...all].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 8);
  }, [recipes, words, favs]);

  // The box's own reading: "two eggs and toast" is two foods, and one nobody knows is guessed.
  const read = async () => {
    if (!words || busy) return;
    setBusy(true);
    try {
      const a = await macrosApi.box(item.fileId, words, null, today);
      let lines = a.kind === "foods" ? a.lines : [];
      if (!lines.length) lines = [{ name: words, what: "", one: null, count: 1, step: 1, log: null, source: "unknown", guess: true, why: "", said: words }];
      const missing = lines.filter((l) => !l.one).map((l) => l.said ?? l.name);
      if (missing.length) {
        const guessed = await macrosApi.guess(item.fileId, missing);
        lines = lines.map((l) => (l.one ? l : guessed[missing.indexOf(l.said ?? l.name)] ?? l));
      }
      const good = lines.filter((l) => l.one);
      if (good.length) {
        onAdd(good.flatMap((l) => portionOfLine(l, data, resolve)));
        setQ("");
      }
      if (good.length < lines.length) toast.info(`I don't know ${lines.find((l) => !l.one)!.name}. You can make it under Your foods.`);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => setQ(""), [from]);

  if (from === "today")
    return rows.length ? (
      <div className="mc-hints">
        {rows.map((r) => (
          <div key={r.key} className="mc-hint">
            <Plate foods={onPlate(r.entries)} size={40} />
            <span>
              <b>{r.name}</b>
              <small>{r.entries.length > 1 ? listWords(r.entries) : amountWords(r.entries[0])}</small>
            </span>
            <Kcal kcal={r.n.kcal} guess={r.guess} s={s} />
            <PlusRound label={`Use ${r.name}`} onClick={() => onAdd(r.mealId ? perServe(r) : r.entries.map(portionOfEntry))} />
          </div>
        ))}
      </div>
    ) : (
      <p className="mc-fine">Nothing in today yet.</p>
    );

  return (
    <div>
      <form
        className="mc-find"
        onSubmit={(e) => {
          e.preventDefault();
          if (from === "foods") void read();
          else if (known[0]) onAdd([plain(known[0])]);
        }}
      >
        <Search className="h-[18px] w-[18px]" aria-hidden />
        <input aria-label={from === "foods" ? "Add a food" : "Find a recipe"} placeholder={from === "foods" ? "Add a food, like two eggs" : "Find a recipe"} value={q} maxLength={200} autoComplete="off" enterKeyHint="done" onChange={(e) => setQ(e.target.value)} />
        {busy && <span className="ui-spin" />}
      </form>
      <div className="mc-hints !border-0">
        {(from === "recipe" ? known : found)
          .filter((f) => !have.some((p) => p.food_ref === f.id))
          .slice(0, from === "recipe" ? 8 : 5)
          .map((f) => {
            const p = plain(f);
            return (
              <div key={f.id} className="mc-hint">
                <span>
                  <b>{f.name}</b>
                  <small>{f.recipe ? "One serve" : [f.brand, amountWords(p) || "One"].filter(Boolean).join(", ")}</small>
                </span>
                <Kcal kcal={p.n.kcal} s={s} />
                <PlusRound
                  label={`Add ${f.name}`}
                  onClick={() => {
                    onAdd([p]);
                    if (f.recipe) onName(f.name);
                    setQ("");
                  }}
                />
              </div>
            );
          })}
        {from === "recipe" && !known.length && <p className="mc-fine">{words ? "No recipe like that has its calories worked out." : "Recipes that know their calories show up here."}</p>}
        {from === "foods" && words.length > 1 && !found.length && (
          <button type="button" className="mc-hint" disabled={busy} onClick={() => void read()}>
            <span>
              <b>{words}</b>
              <small>{busy ? "Working it out…" : "Not in your foods. Tap for a guess you can change."}</small>
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
