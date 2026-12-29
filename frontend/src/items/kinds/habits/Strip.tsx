import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowUpRight, EyeOff } from "lucide-react";

import type { HabitsToday, TodayHabit } from "@/api/today";
import { Menu, MenuButton, type MenuItem } from "@/components/shared/Menu";
import { itemsApi } from "@/items/api";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { habitsApi } from "./api";
import { fitTile, phoneHeight, tileHeight, type Fit } from "./fit";
import { buzzFull, closingWords, PressCircle, piecesOf, saidOf, sayIt } from "./press";

interface Tapped {
  value: number;
  done: boolean;
  day: string;
  before: Record<string, unknown> | null;
}

/** What a tap will show, before the server has said so. */
function after(h: TodayHabit, value?: number): Partial<TodayHabit> {
  if (h.rest) return { rest: false };
  if (value !== undefined) return { value, done: h.type === "yes_no" ? value > 0 : value >= h.target };
  if (h.type === "count") return { value: h.value + 1, done: h.value + 1 >= h.target };
  if (h.done) return { value: 0, done: false };
  return { value: h.type === "duration" ? Math.max(h.value, h.target) : h.type === "avoid" ? 0 : 1, done: true };
}

/** Today's habits with what was just pressed, and the hands to press them. */
function usePressed(section: HabitsToday) {
  const qc = useQueryClient();
  const [now, setNow] = useState<Record<string, Partial<TodayHabit>>>({});
  useEffect(() => setNow({}), [section]);
  const habits = section.habits.map((h) => (now[h.id] ? { ...h, ...now[h.id] } : h));

  const write = async (h: TodayHabit, show: Partial<TodayHabit>, action: string, args: Record<string, unknown>, say: (r: Tapped) => string | null) => {
    setNow((n) => ({ ...n, [h.id]: { ...n[h.id], ...show } }));
    try {
      const done = await itemsApi.action(section.file_id, action, { habit: h.id, ...args });
      const r = (done.result ?? {}) as Tapped;
      const words = say(r);
      if (words) sayIt(words, "before" in r ? () => void write(h, { value: h.value, done: h.done, rest: h.rest, timer: null }, "put_back", { day: r.day, log: r.before }, () => null) : undefined);
    } catch (e) {
      toast.error(apiErrorMessage(e, "That didn't work. Try again."));
    } finally {
      await qc.invalidateQueries({ queryKey: ["today"] });
      setNow((n) => {
        const { [h.id]: _gone, ...rest } = n;
        return rest;
      });
    }
  };
  /** What the toast says; when I'm the last of us it says that instead. */
  const words = (h: TodayHabit, value: number, done: boolean) => {
    const us = piecesOf(section.circles, { ...h, done });
    if (!done || h.done || !us || us.length < 2 || !us.every((p) => p.today)) return saidOf(h, value, done);
    buzzFull();
    return `${h.name}: done. ${closingWords(us, null)}`;
  };
  const handsOf = (h: TodayHabit) => ({
    tap: () => void write(h, after(h), "tap_habit", { day: section.day }, (r) => words(h, r.value, r.done)),
    set: (value: number) => void write(h, after(h, value), "log_habit", { day: section.day, value }, () => words(h, value, !!after(h, value).done)),
    start: () => void write(h, { timer: new Date().toISOString() }, "time_habit", { do: "start" }, () => null),
    stop: () => void write(h, { timer: null }, "time_habit", { do: "stop" }, (r) => `${h.name}: ${(r as unknown as { minutes: number }).minutes} minutes`),
  });
  return { habits, handsOf, mine: now };
}

/**
 * The habits above the tasks: a row of small circles, the same ones as in
 * Habits. In the tile on the board and in Tasks. ``fit`` = how they lie
 * in the room there is, with how many more there are in the last place.
 */
export function HabitStrip({ section, fit }: { section: HabitsToday; fit?: Fit }) {
  const { habits, handsOf, mine } = usePressed(section);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [held, setHeld] = useState<{ at: HTMLElement; h: TodayHabit } | null>(null);
  const [open, setOpen] = useState(false);

  // The last of the others has done it: a small moment.
  const closed = useRef<Record<string, boolean>>({});
  useEffect(() => {
    for (const h of habits) {
      const p = piecesOf(section.circles, h);
      if (!p || p.length < 2) continue;
      const all = p.every((x) => x.today);
      if (all && closed.current[h.id] === false && !mine[h.id]) {
        buzzFull();
        sayIt(`${h.name}. ${closingWords(p, null)}`);
      }
      closed.current[h.id] = all;
    }
  });

  const shown = habits.filter((h) => h.in_tasks !== false);
  const some = fit ? shown.slice(0, fit.shown) : shown;
  return (
    <div className="hc-row" role="group" aria-label="Habits" style={fit ? ({ gridTemplateColumns: `repeat(${fit.across}, minmax(0, 1fr))`, "--hc": `${fit.size}px` } as CSSProperties) : undefined}>
      {some.map((h) => (
        <div key={h.id}>
          <PressCircle
            c={h}
            pieces={piecesOf(section.circles, h)}
            hands={handsOf(h)}
            onMenu={(at) => {
              setHeld({ at, h });
              setOpen(true);
            }}
          />
          <span aria-hidden>{h.name}</span>
        </div>
      ))}
      {shown.length > some.length && (
        <div>
          <Link to={section.url} className="hc hc-more" aria-label={`${shown.length - some.length} more in Habits`}>
            +{shown.length - some.length}
          </Link>
          <span aria-hidden>More</span>
        </div>
      )}
      <Menu
        open={open}
        onClose={() => setOpen(false)}
        anchor={held?.at ?? null}
        label={held?.h.name}
        items={
          held
            ? [
                { label: "Open", icon: ArrowUpRight, onSelect: () => navigate(`${section.url}?habit=${held.h.id}`) },
                { label: "Don't show it here", icon: EyeOff, onSelect: () => void showHere(qc, section, held.h, false) },
              ]
            : []
        }
      />
    </div>
  );
}

async function showHere(qc: ReturnType<typeof useQueryClient>, section: HabitsToday, h: TodayHabit, on: boolean): Promise<void> {
  try {
    await itemsApi.action(section.file_id, "edit_habit", { habit: h.id, in_tasks: on });
    if (!on) sayIt(`${h.name} is only in Habits now`, () => void showHere(qc, section, h, true));
  } catch (e) {
    toast.error(apiErrorMessage(e, "That didn't work. Try again."));
  }
  await qc.invalidateQueries({ queryKey: ["today"] });
}

/** The same in the tile on the board: they use the room it has. On a phone it
 *  is the other way round, and the tile is as high as they need. */
export function HabitTile({ section, columns, phone }: { section: HabitsToday; columns: number; phone: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const look = () => setRoom((r) => (r?.w === el.clientWidth && r.h === el.clientHeight ? r : { w: el.clientWidth, h: el.clientHeight }));
    look();
    if (typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(look);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  const n = section.habits.filter((h) => h.in_tasks !== false).length;
  const w = room?.w || (phone ? 326 : columns * 293 - 48);
  const least = phone ? phoneHeight(n, w) : tileHeight(n, columns);
  // Their size comes from the tile's, never the other way: it would only ever grow.
  return (
    <div ref={box} className="hc-fit" style={phone ? { flex: "none", height: least } : undefined}>
      <HabitStrip section={section} fit={fitTile(n, w, phone ? least : room?.h || least)} />
    </div>
  );
}

/** How many of the ones that show still have to be today. */
export const toGo = (s: HabitsToday) => s.habits.filter((h) => h.in_tasks !== false && h.must !== false && !h.done).length;

/** The row in Tasks: today's circles, and which of them show. */
export function HabitsAboveTasks() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data } = useQuery({ queryKey: ["today", "habits-row"], queryFn: habitsApi.row, staleTime: 10_000, refetchInterval: 30_000 });
  const habits = data?.habits ?? [];
  if (!data || !habits.some((h) => h.in_tasks !== false)) return null;
  const items: MenuItem[] = [
    { type: "label", label: "Show here" },
    ...habits.map((h): MenuItem => ({ id: h.id, label: h.name, checked: h.in_tasks !== false, keepOpen: true, onSelect: () => void showHere(qc, data, h, h.in_tasks === false) })),
    { type: "divider" },
    { label: "Open Habits", icon: ArrowUpRight, onSelect: () => navigate(data.url) },
  ];
  return (
    <section className="ui-card px-4 pb-4 pt-2.5" aria-label="Habits">
      <div className="mb-1.5 flex min-h-9 items-center gap-2">
        <h2 className="min-w-0 flex-1 text-[15px] font-semibold text-[var(--text)]">Habits</h2>
        <span className="text-sm text-[var(--text-muted)]">{toGo(data) ? `${toGo(data)} to go` : "All done"}</span>
        <MenuButton label="Which habits show here" items={items} className="ui-ib ui-reach -mr-2" />
      </div>
      <HabitStrip section={data} />
    </section>
  );
}
