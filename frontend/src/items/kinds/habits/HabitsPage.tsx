import { closestCenter, DndContext, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, rectSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Archive, CircleCheckBig, FileDown, Moon, NotebookPen, Settings2, Sparkles } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useSearchParams } from "react-router-dom";

import type { TodayHabit } from "@/api/today";
import { useAskPage } from "@/components/ask/context";
import { ActionCard } from "@/components/shared/ActionCard";
import { Button } from "@/components/shared/Button";
import { EmptyState } from "@/components/shared/EmptyState";
import { IconButton } from "@/components/shared/IconButton";
import type { MenuItem } from "@/components/shared/Menu";
import { PageHeader } from "@/components/shared/PageHeader";
import { UserAvatar } from "@/components/shared/UserAvatar";
import type { ItemViewProps } from "@/items/types";
import { parseDay, useWidth } from "@/items/ui";

import { askHabits } from "./ask";
import { habitsApi, type Invite } from "./api";
import { DataSheet } from "./DataSheet";
import { beads, configOn, dn, isFlexible, logMap, sayHits, targetOn, type Bead } from "./engine";
import { fitPage } from "./fit";
import { HabitSheet } from "./HabitSheet";
import { NewHabit } from "./NewHabit";
import "./page.css";
import { buzzFull, captionOf, closingWords, piecesOf, PressCircle, sayIt, type Hands } from "./press";
import { RestSheet, ReviewsSheet, SettingsSheet, StoppedSheet } from "./Sheets";
import type { Habit, HabitsData } from "./types";
import { back, circlesOf, counted, useAround, useHabits, useToday } from "./useHabits";
import { clock, describeWhen } from "./util";
import { useAskedSettings } from "@/settings/asked";

const WORDS = ["None", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];
const word = (n: number) => WORDS[n] ?? String(n);

const short = (said: string) => (said === "new" ? "New" : said.replace("of the last 30 days", "of 30 days"));

/** What's under a circle that isn't done yet: when it's for. */
function whenOf(h: Habit): string {
  if (h.reminders.length === 1) return `At ${clock(h.reminders[0])}`;
  return { morning: "This morning", afternoon: "This afternoon", evening: "This evening", anytime: "" }[h.time_of_day] || (h.schedule.kind === "daily" ? "Any time today" : describeWhen(h));
}

function lineOf(circles: TodayHabit[], isToday: boolean): string {
  const all = counted(circles);
  const done = all.filter((c) => c.done).length;
  if (!all.length) return isToday ? "Nothing has to be today." : "Nothing had to be done.";
  if (isToday) return done === all.length ? "That's the day. Lovely." : done ? `${word(done)} done, ${word(all.length - done).toLowerCase()} to go` : `${word(all.length)} to go`;
  return done === all.length ? (done === 1 ? "Done" : `All ${word(done).toLowerCase()} done`) : `${word(done)} of ${word(all.length).toLowerCase()} done. Anything you forgot to tick?`;
}

function Cell({ c, caption, pieces, hands, past, wave, born, disabled, menu, onOpen }: { c: TodayHabit; caption: string; pieces: ReturnType<typeof piecesOf>; hands: Hands; past: boolean; wave: number | null; born: boolean; disabled: boolean; menu: boolean; onOpen: () => void }) {
  const s = useSortable({ id: c.id, disabled });
  // Only the pointer drags here; moving one from the keyboard is in its menu.
  const { onPointerDown: _p, onKeyDown: _k, ...listeners } = s.listeners ?? {};
  return (
    <div ref={s.setNodeRef} className="hb-cell" data-born={born || undefined} data-held={s.isDragging || undefined} style={{ transform: CSS.Translate.toString(s.transform), transition: s.transition }} {...listeners}>
      <PressCircle c={c} pieces={pieces} hands={hands} past={past} disabled={disabled} wave={wave} onMenu={menu ? onOpen : undefined} />
      <button type="button" className="hb-lab" onClick={onOpen} aria-label={`${c.name}: its month and settings`}>
        <b>{c.name}</b>
        <span>{caption}</span>
      </button>
    </div>
  );
}

function Beads({ list }: { list: Bead[] }) {
  return (
    <span className="hb-beads" aria-hidden>
      {list.map((b, i) => (
        <i key={i} data-b={b} />
      ))}
    </span>
  );
}

/** Where it is in the window before it scrolls, whatever is still moving in. */
function topOf(el: HTMLElement): number {
  let y = 0;
  for (let e: HTMLElement | null = el; e; e = e.offsetParent as HTMLElement | null) y += e.offsetTop;
  return y;
}

/** On a phone: the circles lie so that the first view cuts no words, not by the
 *  round + and not by its end. */
function useClearWords(on: boolean, changed: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [lie, setLie] = useState<{ size: number; gap: number } | null>(null);
  useLayoutEffect(() => {
    const look = () => {
      const el = ref.current;
      const pane = el?.closest(".hb")?.parentElement;
      if (!on || !el || !pane) return setLie(null);
      const names: number[] = [];
      Array.from(el.children).forEach((cell, i) => {
        const line = Math.floor(i / 3);
        names[line] = Math.max(names[line] ?? 0, cell.querySelector<HTMLElement>(".hb-lab")?.offsetHeight ?? 48);
      });
      const top = topOf(el);
      const plus = document.querySelector(".ui-float") as HTMLElement | null;
      const low = parseFloat(plus ? getComputedStyle(plus).bottom : "") || 0;
      const at = plus && { top: window.innerHeight - low - plus.offsetHeight, bottom: window.innerHeight - low };
      const ends = top + el.offsetHeight;
      const below = Array.from(pane.querySelectorAll<HTMLElement>(".hb-row > span:first-child"), (line) => {
        const at = topOf(line) - ends;
        return { top: at, bottom: at + line.offsetHeight };
      });
      const next = fitPage(top, names, Math.floor(el.children.length / 3), at, topOf(pane) + pane.offsetHeight, below);
      setLie((was) => (was?.size === next.size && was.gap === next.gap ? was : next));
    };
    look();
    window.addEventListener("resize", look);
    return () => window.removeEventListener("resize", look);
  }, [on, changed]);
  return [ref, lie ? ({ "--hc": `${lie.size}px`, rowGap: lie.gap } as CSSProperties) : undefined] as const;
}

/**
 * Habits: today's circles, and the last five weeks underneath. One page; a
 * tap on a name opens that habit.
 */
export function HabitsPage({ item, isPhone, doc, shell }: ItemViewProps<HabitsData>) {
  const { data } = item;
  const s = data.settings;
  const own = doc.is_owner;
  const [params, setParams] = useSearchParams();
  const [ref, width] = useWidth();
  const today = useToday(s.day_ends_at);
  const [picked, setDay] = useState<string | null>(null);
  const day = picked && picked <= today && picked >= back(today, 6) ? picked : today;
  const around = useAround(own);
  const tools = useHabits(item, today, around?.circles);
  const [adding, setAdding] = useState(false);
  const [born, setBorn] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"settings" | "stopped" | "reviews" | "data" | "rest" | null>(null);
  useAskedSettings(() => setSheet("settings"));

  const id = params.get("habit");
  const open = (to: string | null) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (to) next.set("habit", to);
        else next.delete("habit");
        return next;
      },
      { replace: true },
    );

  const active = useMemo(() => data.habits.filter((h) => !h.archived), [data.habits]);
  const byId = useMemo(() => new Map(active.map((h) => [h.id, h])), [active]);
  const week = useMemo(() => Array.from({ length: 7 }, (_, i) => back(today, 6 - i)), [today]);
  const days = useMemo(() => new Map(week.map((d) => [d, circlesOf(data, d, today)])), [data, today, week]);
  const circles = useMemo(() => days.get(day) ?? [], [days, day]);
  const rows = useMemo(() => active.map((h) => ({ h, list: beads(h, dn(today), 35), said: short(sayHits(h, dn(today))) })), [active, today]);
  const idea = around?.idea && byId.has(around.idea.habit) ? around.idea : null;
  const ask = useMemo(() => askHabits(item.fileId, idea?.name.toLowerCase()), [item.fileId, idea?.name]);
  useAskPage(ask);

  // All of them done while you look: the pictures nod, one after the other.
  const all = counted(circles);
  const complete = all.length > 0 && all.every((c) => c.done);
  const was = useRef({ day, complete });
  const [waving, setWaving] = useState(false);
  useEffect(() => {
    const before = was.current;
    was.current = { day, complete };
    if (!complete || before.complete || before.day !== day || day !== today || !s.celebrate) return;
    setWaving(true);
    const t = window.setTimeout(() => setWaving(false), 1200 + circles.length * 55);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [complete, day]);

  // The last of the others did theirs: the circle fills, and this says who.
  const seen = useRef<Map<string, string[]>>(new Map());
  useEffect(() => {
    for (const circle of around?.circles ?? []) {
      const us = circle.people.filter((p) => p.joined);
      const did = us.filter((p) => p.today).map((p) => p.id);
      const old = seen.current.get(circle.id);
      seen.current.set(circle.id, did);
      const fresh = old ? us.filter((p) => !p.you && p.today && !old.includes(p.id)) : [];
      if (us.length < 2 || did.length < us.length || !fresh.length) continue;
      buzzFull();
      sayIt(closingWords(us, fresh[fresh.length - 1].name));
    }
  }, [around]);

  const mouse = useSensor(MouseSensor, { activationConstraint: { distance: 8 } });
  const touch = useSensor(TouchSensor, { activationConstraint: { delay: 350, tolerance: 8 } });
  const keys = useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates });
  const sensors = useSensors(mouse, touch, keys);
  const reorder = (from: string, to: string) =>
    item.update((d) => {
      const a = d.habits.findIndex((h) => h.id === from);
      const b = d.habits.findIndex((h) => h.id === to);
      if (a >= 0 && b >= 0) d.habits = arrayMove(d.habits, a, b);
    });
  const onDragEnd = ({ active: a, over }: DragEndEvent) => {
    if (over && a.id !== over.id) reorder(String(a.id), String(over.id));
  };
  const move = (hid: string, by: number) => {
    const at = active.findIndex((h) => h.id === hid);
    const to = active[at + by];
    if (to) reorder(hid, to.id);
  };

  const join = async (x: Invite) => {
    // One of the same name is the same habit: its days come along.
    const mine = active.find((h) => !h.circle_id && h.name.trim().toLowerCase() === x.name.trim().toLowerCase());
    const r = await tools.away(() => habitsApi.join(x.id, mine?.id));
    if (!r) return;
    setBorn(r.habit);
    sayIt(`You're in. ${x.name} is with your habits now.`);
  };
  const takeIdea = async () => {
    if (!idea) return;
    if (await tools.act("edit_habit", idea.change, `${idea.name}: changed`)) item.update((d) => void (d.settings.idea_week = idea.week));
  };

  const circleOf = (h: Habit): TodayHabit => {
    const has = days.get(today)?.find((c) => c.id === h.id);
    if (has) return has;
    const rules = configOn(h, dn(today));
    return { id: h.id, name: h.name, emoji: h.emoji, icon: h.icon, color: h.color, type: rules.type, target: targetOn(rules, dn(today)), unit: h.unit, done: false, value: logMap(h).get(dn(today))?.value ?? 0, must: false, source: h.source, circle_id: h.circle_id };
  };

  const menu: MenuItem[] = [
    item.canEdit && active.length > 0 && { label: "Rest everything until…", icon: Moon, onSelect: () => setSheet("rest") },
    item.canEdit && { label: "Settings", icon: Settings2, onSelect: () => setSheet("settings") },
    data.habits.some((h) => h.archived) && { label: "Stopped habits", icon: Archive, onSelect: () => setSheet("stopped") },
    data.reviews.length > 0 && { label: "Weekly reviews", icon: NotebookPen, onSelect: () => setSheet("reviews") },
    { label: "Import and export", icon: FileDown, onSelect: () => setSheet("data") },
    ...(shell?.menu.length ? [{ type: "divider" } as MenuItem, ...shell.menu] : []),
  ];
  const wide = !isPhone && width >= 700;
  const [board, lie] = useClearWords(isPhone, `${width} ${circles.map((c) => c.name).join()}`);
  const isToday = day === today;
  const name = isToday || day !== back(today, 1) ? parseDay(day).toLocaleDateString([], { weekday: "long" }) : "Yesterday";
  const invites = around?.invites ?? [];

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title={doc.is_owner ? "Habits" : doc.title}
        end={shell && <IconButton label="Ask about your habits" icon={Sparkles} active={shell.asking} onClick={shell.toggleAsk} />}
        more={menu}
        action={item.canEdit ? { label: "New habit", onClick: () => setAdding(true) } : undefined}
      />
      <div className="min-h-0 flex-1 overflow-y-auto" ref={ref}>
        {!active.length && !invites.length ? (
          <EmptyState
            icon={<CircleCheckBig />}
            title="Start with one"
            description="Something small enough to do on a bad day. Tap its circle when it's done."
            action={
              item.canEdit && (
                <Button variant="primary" onClick={() => setAdding(true)}>
                  New habit
                </Button>
              )
            }
          />
        ) : (
          <div className="hb" data-wide={wide ? (width < 900 ? "s" : "") : undefined}>
            <div className="hb-day">
              <div>
                <h1>{name}</h1>
                <p aria-live="polite">{active.length ? lineOf(circles, isToday) : ""}</p>
              </div>
              {active.length > 0 && (
                <div className="hb-week" role="group" aria-label="Day">
                  {week.map((d) => {
                    const of = counted(days.get(d) ?? []);
                    const share = of.length ? of.filter((c) => c.done).length / of.length : 0;
                    return (
                      <button key={d} type="button" className="hb-wd" aria-pressed={d === day} aria-label={`${parseDay(d).toLocaleDateString([], { weekday: "long" })}, ${of.filter((c) => c.done).length} of ${of.length} done`} onClick={() => setDay(d)}>
                        {parseDay(d).toLocaleDateString([], { weekday: "narrow" })}
                        <svg className="hb-pie" viewBox="0 0 22 22" aria-hidden>
                          <circle cx="11" cy="11" r="9" />
                          <circle cx="11" cy="11" r="9" strokeDasharray={56.5} strokeDashoffset={56.5 * (1 - share)} style={{ opacity: share ? 1 : 0 }} />
                        </svg>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {(invites.length > 0 || (idea && isToday)) && (
              <div className="hb-cards">
                {invites.map((x) => (
                  <ActionCard
                    key={x.id}
                    icon={<UserAvatar name={x.from?.name ?? "?"} userId={x.from?.id} avatarUrl={x.from?.avatar_url} color={x.from?.color} size={32} />}
                    title={`${x.from?.name ?? "Someone"} would like to do "${x.name}" with you`}
                    detail="They'd see when you've done this one, and nothing else of yours."
                    actions={[
                      { label: "Join in", main: true, onClick: () => void join(x) },
                      { label: "Not for me", onClick: () => void tools.away(() => habitsApi.sayNo(x.id)) },
                    ]}
                  />
                ))}
                {idea && isToday && (
                  <ActionCard
                    title={`${idea.name}: ${idea.say.charAt(0).toLowerCase()}${idea.say.slice(1)}`}
                    actions={[
                      { label: idea.button, main: true, onClick: () => void takeIdea() },
                      { label: "Not now", onClick: () => item.update((d) => void (d.settings.idea_week = idea.week)) },
                    ]}
                  />
                )}
              </div>
            )}

            {active.length > 0 && (
              <div className="hb-two">
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
                  <SortableContext items={circles.map((c) => c.id)} strategy={rectSortingStrategy}>
                    <div ref={board} style={lie} className="hb-board" role="group" aria-label={`Habits, ${name}`}>
                      {circles.map((c, i) => {
                        const pieces = piecesOf(around?.circles, c);
                        const h = byId.get(c.id);
                        if (!h) return null;
                        return (
                          <Cell
                            key={c.id}
                            c={c}
                            pieces={pieces}
                            caption={captionOf(c, pieces, { past: !isToday, when: isFlexible(configOn(h, dn(day))) && !c.must ? "Any day" : whenOf(h) })}
                            hands={tools.handsOf(c, day)}
                            past={!isToday}
                            wave={waving ? i : null}
                            born={born === c.id}
                            disabled={!item.canEdit}
                            // On a phone a long press picks it up to move it.
                            menu={!isPhone}
                            onOpen={() => open(c.id)}
                          />
                        );
                      })}
                    </div>
                  </SortableContext>
                </DndContext>
                <section className="hb-back" aria-label="The last five weeks">
                  <h2>The last five weeks</h2>
                  <div className="mt-2">
                    {rows.map(({ h, list, said }) => (
                      <button key={h.id} type="button" className="hb-row hc-tint" style={{ "--hc-own": h.color } as CSSProperties} onClick={() => open(h.id)}>
                        <span>
                          <b>{h.name}</b>
                          <span>{said}</span>
                        </span>
                        <Beads list={list} />
                      </button>
                    ))}
                  </div>
                </section>
              </div>
            )}
          </div>
        )}
      </div>

      <HabitSheet id={id && data.habits.some((h) => h.id === id) ? id : null} onClose={() => open(null)} item={item} own={own} today={today} circleOf={circleOf} circles={around?.circles} idea={idea && idea.habit === id ? idea : null} tools={tools} onMove={move} />
      <NewHabit open={adding} onClose={() => setAdding(false)} onAdded={setBorn} item={item} own={own} tools={tools} />
      <SettingsSheet open={sheet === "settings"} onClose={() => setSheet(null)} item={item} />
      <StoppedSheet open={sheet === "stopped"} onClose={() => setSheet(null)} item={item} today={today} />
      <RestSheet open={sheet === "rest"} onClose={() => setSheet(null)} today={today} tools={tools} />
      <ReviewsSheet open={sheet === "reviews"} onClose={() => setSheet(null)} item={item} />
      <DataSheet open={sheet === "data"} onClose={() => setSheet(null)} item={item} onDone={(t: string) => sayIt(t)} />
    </div>
  );
}
