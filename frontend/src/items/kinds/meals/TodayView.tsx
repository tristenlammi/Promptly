import { ChevronLeft, ChevronRight, CircleCheck, Minus, Plus, X } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { ActionCard } from "@/components/shared/ActionCard";
import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { addDays } from "@/items/ui";
import type { ItemHandle } from "@/items/useItem";

import { useSuggestions } from "./api";
import { Box } from "./Box";
import { nowHM } from "./clock";
import { Kcal, PlusRound, Roll, Sizes, unitWord } from "./bits";
import { dayOf, energy, meals, targetsFor, total, waterOut } from "./lib";
import { useDayHere } from "./older";
import { onPlate, Plate } from "./plate/Plate";
import { clockWords, dayTitle, listWords, mealsByUse, minutes, onDay, rowsOf, slotName, unitTotal, type Row } from "./rows";
import type { Entry, MealsData, Suggestion } from "./types";
import type { Macros } from "./useMacros";

const STAYS = 9000;

/** The time now, for the line across the day. */
function useNow(on: boolean): string {
  const [hm, set] = useState(nowHM);
  useEffect(() => {
    if (!on) return;
    set(nowHM());
    const t = window.setInterval(() => set(nowHM()), 20_000);
    return () => window.clearInterval(t);
  }, [on]);
  return hm;
}

/** Under a line just logged: how much of it, and Undo. It goes by itself. */
function After({ row, day, today, macros }: { row: Row; day: string; today: string; macros: Macros }) {
  const [base] = useState<{ entries: Entry[]; scale: number }>(() => ({ entries: row.entries.map((e) => ({ ...e })), scale: row.scale }));
  const [size, setSize] = useState(row.scale);
  const [held, setHeld] = useState(false);
  const { setFresh } = macros;
  useEffect(() => {
    if (held) return;
    const t = window.setTimeout(() => setFresh(null), STAYS);
    return () => window.clearTimeout(t);
  }, [held, size, setFresh]);
  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div className="mc-after" onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <span className="mc-after-in">In, {onDay(day, today)}</span>
      {(row.mealId || row.entries.length > 1) && (
        <Sizes
          label={`How much of ${row.name}`}
          value={size}
          onChange={(n) => {
            setSize(n);
            macros.resize(day, base.entries, base.scale, n);
          }}
        />
      )}
      <Button size="sm" variant="ghost" onClick={() => macros.drop(day, row, true)}>
        Undo
      </Button>
    </div>
  );
}

function Line({ row, s, fresh, onOpen }: { row: Row; s: MealsData["settings"]; fresh: boolean; onOpen: () => void }) {
  const when = row.time ? clockWords(row.time) : slotName(s, row.slot);
  return (
    <button type="button" className="mc-row" data-fresh={fresh || undefined} onClick={onOpen}>
      <time>{when}</time>
      <Plate foods={onPlate(row.entries)} size={44} />
      <span className="mc-row-what">
        <b>{row.name}</b>
        {row.detail && <small>{row.detail}</small>}
      </span>
      <Kcal kcal={row.n.kcal} guess={row.guess} s={s} />
    </button>
  );
}

function Pencilled({ x, s, onTake, onWave }: { x: Suggestion; s: MealsData["settings"]; onTake: () => Promise<boolean>; onWave: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="mc-row" data-pencil>
      <time>{clockWords(x.time)}</time>
      <Plate foods={x.foods.length ? x.foods.map((name) => ({ name })) : [{ name: x.name }]} size={44} />
      <span className="mc-row-what">
        <b>{x.name}</b>
        <small>{x.why}</small>
      </span>
      <Kcal kcal={x.n.kcal} guess={x.guess} s={s} />
      <button type="button" className="ui-ib mc-wave" aria-label={`Not today: ${x.name}`} title="Not today" onClick={onWave}>
        <X className="h-4 w-4" />
      </button>
      <PlusRound
        dashed
        busy={busy}
        label={`I had it: ${x.name}, today`}
        onClick={() => {
          setBusy(true);
          void onTake().finally(() => setBusy(false));
        }}
      />
    </div>
  );
}

export function TodayView({
  item,
  macros,
  day,
  setDay,
  today,
  wide,
  phone,
  ask,
  onRow,
  onPhoto,
  onNumbers,
  onMeals,
  onNote,
  onTargets,
  mine,
}: {
  item: ItemHandle<MealsData>;
  macros: Macros;
  day: string;
  setDay: (d: string) => void;
  today: string;
  wide: boolean;
  phone: boolean;
  ask: (q: string) => void;
  onRow: (key: string) => void;
  onPhoto: () => void;
  onNumbers: () => void;
  onMeals: () => void;
  onNote: () => void;
  onTargets: () => void;
  mine: boolean;
}) {
  const data = meals(item.data);
  const s = data.settings;
  const d = dayOf(item.data, day);
  const at = useDayHere(item, day);
  const isToday = day === today;
  const now = useNow(isToday);
  const rows = useMemo(() => rowsOf(d.entries, s), [d.entries, s]);
  const sum = useMemo(() => total(d.entries), [d.entries]);
  const tgt = useMemo(() => targetsFor(data.targets, day), [data.targets, day]);
  const offered = useSuggestions(item.fileId, item.revision, isToday && item.canEdit && mine && s.suggestions !== false);
  const [gone, setGone] = useState<Set<string>>(new Set());
  const offers = isToday && offered.data?.today === today ? offered.data.suggestions.filter((x) => !gone.has(x.key) && !(d.waved ?? []).includes(x.key)) : [];
  // The server's newest word on it: something undone is offered again.
  useEffect(() => {
    if (!offered.isPlaceholderData) setGone((g) => (g.size ? new Set() : g));
  }, [offered.data, offered.isPlaceholderData]);
  const hide = (k: string, on: boolean) => setGone((g) => (on ? new Set(g).add(k) : new Set([...g].filter((x) => x !== k))));

  // Rows, what's pencilled in, and now: in the order of the day.
  const line = useMemo(() => {
    const at = minutes(now) ?? 0;
    type Part = { at: number; row?: Row; offer?: Suggestion; now?: true };
    const parts: Part[] = rows.map((row) => ({ at: row.time ? minutes(row.time)! : -1, row }));
    if (!isToday) return parts;
    // Rows without a time keep their place among the others.
    let was = 0;
    for (const p of parts) p.at = p.at < 0 ? was : (was = p.at);
    const cut = parts.filter((p) => p.at <= at).length;
    parts.splice(cut, 0, { at, now: true });
    for (const o of offers) {
      const t = minutes(o.time) ?? at;
      let i = parts.findIndex((p) => p.at > t);
      if (i < 0) i = parts.length;
      parts.splice(i, 0, { at: t, offer: o });
    }
    return parts;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, isToday, now, offered.data, gone, d.waved]);

  const picker = useRef<HTMLInputElement>(null);
  const box = useRef<{ focus: () => void }>(null);
  const title = dayTitle(day, today);

  // A computer: ← and → are the days, T is today, and A is the box.
  useEffect(() => {
    if (phone) return;
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable=true], [role=dialog], [role=menu], [role=tablist]") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowLeft") setDay(addDays(day, -1));
      else if (e.key === "ArrowRight" && day < today) setDay(addDays(day, 1));
      else if (e.key === "t") setDay(today);
      else if (e.key === "a" && item.canEdit) {
        e.preventDefault();
        box.current?.focus();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [phone, day, today, setDay, item.canEdit]);

  const left = tgt.kcal - sum.kcal;
  const guessed = d.entries.some((e) => e.estimate);
  const parts = [
    ["protein", "Protein", sum.protein, tgt.protein, 4],
    ["carbs", "Carbs", sum.carbs, tgt.carbs, 4],
    ["fat", "Fat", sum.fat, tgt.fat, 9],
  ] as const;
  const full = Math.max(tgt.kcal, sum.kcal, 1);
  const own = useMemo(() => mealsByUse(item.data), [item.data]);

  const numbers = (
    <section className="mc-sum" aria-label="The day in numbers">
      <button type="button" className="mc-big" onClick={onNumbers} aria-label={`${Math.round(energy(Math.abs(left), s))} ${unitWord(s)} ${left < 0 ? "over" : "left"}. All the numbers`}>
        <b>
          {guessed && <small>about </small>}
          <Roll value={energy(Math.abs(guessed ? Math.round(left / 10) * 10 : left), s)} />
        </b>
        <span>
          {unitWord(s)} {left < 0 ? "over" : "left"}
        </span>
      </button>
      <div className="mc-bar" aria-hidden>
        {parts.map(([k, , v, , x]) => (
          <i key={k} data-m={k} style={{ width: `${Math.min(100, ((v * x) / full) * 100)}%` }} />
        ))}
      </div>
      <dl className="mc-macros">
        {parts.map(([k, name, v, t]) => (
          <div key={k}>
            <dt>
              <i data-m={k} />
              {name}
            </dt>
            <dd>
              <b>
                <Roll value={v} />
              </b>{" "}
              of {Math.round(t)} g
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );

  const water = (
    <div className="mc-water">
      <span className="mc-drop" style={{ "--full": Math.min(1, d.water_ml / (tgt.water_ml || 2000)) } as CSSProperties} aria-hidden />
      <span className="flex-1">
        <b>{waterOut(d.water_ml, s)}</b> of water
      </span>
      {item.canEdit && (
        <>
          <IconButton label={`Take back ${waterOut(s.water_step_ml, s)}`} icon={Minus} disabled={!d.water_ml} onClick={() => macros.water(-s.water_step_ml)} />
          <IconButton label={`Drank ${waterOut(s.water_step_ml, s)}`} icon={Plus} onClick={() => macros.water(s.water_step_ml)} />
        </>
      )}
    </div>
  );

  const theBox = item.canEdit && <Box ref={box} item={item} macros={macros} day={day} today={today} up={phone} ask={ask} onPhoto={onPhoto} />;
  const never = !rows.length && !offers.length;

  return (
    <div className="mc-day" data-wide={wide || undefined} data-at={at}>
      <div className="mc-scroll promptly-scroll">
        <div className="mc-two">
          <div className="mc-left">
            <header className="mc-dayhead">
              <button type="button" className="mc-date" aria-label={`${title.name} ${title.date}. Pick another day`} onClick={() => picker.current?.showPicker?.()}>
                <h1>{title.name}</h1>
                <span>{title.date}</span>
                <input ref={picker} type="date" tabIndex={-1} aria-hidden value={day} max={addDays(today, 1)} onChange={(e) => e.target.value && setDay(e.target.value)} />
              </button>
              {!isToday && (
                <Button size="sm" variant="ghost" onClick={() => setDay(today)}>
                  Today
                </Button>
              )}
              <IconButton label="The day before" icon={ChevronLeft} onClick={() => setDay(addDays(day, -1))} />
              <IconButton label="The day after" icon={ChevronRight} disabled={day >= today} onClick={() => setDay(addDays(day, 1))} />
            </header>
            {!phone && theBox}
            {!wide && numbers}
            {item.canEdit && mine && !data.profile.onboarded && (
              <ActionCard
                className="mt-4"
                title="What would you like?"
                detail="Lose a little, keep as you are, or gain. Then the numbers fit you."
                actions={[
                  { label: "Set it", main: true, onClick: onTargets },
                  { label: "Not now", onClick: () => item.update((x) => void (x.profile.onboarded = true)) },
                ]}
              />
            )}
            <div className="mc-line-of-day" key={day}>
              {line.map((p) =>
                p.now ? (
                  <div key="now" className="mc-now" aria-hidden>
                    <b>{clockWords(now)}</b>
                    <i />
                  </div>
                ) : p.offer ? (
                  <Pencilled
                    key={p.offer.key}
                    x={p.offer}
                    s={s}
                    onTake={async () => {
                      const ok = await macros.take(p.offer!);
                      if (ok) hide(p.offer!.key, true);
                      return ok;
                    }}
                    onWave={() => void macros.wave(p.offer!)}
                  />
                ) : (
                  <Fragment key={p.row!.key}>
                    <Line row={p.row!} s={s} fresh={macros.fresh?.day === day && p.row!.key === macros.fresh.key} onOpen={() => onRow(p.row!.key)} />
                    {macros.fresh?.day === day && macros.fresh.key === p.row!.key && item.canEdit && <After key={macros.fresh.at} row={p.row!} day={day} today={today} macros={macros} />}
                  </Fragment>
                ),
              )}
              {never && at !== "here" && <p className="mc-none" data-soon={at === "opening" || undefined}>{at === "away" ? "That day is from a while ago, and needs a connection." : "One moment…"}</p>}
              {never && at === "here" && (
                <p className="mc-none">
                  {!isToday ? `Nothing written down ${onDay(day, today)}.` : item.canEdit ? "Write what you had, in your own words. “Two eggs and toast” is enough." : "Nothing yet today."}
                </p>
              )}
            </div>
            {(d.note || d.complete) && (
              <button type="button" className="mc-note" onClick={onNote}>
                {d.complete && (
                  <span>
                    <CircleCheck className="h-4 w-4" /> That was everything
                  </span>
                )}
                {d.note && <p>{d.note}</p>}
              </button>
            )}
            {!wide && water}
          </div>
          {wide && (
            <aside className="mc-right">
              {numbers}
              {water}
              {own.length > 0 && (
                <section>
                  <div className="mc-own-head">
                    <h2>Your meals</h2>
                    <Button size="sm" variant="ghost" onClick={onMeals}>
                      All
                    </Button>
                  </div>
                  {own.slice(0, 5).map((m) => (
                    <div key={m.id} className="mc-own">
                      <Plate foods={onPlate(m.items)} size={44} />
                      <span>
                        <b>{m.name}</b>
                        <small>{listWords(m.items)}</small>
                      </span>
                      <Kcal kcal={unitTotal(m.items)} guess={m.items.some((i) => i.estimate)} s={s} />
                      {item.canEdit && <PlusRound label={`Put ${m.name} in ${onDay(day, today)}`} onClick={() => macros.logMeal(m)} />}
                    </div>
                  ))}
                </section>
              )}
            </aside>
          )}
        </div>
      </div>
      {phone && theBox}
    </div>
  );
}
