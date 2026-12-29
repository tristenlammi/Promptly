import { useEffect, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { TextArea, TextInput } from "@/components/shared/Field";
import { Toggle } from "@/components/shared/Toggle";
import type { ItemHandle } from "@/items/useItem";
import { addDays, fmtNum, uid } from "@/items/ui";

import { Kcal, unitWord } from "./bits";
import { NutrientTable } from "./components";
import { dayOf, daySlots, energy, ensureDay, meals, microsCoverage, targetsFor, total } from "./lib";
import { useDayHere } from "./older";
import { dayTitle, listWords, onDay } from "./rows";
import type { Entry, MealsData } from "./types";
import type { Macros } from "./useMacros";

type Item = ItemHandle<MealsData>;

export function NumberRow({ name, m, value, of, unit }: { name: string; m?: string; value: number; of: number; unit: string }) {
  return (
    <div className="mc-nr">
      <span>
        {m && <i data-m={m} />}
        {name}
      </span>
      <span>
        <b>{fmtNum(value)}</b> of {fmtNum(of)} {unit}
      </span>
      <em>
        <i data-m={m} style={{ width: `${Math.min(100, (value / (of || 1)) * 100)}%` }} />
      </em>
    </div>
  );
}

/** Behind the big number: the day's food, line by line. */
export function NumbersSheet({ item, day, today, open, onClose, onTargets }: { item: Item; day: string; today: string; open: boolean; onClose: () => void; onTargets: () => void }) {
  const data = meals(item.data);
  const s = data.settings;
  const es = dayOf(item.data, day).entries;
  const n = total(es);
  const t = targetsFor(data.targets, day);
  const [all, setAll] = useState(false);
  const title = dayTitle(day, today);
  return (
    <Dialog open={open} onClose={onClose} title={`${title.name}, ${title.date}`} widthClass="max-w-[460px]">
      <div className="mc">
        <NumberRow name="Calories" value={energy(n.kcal, s)} of={energy(t.kcal, s)} unit={unitWord(s) === "calories" ? "" : "kJ"} />
        <NumberRow name="Protein" m="protein" value={n.protein} of={t.protein} unit="g" />
        <NumberRow name="Carbs" m="carbs" value={n.carbs} of={t.carbs} unit="g" />
        <NumberRow name="Fat" m="fat" value={n.fat} of={t.fat} unit="g" />
        <NumberRow name="Fibre" m="fibre" value={n.fibre} of={t.fibre} unit="g" />
        <NumberRow name="Salt, as sodium" value={n.sodium} of={t.sodium || 2300} unit="mg" />
        {es.some((e) => e.estimate) && <p className="mc-fine">Some of this is a guess, so take it as about right.</p>}
        {all && <NutrientTable n={n} tgt={t} settings={s} showMicros coverage={microsCoverage(es)} />}
        <div className="mt-4 flex flex-wrap justify-between gap-2">
          <Button variant="ghost" onClick={() => setAll(!all)}>
            {all ? "Less" : "Vitamins and the rest"}
          </Button>
          <Button onClick={onTargets}>Change targets</Button>
        </div>
      </div>
    </Dialog>
  );
}

/** "Same as yesterday", or as any other day, or only its lunch. */
export function CopySheet({ item, macros, day, today, open, onClose }: { item: Item; macros: Macros; day: string; today: string; open: boolean; onClose: () => void }) {
  const s = meals(item.data).settings;
  const [from, setFrom] = useState(addDays(day, -1));
  useEffect(() => {
    if (open) setFrom(addDays(day, -1));
  }, [open, day]);
  const at = useDayHere(item, from, open);
  const src = dayOf(item.data, from).entries;
  const groups = daySlots(s, src).filter((g) => g.entries.length);
  const copy = (es: Entry[], name: string) => {
    const groupOf = new Map<string, string>();
    const made = es.map((e) => {
      const key = e.group ?? e.id;
      if (!groupOf.has(key)) groupOf.set(key, uid("g"));
      return { ...(JSON.parse(JSON.stringify(e)) as Entry), id: uid("e"), source: "copy" as const, ...(e.group ? { group: groupOf.get(key) } : {}) };
    });
    macros.add(made, day, name);
    onClose();
  };
  return (
    <Dialog open={open} onClose={onClose} title={`The same, for ${onDay(day, today).replace(/^on /, "")}`} widthClass="max-w-[460px]">
      <div className="mc">
        <label className="mc-field">
          <span>As on</span>
          <TextInput type="date" value={from} max={today} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        </label>
        {at === "here" && src.length ? (
          <>
            {groups.map((g) => (
              <button key={g.slot.id} type="button" className="mc-hint" onClick={() => copy(g.entries, g.slot.name)}>
                <span>
                  <b>{g.slot.name}</b>
                  <small>{listWords(g.entries)}</small>
                </span>
                <Kcal kcal={total(g.entries).kcal} guess={g.entries.some((e) => e.estimate)} s={s} />
              </button>
            ))}
            <Button variant="primary" className="mt-3 w-full" onClick={() => copy(src, "The whole day")}>
              Everything
            </Button>
          </>
        ) : (
          <p className="mc-fine">{at === "here" ? `Nothing was written down ${onDay(from, today)}.` : at === "away" ? "That day needs a connection." : "One moment…"}</p>
        )}
      </div>
    </Dialog>
  );
}

/** A few words about the day, and whether that was everything. */
export function DaySheet({ item, day, title, open, onClose }: { item: Item; day: string; title: string; open: boolean; onClose: () => void }) {
  const d = dayOf(item.data, day);
  const [note, setNote] = useState(d.note);
  useEffect(() => {
    if (open) setNote(d.note);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, day]);
  const done = () => {
    if (note !== d.note) item.update((x) => void (ensureDay(x, day).note = note.slice(0, 2000)));
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={done}
      title={`About ${title.replace(/^on /, "")}`}
      widthClass="max-w-[460px]"
      footer={
        <Button variant="primary" onClick={done}>
          Done
        </Button>
      }
    >
      <div className="mc">
        <TextArea aria-label="Note" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} placeholder="Ate out, a long walk, hungry all afternoon" className="min-h-[96px]" />
        <label className="mc-field">
          <span>
            That was everything
            <small>Then this day counts when working out how much you use</small>
          </span>
          <Toggle label="That was everything" checked={d.complete} onChange={(on) => item.update((x) => void (ensureDay(x, day).complete = on))} />
        </label>
      </div>
    </Dialog>
  );
}
