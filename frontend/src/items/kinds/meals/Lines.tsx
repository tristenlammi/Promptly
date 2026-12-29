import { X } from "lucide-react";

import { NumberInput } from "./components";
import { Amount, Kcal } from "./bits";
import { energy, fullN, fullPortion, portionOf, scaleTotals, toKcal } from "./lib";
import { amountWords, num, portionOfEntry, shortName, times } from "./rows";
import type { BoxLine, Food, MealsData, Portion, Settings, Unit } from "./types";

/* Foods that aren't in the day yet: what the box understood, or a photo shows.
 * Each with a plus and a minus, and a guess says that it is one and why. */

const asPortion = (l: BoxLine): Portion =>
  ({ name: l.name, brand: "", food_ref: (l.log?.food_id as string) ?? null, amount: l.count, unit: (l.per as Portion["unit"]) || "serving", serving_id: null, serving_label: l.per ? "" : l.what }) as Portion;

export const lineName = (l: BoxLine) => shortName(asPortion(l));
export const lineKcal = (l: BoxLine) => (l.one?.kcal ?? 0) * l.count;

export function lineAmount(l: BoxLine): string {
  if (l.source === "meal" || l.source === "recipe") return l.count === 1 ? "1" : num(l.count);
  const said = amountWords(asPortion(l));
  return said.length > 13 ? said.replace(/^(\S+ \S+).*/, "$1") : said || num(l.count);
}

export function stepLine(l: BoxLine, by: 1 | -1): BoxLine {
  const next = Math.round((l.count + by * l.step) * 1000) / 1000;
  return { ...l, count: next > 0.01 ? next : l.count > l.step / 2 + 0.01 ? l.step / 2 : l.count };
}

export function whyOf(l: BoxLine): string {
  if (!l.why) return l.guess ? "a guess" : "";
  return l.guess ? `a guess: ${l.why}` : l.why;
}

export function Line({ l, s, waiting, onChange, onRemove }: { l: BoxLine; s: Settings; waiting?: boolean; onChange: (l: BoxLine) => void; onRemove?: () => void }) {
  const name = lineName(l);
  const why = whyOf(l);
  return (
    <li className="mc-line">
      <span className="mc-line-what">
        <b>{name}</b>
        {l.one ? (
          <small>
            <Kcal kcal={lineKcal(l)} guess={l.guess} s={s} />
            {why && `, ${why}`}
          </small>
        ) : waiting ? (
          <small className="mc-think">Working it out…</small>
        ) : (
          <small>I don't know this one. About how many?</small>
        )}
      </span>
      {l.one || waiting ? (
        <Amount name={name} value={lineAmount(l)} disabled={!l.one} onLess={() => onChange(stepLine(l, -1))} onMore={() => onChange(stepLine(l, 1))} />
      ) : (
        <NumberInput
          ariaLabel={`Calories in ${name}`}
          allowEmpty
          className="w-32"
          suffix={s.energy_unit}
          value={null}
          onChange={(v) => v && v > 0 && onChange({ ...l, one: { kcal: toKcal(v, s) }, source: "typed", guess: false, why: `${Math.round(energy(toKcal(v, s), s))} typed by you` })}
        />
      )}
      {onRemove && (
        <button type="button" className="ui-ib -ml-1 -mr-2" aria-label={`Leave out ${name}`} onClick={onRemove}>
          <X className="h-4 w-4" />
        </button>
      )}
    </li>
  );
}

/** What a line is as foods of a meal, with everything known about them. */
export function portionOfLine(l: BoxLine, data: MealsData, resolve: (ref: string | null | undefined) => Food | null): Portion[] {
  const log = l.log ?? {};
  const meal = log.meal ? data.meals.find((m) => m.id === log.meal) : undefined;
  if (meal) return meal.items.map((p) => times(p, l.count));
  const food = resolve(log.food_id as string | undefined);
  if (food) return [portionOf(food, l.count, (log.unit as Unit) ?? "serving", (log.serving_id as string) ?? null)];
  if (log.entry_id) {
    for (const d of Object.values(data.days)) {
      const e = d.entries.find((x) => x.id === log.entry_id);
      if (e) return [times(portionOfEntry(fullPortion(e)), l.count / Number(log.per ?? 1))];
    }
  }
  return [fullPortion({ name: l.name, amount: l.count, unit: "serving", serving_label: l.what || "1 portion", n: scaleTotals(fullN(l.one), l.count), estimate: l.guess, why: l.guess ? l.why : undefined })];
}
