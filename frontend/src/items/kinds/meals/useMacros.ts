import { useCallback, useRef, useState } from "react";

import type { ItemHandle } from "@/items/useItem";
import { toast } from "@/store/toastStore";

import { macrosApi } from "./api";
import { ensureDay, errorText, makeEntry, meals } from "./lib";
import { addEntries, dropEntries, mealEntries, MOST_A_DAY, onDay, scaleWords, slotOf, times, type Row } from "./rows";
import type { BoxLine, Entry, MealsData, Portion, SavedMeal, Suggestion } from "./types";

/** What was logged a moment ago: its line opens with how much, and Undo. */
export interface Fresh {
  key: string;
  day: string;
  at: number;
}

/** One thing from the box, the way ``log_lines`` takes it. */
export const lineOut = (l: BoxLine) => ({ count: l.count, ...(l.log ?? { name: l.name, portion: l.what }), why: l.why, guess: l.guess, one: l.one ?? undefined });

/**
 * Everything that changes the diary, in one place. Each says which day it
 * used, and each can be taken back without touching anything else.
 */
export function useMacros(item: ItemHandle<MealsData>, day: string, today: string, showing: boolean) {
  const [fresh, setFresh] = useState<Fresh | null>(null);
  const [just, setJust] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const told = useRef("");
  const here = useRef({ day, showing });
  here.current = { day, showing };
  const { fileId, update, runAction, accept, refresh } = item;

  /** Its last word goes: the box is about to answer in the same spot. */
  const hush = useCallback(() => toast.dismiss(told.current), []);

  const landed = useCallback(
    (key: string, ids: string[], on: string, name: string, lines = 1) => {
      const words = `${name} is in, ${onDay(on, today)}`;
      setSaid(words);
      setJust(key);
      if (lines === 1 && here.current.showing && here.current.day === on) setFresh({ key, day: on, at: Date.now() });
      else
        told.current = toast.success(words, {
          action: { label: "Undo", onClick: () => update((d) => dropEntries(d, on, ids)) },
        });
    },
    [today, update],
  );

  const add = useCallback(
    (es: Entry[], on: string, name: string) => {
      if ((item.data.days[on]?.entries.length ?? 0) + es.length > MOST_A_DAY) return void toast.error("That day is full.");
      update((d) => addEntries(d, on, es));
      landed(es[0].group ?? es[0].id, es.map((e) => e.id), on, name, new Set(es.map((e) => e.group ?? e.id)).size);
    },
    [item.data.days, landed, update],
  );

  /** A named meal. Works without a connection. */
  const logMeal = useCallback(
    (m: SavedMeal, scale = 1, on = day, slot = slotOf(m, meals(item.data).settings)) => {
      const much = scaleWords(scale);
      add(mealEntries(m, scale, slot, on), on, much ? `${m.name} (${much})` : m.name);
    },
    [add, day, item.data],
  );

  const logPortion = useCallback((p: Portion, slot: string, source: Entry["source"], on = day) => add([makeEntry(p, slot, source, on)], on, p.name), [add, day]);

  const act = useCallback(
    async (name: string, args: Record<string, unknown>) => {
      try {
        const r = await runAction<{ date: string; group: string; name: string; entry_ids?: string[]; lines?: number }>(name, args);
        landed(r.result.group, r.result.entry_ids ?? [r.result.group], r.result.date, r.result.name, r.result.lines);
        return true;
      } catch (e) {
        toast.error(errorText(e));
        return false;
      }
    },
    [landed, runAction],
  );

  const take = useCallback((s: Suggestion) => act("log_suggestion", { key: s.key }), [act]);
  const logLines = useCallback(
    (lines: BoxLine[], where: { slot: string; date: string; time?: string | null }) => act("log_lines", { lines: lines.map(lineOut), slot: where.slot, date: where.date, ...(where.time ? { time: where.time } : {}) }),
    [act],
  );

  const wave = useCallback(
    async (s: Suggestion) => {
      const go = (back: boolean) => runAction("wave_away", { key: s.key, back }).catch((e) => void toast.error(errorText(e)));
      await go(false);
      told.current = toast.info(`${s.name}: not today`, { action: { label: "Undo", onClick: () => void go(true) } });
    },
    [runAction],
  );

  /** Water, "same as yesterday", "only one egg": the server does it and knows how to undo it. */
  const say = useCallback(
    async (text: string, pick?: string) => {
      try {
        const r = await macrosApi.do(fileId, text, just, pick, day);
        accept(r.data, r.revision);
        setSaid(r.says);
        if (r.logged) setJust(r.logged);
        setFresh((f) => f && { ...f, at: Date.now() });
        const undo = r.undo;
        told.current = toast.success(r.says, undo ? { action: { label: "Undo", onClick: () => void macrosApi.undo(undo).then(refresh, (e) => toast.error(errorText(e))) } } : undefined);
        return true;
      } catch (e) {
        toast.error(errorText(e));
        return false;
      }
    },
    [accept, day, fileId, just, refresh],
  );

  const put = useCallback(
    (on: string, ids: string[], fn: (e: Entry) => Partial<Entry>) =>
      update((d) => {
        for (const e of ensureDay(d, on).entries) if (ids.includes(e.id)) Object.assign(e, fn(e));
      }),
    [update],
  );

  /** So much of it, reckoned from how it was (``base``), so ½ and back is exact. */
  const resize = useCallback(
    (on: string, base: Entry[], was: number, to: number) => {
      const by = new Map(base.map((e) => [e.id, times(e, to / was)]));
      put(on, base.map((e) => e.id), (e) => {
        const x = by.get(e.id)!;
        return { amount: x.amount, grams: x.grams, n: x.n, ...(e.meal_id || e.meal_name ? { meal_scale: to } : {}) };
      });
    },
    [put],
  );

  /** Changed in another way: the sizes under a fresh line start from here. */
  const change = useCallback(
    (on: string, ids: string[], fn: (e: Entry) => Partial<Entry>) => {
      put(on, ids, fn);
      setFresh((f) => f && { ...f, at: Date.now() });
    },
    [put],
  );

  const drop = useCallback(
    (on: string, r: Pick<Row, "ids" | "name" | "entries">, quiet = false) => {
      const kept = r.entries.map((e) => ({ ...e }));
      update((d) => dropEntries(d, on, r.ids));
      setFresh(null);
      setJust(null);
      if (!quiet) told.current = toast.info(`${r.name} is out, ${onDay(on, today)}`, { action: { label: "Undo", onClick: () => update((d) => addEntries(d, on, kept)) } });
    },
    [today, update],
  );

  const move = useCallback(
    (from: string, r: Row, to: string) => {
      const go = (a: string, b: string, es: Entry[]) =>
        update((d) => {
          dropEntries(d, a, r.ids);
          addEntries(d, b, es);
        });
      const kept = r.entries.map((e) => ({ ...e }));
      go(from, to, kept);
      setFresh(null);
      told.current = toast.success(`${r.name} is ${onDay(to, today)} now`, { action: { label: "Undo", onClick: () => go(to, from, kept) } });
    },
    [today, update],
  );

  const water = useCallback(
    (ml: number) =>
      update((d) => {
        const x = ensureDay(d, day);
        x.water_ml = Math.max(0, Math.min(20_000, x.water_ml + ml));
      }),
    [day, update],
  );

  return { hush, fresh, setFresh, just, said, logMeal, logPortion, take, logLines, wave, say, change, resize, drop, move, water, add };
}

export type Macros = ReturnType<typeof useMacros>;
