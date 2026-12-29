import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { TodayHabit } from "@/api/today";
import { nowISO } from "@/items/ui";
import type { ItemHandle } from "@/items/useItem";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { habitsApi } from "./api";
import { configOn, dayState, dn, ds, isFlexible, logicalToday, logMap, targetOn } from "./engine";
import { buzzFull, closingWords, piecesOf, saidOf, sayIt, type Hands } from "./press";
import type { Habit, HabitsData } from "./types";
import { addToLog, applyHabitEdit, applyTap, clearDay, getLog, logsFull, putBack, startTimer, stopTimer, timerMinutes, writeLog } from "./util";

/** Do I live here? A guest starts nothing together (the server says so too). */
export const useAtHome = () => useAuthStore((s) => s.user?.lives_here !== false);

/** Today as the person counts it, turning over at their own end of the day. */
export function useToday(dayEndsAt: number): string {
  const [today, setToday] = useState(() => logicalToday(dayEndsAt));
  useEffect(() => {
    const look = () => setToday(logicalToday(dayEndsAt));
    look();
    const t = window.setInterval(look, 30_000);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", look);
    };
  }, [dayEndsAt]);
  return today;
}

export const AROUND = ["habits", "around"] as const;

/** What we do together, invites, and Sunday's idea. */
export function useAround(own: boolean) {
  return useQuery({ queryKey: AROUND, queryFn: habitsApi.around, enabled: own, refetchInterval: (q) => (q.state.data?.circles.length ? 15_000 : 60_000) }).data;
}

/** One day of the page: every habit that's on, as its circle draws it. */
export function circlesOf(data: HabitsData, day: string, today: string): TodayHabit[] {
  const n = dn(day);
  const t = dn(today);
  const ws = data.settings.week_start;
  const out: TodayHabit[] = [];
  for (const h of data.habits) {
    if (h.archived) continue;
    const logs = logMap(h);
    const st = dayState(h, n, t, ws, logs);
    if (!st.due && !st.done && !st.skipped && !st.value) continue;
    const rules = configOn(h, n);
    const p = st.period;
    out.push({
      id: h.id,
      name: h.name,
      emoji: h.emoji,
      icon: h.icon,
      color: h.color,
      type: rules.type,
      target: targetOn(rules, n),
      unit: h.unit,
      done: st.done,
      value: st.value,
      must: isFlexible(rules) ? !!p && p.required - p.done >= p.left : st.due,
      in_tasks: h.in_tasks !== false,
      source: h.source,
      circle_id: h.circle_id,
      timer: day === today ? h.active_timer?.started_at : null,
      rest: st.skipped,
    });
  }
  return out;
}

/** The days a circle has to be done: not resting, not "3 times a week" with days to spare. */
export const counted = (cs: TodayHabit[]) => cs.filter((c) => !c.rest && (c.done || c.must));

/** Everything the page can do to its habits, each with an Undo. */
export function useHabits(item: ItemHandle<HabitsData>, today: string, circles: Parameters<typeof piecesOf>[0]) {
  const qc = useQueryClient();
  const { update, canEdit, data } = item;

  const full = useCallback(
    (id: string, day: string) => {
      const h = data.habits.find((x) => x.id === id);
      if (!h || !logsFull(h, day)) return false;
      sayIt(`${h.name} is full: ${h.logs.length} days. Put its older years away with "Archive older data".`);
      return true;
    },
    [data],
  );

  const words = useCallback(
    (c: TodayHabit, value: number, done: boolean, day: string) => {
      const us = day === today ? piecesOf(circles, { ...c, done }) : null;
      if (!done || c.done || !us || us.length < 2 || !us.every((p) => p.today)) return saidOf(c, value, done);
      buzzFull();
      return `${c.name}: done. ${closingWords(us, null)}`;
    },
    [circles, today],
  );

  const handsOf = useCallback(
    (c: TodayHabit, day: string): Hands => {
      const before = () => {
        const h = data.habits.find((x) => x.id === c.id);
        const log = h && getLog(h, day);
        return log ? { ...log } : undefined;
      };
      const back = (log: ReturnType<typeof before>) => () => {
        const at = nowISO();
        update((d) => putBack(d, c.id, day, log, at));
      };
      const undoAdd = (by: number) => () => {
        const at = nowISO();
        update((d) => addToLog(d, c.id, day, -by, at));
      };
      return {
        tap: () => {
          if (!canEdit || full(c.id, day)) return;
          const at = nowISO();
          const was = before();
          update((d) => applyTap(d, c.id, day, at));
          if (c.rest) return sayIt(`${c.name} is back on`, back(was));
          if (c.type === "count") return sayIt(words(c, c.value + 1, c.value + 1 >= c.target, day), undoAdd(1));
          sayIt(words(c, c.done ? 0 : Math.max(c.value, c.target), !c.done, day), back(was));
        },
        set: (value) => {
          if (!canEdit || full(c.id, day)) return;
          const at = nowISO();
          const was = before();
          const by = value - c.value;
          update((d) => (value <= 0 ? clearDay(d, c.id, day, at) : by === -1 ? addToLog(d, c.id, day, -1, at) : writeLog(d, c.id, day, { value, skipped: false, reason: "", src: "" }, at)));
          sayIt(words(c, value, value >= c.target, day), back(was));
        },
        start: () => {
          const at = nowISO();
          update((d) => startTimer(d, c.id, day, at));
        },
        stop: () => {
          const at = nowISO();
          const t = data.habits.find((x) => x.id === c.id)?.active_timer;
          if (!t) return;
          const minutes = Math.min(1440, timerMinutes(t.started_at, at));
          update((d) => void stopTimer(d, c.id, at));
          sayIt(`${c.name}: ${minutes} minute${minutes === 1 ? "" : "s"}`, () => {
            const at2 = nowISO();
            update((d) => addToLog(d, c.id, t.day, -minutes, at2));
          });
        },
      };
    },
    [canEdit, data, full, update, words],
  );

  /** Change some of a habit's fields. The days so far keep the rules they had. */
  const change = useCallback(
    (id: string, patch: Partial<Habit>, applyToPast = false) => {
      update((d) => {
        const h = d.habits.find((x) => x.id === id);
        if (h) applyHabitEdit(h, structuredClone(patch), today, applyToPast);
      });
    },
    [today, update],
  );

  /** Something the server does beside the file: our own changes land first, and the page looks again after. */
  const away = useCallback(
    async <R,>(fn: () => Promise<R>): Promise<R | null> => {
      try {
        await item.runAction("habit_stats");
        const r = await fn();
        await item.refresh();
        await Promise.all([qc.invalidateQueries({ queryKey: AROUND }), qc.invalidateQueries({ queryKey: ["today"] })]);
        return r;
      } catch (e) {
        toast.error(apiErrorMessage(e, "That didn't work. Try again."));
        return null;
      }
    },
    [item, qc],
  );

  /** An action of the app itself (rest, an idea), with words for the toast. */
  const act = useCallback(
    async (name: string, args: Record<string, unknown>, said?: string) => {
      try {
        // Undo puts back the habits it was about, not what was ticked since on others.
        const about = [args.habit, ...((args.habits as string[] | undefined) ?? [])].filter(Boolean);
        const before = structuredClone(item.data.habits).filter((h) => !about.length || about.includes(h.id));
        const r = await item.runAction(name, args);
        sayIt(said ?? r.summary, () =>
          item.update((d) => {
            for (const was of before) {
              const at = d.habits.findIndex((x) => x.id === was.id);
              if (at >= 0) d.habits[at] = was;
            }
          }),
        );
        return true;
      } catch (e) {
        toast.error(apiErrorMessage(e, "That didn't work. Try again."));
        return false;
      }
    },
    [item],
  );

  return useMemo(() => ({ handsOf, change, away, act, words }), [act, away, change, handsOf, words]);
}

export type HabitTools = ReturnType<typeof useHabits>;

/** The day before ``day`` by ``n``. */
export const back = (day: string, n: number) => ds(dn(day) - n);
