import { ArrowDown, ArrowUp, Bell, ChevronLeft, ChevronRight, Clock, Link2, ListTodo, Moon, MoreHorizontal, NotebookPen, Pencil, Repeat, Trash2, Users } from "lucide-react";
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import type { HabitCircleState, TodayHabit } from "@/api/today";
import { ActionCard } from "@/components/shared/ActionCard";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { IconButton } from "@/components/shared/IconButton";
import { MenuButton } from "@/components/shared/Menu";
import { People } from "@/components/shared/People";
import { promptText } from "@/components/shared/PromptDialog";
import { Toggle } from "@/components/shared/Toggle";
import { nowISO, parseDay } from "@/items/ui";
import type { ItemHandle } from "@/items/useItem";
import { cn } from "@/utils/cn";

import { habitsApi, type Idea } from "./api";
import { beads, dn, ds, hits, isDue, logMap, periodOf, periods, startOf, wd, type Bead } from "./engine";
import { HabitForm, Reminders } from "./HabitForm";
import { captionOf, FOLLOW, piecesOf, PressCircle, sayIt } from "./press";
import { understand } from "./say";
import { RestSheet } from "./Sheets";
import { Together } from "./Together";
import type { Habit, HabitsData, RuleName } from "./types";
import { AROUND, type HabitTools } from "./useHabits";
import { changedFields, clearDay, clock, describeHabit, fillDay, getLog, hasPast, putBack, rulesChanged, writeLog } from "./util";

const WORDS = ["", "", "Both", "All three", "All four", "All five", "All six"];

/** What there is to say about it, kindly: never a run, never a zero. */
function inWords(h: Habit, today: number, ws: number, circle: HabitCircleState | undefined): [string, string] {
  const logs = logMap(h);
  const { done, of } = hits(h, today, logs);
  const last = beads(h, today, 31, logs);
  const on = (from: number, to: number) => last.slice(last.length - to, last.length - from).filter((b) => b !== "off" && b !== "rest");
  const rate = (b: Bead[]) => (b.length ? b.filter((x) => x === "done").length / b.length : 0);
  let first = `${done} of the last ${of} days.`;
  if (of === null) first = done === 0 ? "Whenever it suits you." : `${done} time${done === 1 ? "" : "s"} in the last 30 days.`;
  else if (of === 0) first = "Day one.";
  else if (of < 5) first = `${done} of ${of} day${of === 1 ? "" : "s"} so far.`;

  if (circle && circle.people.filter((p) => p.joined).length > 1) {
    const n = circle.people.filter((p) => p.joined).length;
    if (circle.everyone_30) return [first, `${WORDS[n] ?? `All ${n}`} of you together on ${circle.everyone_30} day${circle.everyone_30 === 1 ? "" : "s"} of the last 30.`];
    return [first, "The first day you've all done it will show here."];
  }
  if (of === null) {
    const p = periods(h, today, ws, logs).find((x) => x.start === periodOf(today, h.schedule.kind, ws)[0]);
    const span = h.schedule.kind === "per_week" ? "week" : "month";
    return [first, p ? (p.done >= p.required ? `Done for this ${span}.` : `${p.done} of ${p.required} this ${span}. Any day will do.`) : ""];
  }
  if (of < 5) return [first, "Small and often is all it takes."];
  if (done === of) return [first, "Every single one."];
  const recent = on(0, 15);
  if (recent.length >= 7 && rate(recent) - rate(on(15, 31)) >= 0.2) return [first, `Getting steadier: ${recent.filter((b) => b === "done").length} of the last ${recent.length}.`];
  const days = last.map((b, i) => ({ b, weekend: wd(today - last.length + 1 + i) >= 5 })).filter((x) => x.b !== "off" && x.b !== "rest");
  const ends = rate(days.filter((x) => x.weekend).map((x) => x.b));
  if (days.some((x) => x.weekend) && rate(days.filter((x) => !x.weekend).map((x) => x.b)) - ends >= 0.3) return [first, "Weekends are where it slips."];
  return [first, done / of >= 0.6 ? "A missed day here and there. It's holding." : "Each one counts, and none of them goes away."];
}

function Setting({ icon: Icon, title, detail, end, onClick, children }: { icon: typeof Bell; title: ReactNode; detail?: ReactNode; end?: ReactNode; onClick?: () => void; children?: ReactNode }) {
  const inside = (
    <>
      <Icon className="h-[19px] w-[19px] shrink-0 text-[var(--text-muted)]" aria-hidden />
      <span className="min-w-0 flex-1 py-2 leading-snug">
        <span className="block text-[15px] text-[var(--text)]">{title}</span>
        {detail && <span className="ui-small block">{detail}</span>}
      </span>
      {end}
    </>
  );
  const own = "flex min-h-14 w-full items-center gap-3.5 text-left";
  return (
    <div className="hb-set">
      {onClick ? (
        <button type="button" onClick={onClick} className={cn(own, "-mx-2 !w-[calc(100%+16px)] rounded-[var(--r-row)] px-2 hover:bg-[var(--hover)]")}>
          {inside}
          <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden />
        </button>
      ) : (
        <div className={own}>{inside}</div>
      )}
      {children}
    </div>
  );
}

/** The month, a day to a tap: what was forgotten is put right here. */
function Month({ h, today, weekStart, canEdit, onDay }: { h: Habit; today: string; weekStart: number; canEdit: boolean; onDay: (day: string, b: Bead) => void }) {
  const [first, setFirst] = useState(() => `${today.slice(0, 7)}-01`);
  const [a, b] = periodOf(dn(first), "per_month", weekStart);
  const t = dn(today);
  const marks = useMemo(() => {
    const out = new Map<number, Bead>();
    const list = beads(h, t, Math.max(1, t - a + 1));
    list.forEach((x, i) => out.set(t - list.length + 1 + i, x));
    for (const l of h.logs) if (l.skipped && dn(l.day) > t) out.set(dn(l.day), "rest");
    return out;
  }, [h, t, a]);
  const start = startOf(h) ?? t;
  const move = (by: number) => setFirst(ds(by < 0 ? periodOf(a - 1, "per_month", 0)[0] : b + 1));
  return (
    <div className="hc-tint" style={{ "--hc-own": h.color } as CSSProperties}>
      <div className="mb-1 flex items-center">
        <span className="flex-1 text-[15px] font-medium text-[var(--text)]">{parseDay(first).toLocaleDateString([], { month: "long", ...(first.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }) })}</span>
        <IconButton label="Month before" icon={ChevronLeft} tooltip={false} disabled={a <= start} onClick={() => move(-1)} />
        <IconButton label="Month after" icon={ChevronRight} tooltip={false} disabled={b >= t} onClick={() => move(1)} />
      </div>
      <div className="hb-cal">
        {Array.from({ length: 7 }, (_, i) => (
          <small key={i} aria-hidden>
            {parseDay(ds(dn("2024-01-01") + ((weekStart + i) % 7))).toLocaleDateString([], { weekday: "narrow" })}
          </small>
        ))}
        {Array.from({ length: (wd(a) - weekStart + 7) % 7 }, (_, i) => (
          <span key={`x${i}`} />
        ))}
        {Array.from({ length: b - a + 1 }, (_, i) => {
          const n = a + i;
          const m = marks.get(n) ?? "off";
          const said = m === "done" ? "done" : m === "part" ? "partly done" : m === "rest" ? "rest day" : "not done";
          return (
            <button key={n} type="button" data-b={m} data-now={n === t || undefined} disabled={n > t || !canEdit} aria-pressed={m === "done"} aria-label={`${parseDay(ds(n)).toLocaleDateString([], { day: "numeric", month: "long" })}, ${said}`} onClick={() => onDay(ds(n), m)}>
              {i + 1}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** One habit: how it's going, its month, and the few things to set. */
export function HabitSheet({
  id,
  onClose,
  item,
  own,
  today,
  circleOf,
  circles,
  idea,
  tools,
  onMove,
}: {
  id: string | null;
  onClose: () => void;
  item: ItemHandle<HabitsData>;
  /** It's my own Habits, not a file someone shared with me. */
  own: boolean;
  today: string;
  circleOf: (h: Habit) => TodayHabit;
  circles: HabitCircleState[] | undefined;
  /** Today's offer, when it's about this one. */
  idea: Idea | null;
  tools: HabitTools;
  onMove: (id: string, by: number) => void;
}) {
  const h = item.data.habits.find((x) => x.id === id) ?? null;
  const [editing, setEditing] = useState<{ from: Habit; to: Habit; past: boolean } | null>(null);
  const [asking, setAsking] = useState(false);
  const [resting, setResting] = useState(false);
  const [notNow, setNotNow] = useState<string | null>(null);
  const can = useQuery({ queryKey: ["habits", "follow"], queryFn: habitsApi.follow, enabled: !!h && own, staleTime: 60_000 }).data;
  useEffect(() => {
    setEditing(null);
    setAsking(false);
  }, [id]);
  const s = item.data.settings;
  const t = dn(today);
  const circle = h?.circle_id ? circles?.find((c) => c.id === h.circle_id) : undefined;
  const [first, second] = useMemo(() => (h ? inWords(h, t, s.week_start, circle) : ["", ""]), [h, t, s.week_start, circle]);
  const offered = useOffer(item, h, today, idea);

  if (!h) return <Dialog open={false} onClose={onClose} />;
  const c = circleOf(h);
  const pieces = piecesOf(circles, c);
  const ro = !item.canEdit;
  const rule = (h.source?.rule ?? (h.type === "avoid" ? null : understand(h.name).follows)) as RuleName | null;
  const follows = rule ? FOLLOW[rule] : null;
  const canFollow = !!rule && !!follows && (!!h.source || !!can?.[rule]);

  const onDay = (day: string, b: Bead) => {
    const at = nowISO();
    const was = getLog(h, day);
    item.update((d) => (b === "done" || b === "rest" ? clearDay(d, h.id, day, at) : fillDay(d, h.id, day, at)));
    const said = parseDay(day).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
    sayIt(`${said}: ${b === "done" ? "not done" : b === "rest" ? "no longer a rest day" : "done"}`, () => {
      const at2 = nowISO();
      item.update((d) => putBack(d, h.id, day, was ? { ...was } : undefined, at2));
    });
  };

  const takeIdea = async (x: Idea) => {
    const { habit, ...change } = x.change as { habit: string } & Record<string, unknown>;
    if (await tools.act("edit_habit", { habit, ...change }, `${h.name}: ${x.button.charAt(0).toLowerCase()}${x.button.slice(1)}`)) if (idea) item.update((d) => void (d.settings.idea_week = (idea as Idea & { week?: string }).week ?? ""));
  };

  const setSource = (on: boolean) => {
    tools.change(h.id, { source: on && rule ? { rule } : null });
    if (!on || !follows) return;
    sayIt(`Ticks itself from ${follows.app} now`, undefined);
    void tools.away(() => habitsApi.fill(item.fileId, h.id)).then((r) => {
      if (r?.days) sayIt(`Ticks itself from ${follows.app} now, and ${r.days} earlier day${r.days === 1 ? " is" : "s are"} filled in`);
    });
  };

  const stop = () => {
    const copy = structuredClone(h);
    item.update((d) => {
      const x = d.habits.find((y) => y.id === h.id);
      if (x) x.archived = true;
    });
    onClose();
    sayIt(`${h.name} stopped. Its days are kept.`, () =>
      item.update((d) => {
        const x = d.habits.find((y) => y.id === copy.id);
        if (x) {
          x.archived = false;
          x.circle_id = copy.circle_id;
        }
      }),
    );
  };

  const remove = () => {
    const at = item.data.habits.findIndex((x) => x.id === h.id);
    const copy = structuredClone(h);
    item.update((d) => {
      d.habits = d.habits.filter((x) => x.id !== copy.id);
    });
    onClose();
    sayIt(`${copy.name} is in the Trash`, () =>
      item.update((d) => {
        if (!d.habits.some((x) => x.id === copy.id)) d.habits.splice(Math.min(at, d.habits.length), 0, copy);
      }),
    );
  };

  const toTask = async () => {
    const r = await tools.away(() => habitsApi.toTask(item.fileId, h.id));
    if (!r) return;
    onClose();
    sayIt(`${r.title} is a task now. If you miss it, it waits.`);
  };

  const note = async () => {
    const log = getLog(h, today);
    const text = await promptText({ title: `A note for today`, label: h.name, initialValue: log?.note ?? "", multiline: true, allowEmpty: true, maxLength: 1000 });
    if (text === null) return;
    const at = nowISO();
    item.update((d) => writeLog(d, h.id, today, { note: text, ...(log ? {} : { value: 0 }) }, at));
  };
  const notes = h.logs.filter((l) => l.note).slice(-6).reverse();

  const every = isDue(h, t, startOf(h));
  if (editing) {
    const re = rulesChanged(editing.from, editing.to) && hasPast(editing.from, today);
    const save = () => {
      const patch = changedFields(editing.from, { ...editing.to, name: editing.to.name.trim() || editing.from.name });
      if (Object.keys(patch).length) tools.change(h.id, patch, editing.past);
      setEditing(null);
    };
    return (
      <Dialog
        open
        onClose={() => setEditing(null)}
        title={h.name}
        widthClass="max-w-[480px]"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={save}>
              Save
            </Button>
          </>
        }
      >
        <HabitForm h={editing.to} areas={s.areas} set={(patch) => setEditing((e) => e && { ...e, to: { ...e.to, ...patch } })} />
        {re && (
          <label className="mt-4 flex items-center justify-between gap-3 rounded-[var(--r-btn)] bg-[var(--well)] px-3 py-2.5 text-sm text-[var(--text)]">
            <span>
              For the days so far too
              <span className="ui-small block">Off: the days you've had stay as they were</span>
            </span>
            <Toggle label="For the days so far too" checked={editing.past} onChange={(past) => setEditing((e) => e && { ...e, past })} />
          </label>
        )}
      </Dialog>
    );
  }

  const head = (
    <span className="hb-head">
      <PressCircle c={c} pieces={pieces} hands={tools.handsOf(c, today)} disabled={ro} />
      <span className="min-w-0 flex-1">
        <span className="block text-[19px] font-semibold leading-tight tracking-[-0.01em]">{h.name}</span>
        <span className="block text-[15px] font-normal text-[var(--text-muted)]">{captionOf(c, pieces, { when: every ? "Not yet" : "Not on today" })}</span>
      </span>
      {!ro && (
        <MenuButton
          label={`More for ${h.name}`}
          className="ui-ib ui-reach -mt-1 self-start"
          items={[
            { label: "Change it", icon: Pencil, onSelect: () => setEditing({ from: h, to: structuredClone(h), past: false }) },
            { label: "A note for today", icon: NotebookPen, onSelect: () => void note() },
            { label: "Rest until…", icon: Moon, onSelect: () => setResting(true) },
            { type: "divider" },
            { label: "Move it earlier", icon: ArrowUp, onSelect: () => onMove(h.id, -1) },
            { label: "Move it later", icon: ArrowDown, onSelect: () => onMove(h.id, 1) },
            own && !h.circle_id && h.type !== "avoid" && h.schedule.kind !== "per_week" && h.schedule.kind !== "per_month" && { label: "Make it a repeating task", icon: Repeat, onSelect: () => void toTask() },
            { type: "divider" },
            { label: "Delete it", icon: Trash2, danger: true, onSelect: remove },
          ]}
        >
          <MoreHorizontal className="h-5 w-5" aria-hidden />
        </MenuButton>
      )}
    </span>
  );

  return (
    <Dialog open={!!id} onClose={onClose} title={head} label={h.name} widthClass="max-w-[460px]">
      <div className="flex flex-col gap-4 pb-1">
        <div>
          <p className="hb-big">{first}</p>
          {second && !(offered && !ro && notNow !== h.id) && <p className="mt-1 text-[15px] text-[var(--text-muted)]">{second}</p>}
        </div>

        {offered && !ro && notNow !== h.id && (
          <ActionCard
            title={offered.say}
            actions={[
              { label: offered.button, main: true, onClick: () => void takeIdea(offered) },
              {
                label: "Not now",
                onClick: () => {
                  setNotNow(h.id);
                  if (idea) item.update((d) => void (d.settings.idea_week = (idea as Idea & { week?: string }).week ?? ""));
                },
              },
            ]}
          />
        )}

        <Month key={h.id} h={h} today={today} weekStart={s.week_start} canEdit={!ro} onDay={onDay} />

        <div>
          <Setting icon={Clock} title={describeHabit(h)} detail={h.intention || undefined} onClick={ro ? undefined : () => setEditing({ from: h, to: structuredClone(h), past: false })} />
          <Setting
            icon={Bell}
            title={h.reminders.length ? `Remind me at ${h.reminders.map(clock).join(" and ")}` : "Remind me"}
            detail="With Done and Later on the notification"
            end={<Toggle label="Remind me" checked={h.reminders.length > 0} disabled={ro} onChange={(on) => tools.change(h.id, { reminders: on ? [{ morning: "08:00", afternoon: "13:00", evening: "20:00", anytime: "09:00" }[h.time_of_day]] : [] })} />}
          >
            {h.reminders.length > 0 && !ro && (
              <div className="pb-3 pl-[33px]">
                <Reminders times={h.reminders} onChange={(reminders) => tools.change(h.id, { reminders })} />
              </div>
            )}
          </Setting>
          {canFollow && follows && (
            <Setting icon={Link2} title={`${h.source ? "Ticks" : "Tick"} itself from ${follows.app}`} detail={`${follows.how.charAt(0).toUpperCase()}${follows.how.slice(1)}. You can still tick it yourself`} end={<Toggle label={`Tick itself from ${follows.app}`} checked={!!h.source} disabled={ro} onChange={setSource} />} />
          )}
          <Setting icon={ListTodo} title="Show in Today and Tasks" end={<Toggle label="Show in Today and Tasks" checked={h.in_tasks !== false} disabled={ro} onChange={(in_tasks) => tools.change(h.id, { in_tasks })} />} />
          {own &&
            (circle ? (
              <Setting
                icon={Users}
                title={circle.people.length > 1 ? list(circle.people.map((p) => (p.you ? "You" : p.name))) : "Only you so far"}
                detail="They see this habit only, never your others"
                end={<People size={26} people={circle.people.filter((p) => !p.you).map((p) => ({ id: p.id, name: p.joined ? p.name : `${p.name}, asked`, avatarUrl: p.avatar_url, color: p.color }))} />}
                onClick={() => setAsking(true)}
              />
            ) : (
              <Setting icon={Users} title="Do it together" detail="With the people you live with" onClick={() => setAsking(true)} />
            ))}
        </div>

        {notes.length > 0 && (
          <div className="flex flex-col gap-1.5">
            {notes.map((l) => (
              <p key={l.day} className="text-sm text-[var(--text)]">
                <span className="text-[var(--text-muted)]">{parseDay(l.day).toLocaleDateString([], { day: "numeric", month: "short" })} </span>
                {l.note}
              </p>
            ))}
          </div>
        )}

        {!ro && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                if (c.rest) void tools.act("end_rest", { habits: [h.id] }, `${h.name} is back on`);
                else void tools.act("skip_habit", { habits: [h.id] }, `${h.name} is resting today`);
              }}
              disabled={!c.rest && c.done}
            >
              {c.rest ? "Back on today" : "Rest today"}
            </Button>
            <Button variant="ghost" onClick={stop}>
              Stop this habit
            </Button>
          </div>
        )}
      </div>
      <RestSheet open={resting} onClose={() => setResting(false)} habit={h} today={today} tools={tools} />
      <Together open={asking} onClose={() => setAsking(false)} habit={h} circle={circle} fileId={item.fileId} tools={tools} />
    </Dialog>
  );
}

const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** The one small change for this habit: today's offer, or what the server says when it's asked. */
function useOffer(item: ItemHandle<HabitsData>, h: Habit | null, today: string, idea: Idea | null): Idea | null {
  const enabled = !!h && !idea && !h.archived && (startOf(h) ?? dn(today)) <= dn(today) - 14;
  const { data } = useQuery({
    queryKey: [...AROUND, "idea", h?.id, item.revision],
    enabled,
    queryFn: async () => (await item.runAction<Idea | { say: string }>("small_change", { habit: h?.id })).result,
  });
  if (idea) return idea;
  return enabled && data && "button" in data ? data : null;
}

