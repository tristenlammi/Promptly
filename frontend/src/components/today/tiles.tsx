import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Cake, CalendarClock, CalendarDays, Check, ClipboardList, Clock, Cloud, CloudFog, CloudLightning, CloudRain, CloudSun, Droplets, LayoutGrid, Link2, ListChecks, ListTodo, Loader2, Mail, MessageCircle, Moon, Navigation, Phone, Pill, Plane, Plus, Receipt, Snowflake, StickyNote, Stethoscope, Sun, Users, Wallet, Workflow, X, type LucideIcon } from "lucide-react";

import type { TodayBooking, TodayComing, TodayData, TodayDose, TodayScheduleItem, TodayTask, TodayWeather } from "@/api/today";
import type { BellLine } from "@/api/bell";
import { workspacesApi } from "@/api/workspaces";
import { timeLabel } from "@/calendar/dates";
import { useFrame, useInFrame } from "@/components/frame/dockState";
import { BellFace } from "@/components/frame/News";
import { Button } from "@/components/shared/Button";
import { CheckCircle } from "@/components/shared/CheckRow";
import { IconButton } from "@/components/shared/IconButton";
import { Mark } from "@/components/shared/Mark";
import { ProgressBar, ProgressRing } from "@/components/shared/Progress";
import { Tile } from "@/components/shared/Tile";
import { useBellActions } from "@/hooks/useBell";
import { itemsApi } from "@/items/api";
import { APP_COLOURS } from "@/items/appColours";
import { tileHeight } from "@/items/kinds/habits/fit";
import { Face } from "@/items/kinds/health/Face";
import { HabitTile, toGo } from "@/items/kinds/habits/Strip";
import { Plate } from "@/items/kinds/meals/plate/Plate";
import { onDay } from "@/items/kinds/meals/rows";
import { mailApi } from "@/mail/api";
import { calls } from "@/rtc/call/actions";
import { namesList } from "@/rtc/ui/words";
import { toast } from "@/store/toastStore";
import { useUIStore } from "@/store/uiStore";
import { apiErrorMessage } from "@/utils/apiError";

import type { BoardTile, Room } from "@/components/board/Board";
import { fits, listRows, rows } from "@/components/board/layout";
import { AppMark, appAt, dayName, DayBars, hhmm, Line, Lines, plural, Sparkline, useRun } from "./parts";

/**
 * The tiles of the board: what each app has to say today, and the one or two
 * things people do from here. Each writes through its app's own actions, so
 * the board and the app can't disagree. Everything comes from ``/api/today``
 * (``backend/app/today``). A tile shows what fits; its app has the rest.
 */

type Sections = TodayData["sections"];
type Has<K extends keyof Sections> = NonNullable<Sections[K]>;
type Def = Omit<BoardTile, "key" | "label">;

/** How many lines go in, with room for "and 3 more" when they don't all. */
function cut<T>(all: T[], room: Room, px = 42, foot = 0): { shown: T[]; more: number } {
  const lines = room.phone ? (room.full ? 5 : 2) : room.set ? holds(room, px, foot) : fits(room.h, px);
  const most = lines * (room.w > 1 ? 2 : 1);
  if (all.length <= most) return { shown: all, more: 0 };
  const shown = all.slice(0, Math.max(1, most - (room.w > 1 ? 2 : 1)));
  return { shown, more: all.length - shown.length };
}

const More = ({ n, to }: { n: number; to: string }) =>
  n > 0 ? (
    <Link to={to} className="tl-more hover:text-[var(--text)]">
      and {n} more
    </Link>
  ) : null;

/** How much goes under the name of a tile the person made this high. */
const inside = (room: Room, but = 0) => 84 * room.h - 84 - but;
/** How many lines of ``px`` that is, with ``but`` pixels for something else. */
const holds = (room: Room, px: number, but = 0) => Math.max(1, Math.floor((inside(room, but) + 6) / px));

// ---------------------------------------------------------------- weather

const SKY: Record<string, LucideIcon> = { Sunny: Sun, "Mostly sunny": CloudSun, Cloudy: Cloud, Foggy: CloudFog, Drizzly: CloudRain, Rainy: CloudRain, Snowy: Snowflake, Stormy: CloudLightning, Clear: Moon };

function WeatherTile({ w, room }: { w: TodayWeather; room: Room }) {
  const Icon = SKY[w.words] ?? Cloud;
  const later = w.later ? `${w.later.kind === "storm" ? "A storm" : "Rain"} likely from ${hhmm(`${w.later.hour}:00`)}.` : w.high !== null && w.low !== null ? `${w.high}° at most, ${w.low}° tonight.` : "";
  return (
    <Tile title={w.words} label="Weather" aside={<Icon className="h-[18px] w-[18px]" aria-hidden />} foot={
        <span className="flex flex-wrap items-end justify-between gap-x-2">
          <span>{later}</span>
          {/* Its licence asks to be named. */}
          <a href="https://open-meteo.com/" target="_blank" rel="noreferrer" title="Weather data by Open-Meteo.com" className="shrink-0 hover:underline">
            Open-Meteo
          </a>
        </span>
      }>
      <span className={room.cells < 3 ? "tl-big !leading-none" : "tl-big"}>{w.temp}°</span>
    </Tile>
  );
}

// --------------------------------------------------------------- calendar

const KIND_COLOUR: Record<string, string> = {
  med: APP_COLOURS.health, appointment: APP_COLOURS.health, task: APP_COLOURS.tasks, workout: APP_COLOURS.workout, shift: APP_COLOURS.workspaces, person: APP_COLOURS.contacts, meal: APP_COLOURS.meals, bill: APP_COLOURS.budget, trip: APP_COLOURS.trip, event: APP_COLOURS.calendar,
};
const colourOf = (i: { kind: string; color?: string | null }) => i.color ?? KIND_COLOUR[i.kind] ?? KIND_COLOUR.event;

/** Doses at the same time and in the same state read as one line. */
function mergeDoses(items: TodayScheduleItem[]): TodayScheduleItem[] {
  const out: TodayScheduleItem[] = [];
  for (const i of items) {
    const last = out[out.length - 1];
    if (i.kind === "med" && last?.kind === "med" && last.time === i.time && last.done === i.done && !!last.due === !!i.due) out[out.length - 1] = { ...last, title: `${last.title}, ${i.title}`, detail: "" };
    else out.push(i);
  }
  return out;
}

const NEXT_ON_CALENDAR = 3;

/** What the calendar tile says: what is still to come today, then the next
 *  days in the room that is left. The rest of the week is "Coming up". */
export function agendaOf(data: TodayData, withNext: boolean) {
  const now = data.now.slice(11, 16);
  const day = mergeDoses(data.schedule.items);
  const left = day.filter((i) => i.due || (!i.done && (i.end ?? i.time) >= now));
  const earlier = day.length - left.length;
  const room = Math.max(0, 5 - Math.min(5, left.length) - (data.schedule.all_day.length ? 1 : 0));
  const next = withNext ? data.coming.slice(0, Math.min(room, NEXT_ON_CALENDAR)) : [];
  return { left, earlier, next, rest: data.coming.slice(next.length) };
}

function CalendarTile({ data, withNext, room }: { data: TodayData; withNext: boolean; room: Room }) {
  const { left, earlier, next: soon } = agendaOf(data, withNext);
  // In a low tile the next thing goes before what is on all day.
  const allDay = room.set && room.h < 3 && left.length ? [] : data.schedule.all_day;
  const url = data.sections.events?.url ?? "/calendar";
  const top = allDay.length ? 34 : 0;
  const lines = holds(room, 46, top);
  const shown = left.slice(0, room.set ? (left.length > lines ? Math.max(1, lines - 1) : lines) : allDay.length || soon.length ? 4 : 5);
  // A tile that was made high tells of more days.
  const next = !room.set ? soon : withNext ? data.coming.slice(0, Math.max(0, Math.floor((inside(room, top + (shown.length * 46 || 34) + 30) + 6) / 46))) : [];
  return (
    <Tile mark={<AppMark app="calendar" />} title="Calendar" aside={new Date(`${data.date}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: room.w > 1 || room.full ? "long" : "short" })} to={url}>
      {allDay.length > 0 && (
        <div className="mb-1 flex flex-wrap gap-1.5">
          {allDay.slice(0, 3).map((a, i) => (
            <Link key={`${a.kind}-${i}`} to={a.url} className="flex min-h-7 max-w-full items-center gap-2 rounded-lg bg-[var(--well)] px-2.5 text-[13px] hover:bg-[var(--active)]" data-done={a.done || undefined}>
              <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: colourOf(a) }} />
              <span className="truncate">{a.title}</span>
            </Link>
          ))}
        </div>
      )}
      {shown.map((i, k) => (
        <div key={`${i.kind}-${i.time}-${k}`} className="flex items-center">
          <div className="min-w-0 flex-1">
            <Line
              to={i.url}
              lead={<span className="tl-time">{hhmm(i.time)}</span>}
              colour={colourOf(i)}
              title={i.title}
              strong
              second={i.detail || (i.end ? `Until ${hhmm(i.end)}` : undefined)}
              end={i.due ? <span className="font-medium text-[var(--danger)]">Due</span> : undefined}
            />
          </div>
          {i.directions && (
            <Link to={i.directions} aria-label={`Directions to ${i.title}`} title="Directions" className="ui-ib ui-reach">
              <Navigation className="h-[18px] w-[18px]" />
            </Link>
          )}
        </div>
      ))}
      {!shown.length && <p className="tl-say py-1">{earlier ? "Nothing more today." : allDay.length ? "Nothing at a set time." : "A clear day."}</p>}
      {next.length > 0 && <h3 className="tl-head">Next</h3>}
      {next.map((c, i) => (
        <Line key={i} to={c.url} lead={<span className="tl-time">{shortDay(c.date, data.date)}</span>} colour={colourOf(c)} title={c.title} second={[c.time ? hhmm(c.time) : "", c.location].filter(Boolean).join(", ") || undefined} />
      ))}
      <More n={left.length - shown.length + (data.schedule.all_day.length - allDay.length)} to={url} />
    </Tile>
  );
}

const shortDay = (day: string, today: string) => {
  const diff = Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000);
  return new Date(`${day}T12:00:00`).toLocaleDateString([], diff < 7 ? { weekday: "short" } : { day: "numeric", month: "short" });
};

/** Stays and booked days read from your email, not yet on your calendar. */
function Booking({ b, today }: { b: TodayBooking; today: string }) {
  const { busy, run } = useRun();
  return (
    <div className="flex items-center gap-1 border-b border-[var(--line)] pb-1.5 last:border-0">
      <div className="min-w-0 flex-1">
        <Line to={b.url} icon={Mail} title={b.title} second={`${dayName(b.start, today)}${b.nights > 0 ? `, ${plural(b.nights, "night")}` : ""}, from an email`} />
      </div>
      <Button size="sm" disabled={!!busy} onClick={() => void run("add", () => mailApi.bookingToCalendar(b.id), `Added ${b.title} to your calendar.`)} aria-label={`Add ${b.title} to your calendar`}>
        Add
      </Button>
      <IconButton label={`Don't show ${b.title}`} icon={X} disabled={!!busy} onClick={() => void run("off", () => mailApi.dismissBooking(b.id))} />
    </div>
  );
}

function ComingTile({ coming, bookings, today, room }: { coming: TodayComing[]; bookings: TodayBooking[]; today: string; room: Room }) {
  const { shown, more } = cut(coming, room, 46, Math.min(bookings.length, 2) * 56);
  return (
    <Tile mark={<Mark icon={CalendarClock} colour="#3D7DD6" size={22} />} title="Coming up" aside={room.cells > 2 ? plural(coming.length + bookings.length, "thing") : undefined} to="/calendar">
      {(room.set ? bookings.slice(0, 2) : bookings).map((b) => (
        <Booking key={b.id} b={b} today={today} />
      ))}
      <Lines two={room.w > 1}>
        {shown.map((c, i) => (
          <Line key={i} to={c.url} lead={<span className="tl-time">{shortDay(c.date, today)}</span>} colour={colourOf(c)} title={c.title} second={c.until ? `Until ${dayName(c.until, today)}` : c.time ? hhmm(c.time) : undefined} />
        ))}
      </Lines>
      <More n={more} to="/calendar" />
    </Tile>
  );
}

// ------------------------------------------------------------------ tasks

function TasksTile({ tasks, room }: { tasks: Has<"tasks">; room: Room }) {
  const { busy, run } = useRun();
  const openBox = useUIStore((s) => s.openBox);
  // What was ticked here stays, with its line through, until you leave the board.
  const [ticked, setTicked] = useState<TodayTask[]>([]);
  const due = [...tasks.overdue, ...tasks.today];
  const late = new Set(tasks.overdue.map((t) => t.id));
  const isDone = (id: string) => ticked.some((t) => t.id === id);
  const rows = [...due.filter((t) => !isDone(t.id)), ...ticked];
  const total = tasks.today_count + tasks.overdue_count;
  const unseen = total - due.length;
  const tick = (t: TodayTask, done: boolean) => {
    setTicked((was) => (done ? [...was, t] : was.filter((x) => x.id !== t.id)));
    void run(t.id, () => itemsApi.action(tasks.file_id, "complete_tasks", { tasks: [t.id], done })).then((ok) => {
      if (!ok) setTicked((was) => (done ? was.filter((x) => x.id !== t.id) : [...was, t]));
    });
  };
  const add = room.h > 2 || room.full;
  const { shown, more } = cut(rows, room, 44, add ? 44 : 0);
  const left = due.filter((t) => !isDone(t.id)).length + unseen;
  return (
    <Tile mark={<AppMark app="tasks" />} title="Tasks" label={left ? `Tasks, ${left} due` : "Tasks"} aside={left || undefined} to={tasks.url}>
      {!rows.length && <p className="tl-say py-1">Nothing due today.</p>}
      <Lines two={room.w > 1}>
        {shown.map((t) => (
          <div key={t.id} className="tl-tick">
            <CheckCircle done={isDone(t.id)} disabled={busy === t.id} label={isDone(t.id) ? `"${t.title}" is done` : `Mark "${t.title}" done`} onChange={(d) => tick(t, d)} />
            <Link to={t.url ?? tasks.url}>
              <span className="line-clamp-2">
                <span className="ui-strike" data-done={isDone(t.id) || undefined}>
                  {t.title}
                </span>
              </span>
              {late.has(t.id) && !isDone(t.id) && t.due ? (
                <span className="tl-second !text-[var(--danger)]">Due {new Date(`${t.due}T12:00:00`).toLocaleDateString([], { day: "numeric", month: "short" })}</span>
              ) : (
                t.time && <span className="tl-second">{hhmm(t.time)}</span>
              )}
            </Link>
          </div>
        ))}
      </Lines>
      <More n={more + unseen} to={tasks.url} />
      {add && (
        <button type="button" onClick={() => openBox("add task ")} className="tl mt-auto w-[calc(100%+16px)] !text-[var(--text-muted)]">
          <Plus aria-hidden />
          Add a task
        </button>
      )}
    </Tile>
  );
}

// ----------------------------------------------------------------- habits

function HabitsTile({ habits, room }: { habits: Has<"habits">; room: Room }) {
  const left = toGo(habits);
  return (
    <Tile mark={<AppMark app="habits" />} title="Habits" aside={left ? `${left} to go` : "All done"} to={habits.url}>
      <HabitTile section={habits} columns={room.w} phone={room.phone} />
    </Tile>
  );
}

// ----------------------------------------------------- medication, health

function MedsTile({ health, room }: { health: Has<"health">; room: Room }) {
  const { busy, run } = useRun();
  const log = (key: string, doses: Record<string, unknown>[], done: string) => run(key, () => itemsApi.action(health.file_id, "log_dose", { doses }), done);
  const due = health.doses.filter((d) => d.state === "due");
  const url = `${health.url}?tab=meds`;
  // What is due first, then what comes; what is done last.
  const order = (d: TodayDose) => (d.state === "due" ? 0 : d.state === "upcoming" ? 1 : 2);
  const { shown, more } = cut([...health.doses].sort((a, b) => order(a) - order(b)), { ...room, w: 1 }, 48, due.length > 1 ? 44 : 0);
  const words: Record<string, string> = { late: "Taken late", taken: "Taken", skipped: "Skipped", due: "Due now" };
  return (
    <Tile
      mark={<Mark icon={Pill} colour="#D24F6B" size={22} />}
      title="Medication"
      aside={due.length ? `${due.length} due` : undefined}
      to={url}
      actions={
        due.length > 1 ? (
          <Button size="sm" variant="primary" disabled={!!busy} onClick={() => void log("all", due.map((d) => ({ med: d.med_id, slot: d.time })), `Took ${plural(due.length, "dose")}`)}>
            Take all {due.length}
          </Button>
        ) : undefined
      }
    >
      {shown.map((d) => {
        const key = `${d.med_id}-${d.time}`;
        const open = d.state === "due" || d.state === "upcoming";
        return (
          <div key={key} className="tl">
            <span className="tl-words">
              <span className={open ? "font-medium" : "text-[var(--text-muted)]"}>{d.name}</span>
              <span className={d.state === "due" ? "tl-second !text-[var(--danger)]" : "tl-second"}>{[hhmm(d.time), words[d.state], d.dose].filter(Boolean).join(", ")}</span>
            </span>
            {open ? (
              <>
                {d.state === "due" && (
                  <Button size="sm" variant="ghost" disabled={!!busy} aria-label={`Skip ${d.name}`} onClick={() => void log(`${key}s`, [{ med: d.med_id, slot: d.time, status: "skipped" }], `Skipped ${d.name}`)}>
                    Skip
                  </Button>
                )}
                <Button size="sm" variant={due.length === 1 && d.state === "due" ? "primary" : "secondary"} disabled={!!busy} aria-label={`Take ${d.name}`} onClick={() => void log(key, [{ med: d.med_id, slot: d.time }], `Took ${d.name}`)}>
                  Take
                </Button>
              </>
            ) : d.state !== "skipped" ? (
              <Check className="!text-[var(--accent)]" aria-hidden />
            ) : null}
          </div>
        );
      })}
      {/* In a low tile the button and the number at the top say it. */}
      <More n={room.set && room.h < 3 && due.length > 1 ? 0 : more} to={url} />
    </Tile>
  );
}

// The phases of a night, in Health's own colours (page.css).
const NIGHT = [["deep", "#6A58D6"], ["rem", "#9A8CF2"], ["light", "#C4BBFA"], ["awake", "#A79E93"]] as const;
const MOODS = ["Very low", "Low", "Okay", "Good", "Great"];

function HealthTile({ health, today, hideWater, room }: { health: Has<"health">; today: string; hideWater: boolean; room: Room }) {
  const { busy, run } = useRun();
  const [weight, setWeight] = useState("");
  const log = (metric: string, value: number, done: string) => run(metric, () => itemsApi.action(health.file_id, "log_metrics", { readings: [{ metric, value }] }), done);
  const mood = health.numbers.find((n) => n.metric === "mood");
  const feel = Math.round(parseFloat(mood?.value ?? "") || 0);
  const goals = health.goals.filter((g) => !(hideWater && g.metric === "water"));
  // A number with a daily goal shows how far along it is instead.
  const withGoal = new Set(health.goals.map((g) => g.metric));
  // A watch's "heart" is the day's average: beside a resting heart rate it only confuses.
  const rests = health.numbers.some((n) => n.metric === "resting_hr" && n.value);
  const numbers = health.numbers.filter((n) => n.value && !["mood", "weight"].includes(n.metric) && !(n.metric === "heart" && rests) && !(n.metric === "sleep" && health.night) && !withGoal.has(n.metric) && !(hideWater && n.metric === "water"));
  const next = health.appointments[0];
  const more = room.w > 1;
  // A tile that was made small keeps the weight, then how you feel, then the rest.
  let free = room.set ? inside(room, 48) : Infinity;
  const takes = (px: number) => free >= px && ((free -= px), true);
  const night = health.night && takes(health.night.phases ? 78 : 56) ? health.night : null;
  const showMood = !!mood && takes(66);
  const showNext = !!next && takes(52);
  const showLine = takes(44);
  const showRest = more || (room.set ? takes(76) : room.phone || !mood);
  return (
    <Tile mark={<AppMark app="health" />} title="Health" to={health.url}>
      <div className={more ? "grid grid-cols-2 gap-x-7" : "flex min-h-0 flex-1 flex-col"}>
        <div className={more ? undefined : "flex min-h-0 flex-1 flex-col"}>
          {night && (
            <Link to={night.url} className="-mx-2 -mt-1 mb-2 block rounded-[12px] px-2 py-1 transition hover:bg-[var(--hover)]">
              <span className="tl-num block truncate">{night.h}</span>
              <span className="tl-second block truncate" title={night.say}>
                Last night. {night.say.split(". ")[0].replace(/\.$/, "")}.
              </span>
              {night.phases && (
                <span className="mt-2 flex h-2.5 gap-0.5 overflow-hidden rounded-[5px]" aria-hidden>
                  {NIGHT.map(([k, c]) => (night.phases?.[k] ? <i key={k} style={{ flexGrow: night.phases[k], background: c }} /> : null))}
                </span>
              )}
            </Link>
          )}
          {/* Somebody with a watch who never wrote a weight down has enough to see without an empty one. */}
          {(health.weight || !night) && <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const v = Number(weight.replace(",", "."));
              if (v) void log("weight", v, "Weight logged. Macros and Workout have it too.").then((ok) => ok && setWeight(""));
            }}
          >
            <span className="min-w-0 flex-1">
              <span className="tl-num block truncate">{health.weight ?? "–"}</span>
              <span className="tl-second">{health.weight_change ? `${health.weight_change} in 30 days` : health.weight_day ? `Weight, ${dayName(health.weight_day, today).replace(/^(Today|Yesterday)/, (d) => d.toLowerCase())}` : "Weight"}</span>
            </span>
            <input value={weight} onChange={(e) => setWeight(e.target.value)} inputMode="decimal" aria-label={`Log weight in ${health.weight_unit}`} placeholder={health.weight_unit} className="ui-field !w-[58px]" />
            <Button size="sm" type="submit" disabled={!!busy || !weight} className="mb-px">
              Log
            </Button>
          </form>}
          {(health.weight || !night) && showLine && <Sparkline values={health.weight_series} label="Weight over the last 30 days" className={more || room.phone ? "mt-3" : "mt-3 !h-auto min-h-7 max-h-28 flex-1"} />}
          {showMood && mood && (
            <div className="mt-3">
              <p className="tl-second">{MOODS[feel - 1] ? `Mood today: ${MOODS[feel - 1].toLowerCase()}` : "How are you feeling?"}</p>
              <div className="-mx-1.5 flex justify-between">
                {MOODS.map((name, i) => (
                  <button key={name} type="button" disabled={!!busy} aria-label={name} aria-pressed={feel === i + 1} title={name} onClick={() => void log("mood", i + 1, "Mood logged")} className="ui-reach grid h-9 w-9 place-items-center rounded-[10px] text-[var(--text-muted)] transition hover:bg-[var(--hover)] hover:text-[var(--text)] active:scale-90 aria-pressed:bg-[var(--highlight-soft)] aria-pressed:text-[var(--text)]">
                    <Face value={i + 1} size={26} />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        {showRest && (goals.length > 0 || numbers.length > 0) && (
          <div className={more ? "space-y-2.5" : "mt-3 space-y-2.5"}>
            {goals.slice(0, 3).map((g) => (
              <Goal key={g.metric} label={g.label} words={`${g.today} of ${g.target}`} value={g.pct / 100} />
            ))}
            {numbers.slice(0, Math.max(0, 4 - goals.length)).map((n) => (
              <p key={n.metric} className="flex items-baseline justify-between gap-2 text-sm">
                <span className="tl-second">{n.label}</span>
                <span className="font-medium tabular-nums">{n.value}</span>
              </p>
            ))}
          </div>
        )}
      </div>
      {showNext && next && (
        <div className="mt-auto pt-2">
          <Line to={health.url} icon={Stethoscope} title={next.title} second={`${dayName(next.date, today)} ${hhmm(next.time)}${next.who ? `, ${next.who}` : ""}`} />
        </div>
      )}
    </Tile>
  );
}

function Goal({ label, words, value }: { label: string; words: string; value: number }) {
  return (
    <div>
      <p className="mb-1 flex items-baseline justify-between gap-2 text-[12.5px]">
        <span className="truncate text-[var(--text-muted)]">{label}</span>
        <span className="shrink-0 tabular-nums">{words}</span>
      </p>
      <ProgressBar value={value} />
    </div>
  );
}

// ----------------------------------------------------------------- macros

function MacrosTile({ n, room }: { n: Has<"nutrition">; room: Room }) {
  const { busy, run } = useRun();
  const left = n.kcal_target ? n.kcal_target - n.kcal : null;
  const litres = (ml: number) => (ml / 1000).toFixed(2).replace(/0$/, "");
  const logUsual = async (u: NonNullable<typeof n.usual>) => {
    let ids: string[] = [];
    let day = u.day;
    const ok = await run("usual", async () => {
      const r = (await itemsApi.action(n.file_id, "log_suggestion", { key: u.key })) as { result: { entry_ids?: string[]; group: string; date: string } };
      ids = r.result.entry_ids ?? [r.result.group];
      day = r.result.date;
    });
    if (ok) toast.success(`${u.name} is in, ${onDay(day, u.day)}`, { action: { label: "Undo", onClick: () => void run("undo", () => itemsApi.action(n.file_id, "delete_entries", { date: day, entry_ids: ids })) } });
  };
  // High and narrow: the ring on top, what it is made of below it.
  const stacked = room.w === 1 && !room.phone && (!room.set || room.h > 3 || room.cells < 3);
  const usual = !room.set || inside(room) >= (stacked ? 268 : 134) + 52 ? n.usual : null;
  const ring = (
    <ProgressRing value={n.kcal_target ? n.kcal / n.kcal_target : 0} size={stacked ? 104 : 88} stroke={8}>
      <span className="text-center leading-tight">
        <span className="block text-[17px]">{Math.abs(Math.round(left ?? n.kcal)).toLocaleString()}</span>
        <span className="block font-normal text-[var(--text-muted)]">{left === null ? "calories" : left >= 0 ? "left" : "over"}</span>
      </span>
    </ProgressRing>
  );
  return (
    <Tile mark={<AppMark app={appAt(n.url) || "meals"} />} title="Macros" to={n.url} aside={n.meals_left.length > 0 && n.entries > 0 && room.w > 1 ? `Not logged yet: ${n.meals_left.join(", ")}` : undefined}>
      <div className={room.w > 1 ? "grid grid-cols-2 gap-x-7" : undefined}>
        <div className={stacked ? "grid justify-items-center gap-2.5" : "flex items-center gap-4 py-1"}>
          {ring}
          <div className={stacked ? "w-full space-y-1.5" : "min-w-0 flex-1 space-y-2"}>
            {n.macros.map((m) => (
              <Goal key={m.key} label={m.label} words={`${Math.round(m.value)}${m.target ? ` of ${Math.round(m.target)}` : ""} g`} value={m.target ? m.value / m.target : 0} />
            ))}
          </div>
        </div>
        {room.w > 1 && n.kcal_series.some((v) => v !== null) && (
          <div className="grid content-center gap-2">
            <div>
              <p className="tl-second mb-1">Calories, two weeks</p>
              <DayBars values={n.kcal_series} target={n.kcal_target} label="Calories, last two weeks" />
            </div>
            <div>
              <p className="tl-second mb-1">Protein, two weeks</p>
              <DayBars values={n.protein_series} target={n.macros.find((m) => m.key === "protein")?.target} label="Protein, last two weeks" />
            </div>
          </div>
        )}
      </div>
      {usual && (
        <div className="mt-auto flex items-center gap-3 pt-3">
          <Plate foods={usual.foods.length ? usual.foods.map((name) => ({ name })) : [{ name: usual.name }]} size={40} className="opacity-60" />
          <span className="min-w-0 flex-1">
            <span className="ui-row-title block truncate">{usual.name}</span>
            <span className="ui-row-second block truncate">{usual.why}</span>
          </span>
          <IconButton label={`I had it: ${usual.name}, today`} icon={busy === "usual" ? Loader2 : Plus} disabled={!!busy} onClick={() => void logUsual(usual)} />
        </div>
      )}
      <div className={usual ? "flex items-center gap-2 pt-2" : "mt-auto flex items-center gap-2 pt-3"}>
        <Droplets className="h-[18px] w-[18px] shrink-0 text-[var(--text-muted)]" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[13.5px] tabular-nums">
          <span className="sr-only">Water: </span>
          {litres(n.water_ml)}
          {n.water_target ? ` of ${(n.water_target / 1000).toFixed(1)}` : ""} L
        </span>
        {[250, 500].map((ml) => (
          <Button key={ml} size="sm" disabled={!!busy} aria-label={`Add ${ml} ml of water`} onClick={() => void run(`w${ml}`, () => itemsApi.action(n.file_id, "log_water", { ml }))} className="!px-2.5">
            +{ml}
          </Button>
        ))}
      </div>
    </Tile>
  );
}

// ----------------------------------------------------------------- budget

/** Free to spend until payday: the same number as in Budget, from the same sum. */
function BudgetTile({ b, today, room }: { b: Has<"budget">; today: string; room: Room }) {
  const list = [...b.overspent.map((o) => ({ key: o.name, title: o.name, second: `Over its limit by ${o.by}`, end: "" })), ...b.bills.map((x) => ({ key: `${x.name}${x.date}`, title: x.name, second: dayName(x.date, today), end: x.amount }))];
  const low = room.w > 1 && room.h < 3 && !room.phone;
  const most = room.set ? (low ? 2 : Math.floor(inside(room, 66) / 44)) : low ? 2 : 3;
  const lines = room.h > 2 || room.w > 1 || room.full ? list.slice(0, Math.max(0, most)) : [];
  if (!b.ok)
    return (
      <Tile mark={<AppMark app="budget" />} title="Budget" to={b.url}>
        <p className="tl-second">{b.say}</p>
        {lines.map((r) => (
          <Line key={r.key} icon={Receipt} title={r.title} second={r.second} end={r.end} />
        ))}
      </Tile>
    );
  const until = b.late ? "Your pay isn't here yet" : b.over ? `Payday is ${b.payday_text}` : b.a_day ? `${b.a_day} a day until ${b.payday_text}` : `Until ${b.payday_text}`;
  return (
    <Tile mark={<AppMark app="budget" />} title="Budget" to={b.url} foot={lines.length ? undefined : until}>
      <div className={low && lines.length ? "grid grid-cols-2 items-center gap-x-6" : undefined}>
        <div>
          <p className="flex items-baseline gap-2">
            <span className="tl-num">{b.free}</span>
            <span className="tl-second">{b.over ? "over" : "free to spend"}</span>
          </p>
          {lines.length > 0 && <p className="tl-second mt-1.5">{until}</p>}
        </div>
        {lines.length > 0 && (
          <div className={low ? "" : "mt-2"}>
            {lines.map((r) => (
              <Line key={r.key} icon={Receipt} title={r.title} second={r.second} end={r.end} />
            ))}
          </div>
        )}
      </div>
    </Tile>
  );
}

// ------------------------------------------------------- maps, trip, learn

function MapsTile({ m, room }: { m: Has<"maps">; room: Room }) {
  const arriving = (m.arriving ?? []).slice(0, room.set ? Math.max(m.next ? 0 : 1, Math.floor(inside(room, (m.next ? 84 : 0) + (m.parked ? 46 : 0)) / 46)) : undefined);
  const n = m.next;
  return (
    <Tile mark={<AppMark app="maps" />} title={n ? "Leave by" : arriving.length ? "On the way" : "Your car"} aside={n ? `${n.minutes} min` : undefined} to="/maps">
      {n && (
        <Link to={n.url} className="block">
          <span className="tl-num block">{n.leave_by_label}</span>
          <span className="block truncate text-sm">{n.title}</span>
          <span className={n.warning ? "tl-second !text-[var(--danger)]" : "tl-second"}>{n.warning ?? `${n.km} km, ${n.traffic ? (n.adds ? `traffic adds ${n.adds} min` : "no traffic") : "without traffic"}`}</span>
        </Link>
      )}
      {arriving.map((a) => (
        <Line key={a.user_id} to={a.url} icon={Navigation} title={`${a.name} ${a.minutes == null ? "is on the way" : a.minutes === 0 ? "is arriving" : `arrives in ${a.minutes} min`}`} second={a.destination ? `Going to ${a.destination}` : undefined} />
      ))}
      {m.parked && <Line to={m.parked.url} lead={<Mark name="P" colour="#4F7FE0" size={22} />} title="Your car" second={`Parked ${new Date(m.parked.at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`} />}
    </Tile>
  );
}

function TripTile({ t, room }: { t: Has<"trip">; room: Room }) {
  const during = t.phase === "during";
  const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString([], { day: "numeric", month: "short" });
  const big = room.h > 2 || room.w > 1 || room.full;
  return (
    <Tile mark={<AppMark app="trip" />} title={`${t.emoji ? `${t.emoji} ` : ""}${t.title}`} to={t.url} foot={t.start ? `${day(t.start)}${t.end ? ` to ${day(t.end)}` : ""}` : undefined}>
      <p className="flex items-baseline gap-2">
        <span className="tl-num">{during ? `Day ${t.day}` : t.days_to_go}</span>
        <span className="tl-second">{during ? `of ${t.of}` : t.days_to_go === 1 ? "day to go" : "days to go"}</span>
      </p>
      {big && t.next.slice(0, room.set ? Math.max(0, Math.floor(inside(room, 70 + (t.packing_total ? 44 : 0)) / 42)) : 2).map((m, i) => <Line key={i} to={t.url} title={m.what} end={`in ${m.in}`} />)}
      {big && t.packing_total > 0 && (!room.set || inside(room, 70) > 40) && (
        <div className="mt-2">
          <Goal label="Packed" words={`${t.packed} of ${t.packing_total}`} value={t.packed / t.packing_total} />
        </div>
      )}
    </Tile>
  );
}

function CardsTile({ s, room }: { s: Has<"study">; room: Room }) {
  return (
    <Tile mark={<AppMark app="flashcards" />} title="Flashcards" aside={s.streak && room.cells > 2 ? `${s.streak} day streak` : undefined} to={s.url} foot={s.due ? `${s.review} to go over, ${s.new} new` : s.done_today ? `${s.done_today} done today` : undefined}>
      {s.due ? (
        <p className="flex items-baseline gap-2">
          <span className="tl-num">{s.due}</span>
          <span className="tl-second">{s.due === 1 ? "card due" : "cards due"}</span>
        </p>
      ) : (
        <p className="tl-say">All caught up</p>
      )}
    </Tile>
  );
}

function LearnTile({ l }: { l: Has<"learn"> }) {
  const due = l.due_count ?? 0;
  const next = l.next_concept?.title ?? (l.next_capstone ? (l.next_capstone.scope === "final" ? "Everything together" : l.next_capstone.title) : "");
  // The questions that came back are the first minute of the next lesson; on their own only when there is no lesson.
  const go = l.subject_id && next ? `/study/${l.subject_id}/continue` : due > 0 ? "/study/review" : null;
  return (
    <Tile
      mark={<AppMark app="study" />}
      title="Study"
      to="/study"
      foot={next && l.title ? l.title : undefined}
      actions={
        go ? (
          <Link to={go} state={{ from: "/today" }} className="ui-btn" data-variant="secondary" data-size="sm">
            Start
          </Link>
        ) : undefined
      }
    >
      <p className="tl-say truncate">{next || (due ? (due === 1 ? "One quick question" : `${due} quick questions`) : l.title)}</p>
    </Tile>
  );
}

// ------------------------------------------------------- mail, rooms, porch

function MailTile({ m, room }: { m: Has<"mail">; room: Room }) {
  const { shown, more } = cut(m.items, room, 46, m.needs_reply ? 28 : 0);
  // Nothing of it is known yet but how many there are: that is what it says.
  if (!shown.length)
    return (
      <Tile mark={<AppMark app="mail" />} title="Mail" to={m.url} foot={m.needs_reply ? `${m.needs_reply} waiting for an answer` : undefined}>
        <p className="tl-say">{m.unread ? plural(m.unread, "new message") : "Nothing new"}</p>
      </Tile>
    );
  return (
    <Tile mark={<AppMark app="mail" />} title="Mail" aside={m.unread ? `${m.unread} new` : undefined} to={m.url} foot={m.needs_reply && !more ? `${m.needs_reply} waiting for an answer` : undefined}>
      <Lines two={room.w > 1}>
        {shown.map((i) => (
          <Line key={i.url} to={i.url} title={i.from} strong second={i.summary || i.subject} />
        ))}
      </Lines>
      <More n={more} to={m.url} />
    </Tile>
  );
}

function RoomsTile({ rooms: r, room }: { rooms: Has<"rooms">; room: Room }) {
  if (r.rooms.length === 1) {
    const one = r.rooms[0];
    return (
      <Tile mark={<AppMark app="rooms" />} title={one.name} aside={one.dm ? undefined : one.where || undefined} to={one.url}>
        <p className="tl-say">{one.unread === 1 ? "1 new message" : `${one.unread > 99 ? "99+" : one.unread} new messages`}</p>
      </Tile>
    );
  }
  const { shown, more } = cut(r.rooms, room);
  return (
    <Tile mark={<AppMark app="rooms" />} title="Rooms" to={r.url}>
      <Lines two={room.w > 1}>
        {shown.map((x) => (
          <Line key={x.id} to={x.url} icon={x.dm ? MessageCircle : Users} title={x.name} second={x.dm ? undefined : x.where || undefined} count={x.unread} />
        ))}
      </Lines>
      <More n={more} to={r.url} />
    </Tile>
  );
}

function VoiceTile({ v, room }: { v: Has<"voice">; room: Room }) {
  return (
    <Tile mark={<Mark icon={Phone} colour="#5B62E0" size={22} />} title="On a call now" to="/rooms/">
      {v.channels.slice(0, room.set ? holds(room, 46) : 5).map((c) => (
        <div key={c.room_id} className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Line to={c.url} title={c.name} strong second={namesList(c.people, 2)} />
          </div>
          {c.here || v.in_voice === c.room_id ? (
            <span className="tl-end">You're here</span>
          ) : (
            <Button
              size="sm"
              variant="primary"
              aria-label={`Join ${c.name}`}
              onClick={() => {
                void calls.answer(c.call_id, { video: false, roomId: c.room_id });
              }}
            >
              Join
            </Button>
          )}
        </div>
      ))}
    </Tile>
  );
}

function PorchTile({ p, room }: { p: Has<"porch">; room: Room }) {
  const n = p.new_posts;
  const who = n ? [...n.from, ...(n.more_people ? [`${n.more_people} more`] : [])] : [];
  return (
    <Tile mark={<AppMark app="porch" />} title="Porch" to={p.url}>
      {n && (
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="tl-say">{n.count === 1 ? "1 new post" : `${n.count > 99 ? "99+" : n.count} new posts`}</p>
            {who.length > 0 && <p className="tl-second">From {who.length > 1 ? `${who.slice(0, -1).join(", ")} and ${who[who.length - 1]}` : who[0]}</p>}
          </div>
          <span className="flex shrink-0 -space-x-2">
            {n.thumbs.slice(0, 3).map((t) => (
              <img key={t.post_id} src={t.thumb ?? undefined} alt="" loading="lazy" className="h-12 w-12 rounded-[10px] border-2 border-[var(--card)] object-cover" />
            ))}
          </span>
        </div>
      )}
      {p.birthdays.slice(0, room.set ? Math.max(n ? 0 : 1, Math.floor(inside(room, n ? 60 : 0) / 48)) : undefined).map((b) => (
        <div key={b.user.id} className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Line to={b.profile_url} icon={Cake} title={b.user.name} second="Birthday today" />
          </div>
          <Link to={b.post_url} className="ui-btn" data-variant="secondary" data-size="sm" aria-label={`Write something for ${b.user.name}`}>
            Write
          </Link>
        </div>
      ))}
    </Tile>
  );
}

function PeopleTile({ p, today, room }: { p: Has<"people">; today: string; room: Room }) {
  const rows = [
    ...p.dates.map((d) => ({ key: `${d.url}${d.kind}`, url: d.url, icon: Cake, title: d.name, second: d.kind === "birthday" ? (d.turns ? `Turns ${d.turns}` : "Birthday") : d.label, end: dayName(d.date, today) })),
    ...p.catchup.map((c) => ({ key: c.url, url: c.url, icon: MessageCircle, title: `Catch up with ${c.name}`, second: c.days_since != null ? `${c.days_since} days ago` : undefined, end: undefined })),
  ];
  const { shown, more } = cut(rows, room, 46);
  return (
    <Tile mark={<AppMark app="contacts" />} title="People" to={p.url}>
      <Lines two={room.w > 1}>
        {shown.map((r) => (
          <Line key={r.key} to={r.url} icon={r.icon} title={r.title} second={r.second} end={r.end} />
        ))}
      </Lines>
      <More n={more + p.catchup_total - p.catchup.length} to={p.url} />
    </Tile>
  );
}

// ---------------------------------------------- notes, journal, forms, work

function NotesTile({ n, room }: { n: Has<"notes">; room: Room }) {
  const rows = [
    ...n.transcribing.map((t) => ({ key: t.id, url: t.url, icon: Loader2 as LucideIcon, title: t.title, second: "Writing it down…" })),
    ...n.pinned.map((c) => ({ key: c.id, url: c.url, icon: c.kind === "list" ? ListChecks : StickyNote, title: c.title, second: c.kind === "list" ? (c.total ? (c.left ? `${c.left} left` : "All ticked off") : "Nothing on it") : c.snippet || undefined })),
  ];
  const { shown, more } = cut(rows, room, 46);
  return (
    <Tile mark={<AppMark app="notes" />} title="Notes" to={n.url}>
      <Lines two={room.w > 1} label="Notes you keep at hand">
        {shown.map((r) => (
          <Line key={r.key} to={r.url} icon={r.icon} title={r.title} strong second={r.second} />
        ))}
      </Lines>
      <More n={more} to={n.url} />
    </Tile>
  );
}

function JournalTile({ j, room }: { j: Has<"journal">; room: Room }) {
  return (
    <Tile mark={<AppMark app="journal" />} title="Journal" aside={j.streak && room.cells > 2 ? `${j.streak} day streak` : undefined} to={j.url} foot={j.wrote_today ? `${j.words_today.toLocaleString()} words` : "A line is enough"}>
      <p className="tl-say">{j.wrote_today ? "You wrote today" : "Nothing written yet today"}</p>
    </Tile>
  );
}

function FormsTile({ f, room }: { f: Has<"forms">; room: Room }) {
  const rows = [
    ...f.forms.map((x) => ({ key: x.url, url: x.url, title: x.title, second: undefined as string | undefined, count: x.new })),
    ...f.closing.map((x) => ({ key: `c${x.url}`, url: x.url, title: x.title, second: `Closes ${timeLabel(new Date(x.closes_at))}`, count: 0 })),
    ...(f.to_mark ?? []).map((x) => ({ key: `m${x.url}`, url: x.url, title: x.title, second: x.count === 1 ? "1 answer to mark" : `${x.count} answers to mark`, count: 0 })),
  ];
  const { shown, more } = cut(rows, room);
  return (
    <Tile mark={<AppMark app="forms" />} title="Forms" aside={f.new_total ? plural(f.new_total, "new answer") : undefined} to={f.url}>
      <Lines two={room.w > 1}>
        {shown.map((r) => (
          <Line key={r.key} to={r.url} icon={ClipboardList} title={r.title} second={r.second} count={r.count} />
        ))}
      </Lines>
      <More n={more + f.more} to={f.url} />
    </Tile>
  );
}

type Shift = Has<"work">["shifts"][number];
const shiftTime = (s: Shift) => (s.start && s.end ? `${s.start} to ${s.end}` : s.hours ? `${s.hours} hours` : "");

function WorkTile({ work, today, room }: { work: Has<"work">; today: string; room: Room }) {
  const copyFeed = async () => {
    try {
      await navigator.clipboard.writeText(await workspacesApi.shiftsCalendarLink());
      toast.success("Copied. Add it to your calendar app as a subscription.");
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't get the calendar link."));
    }
  };
  const shifts = [...work.shifts.map((s) => ({ s, day: "Today" })), ...(work.upcoming ?? []).map((s) => ({ s, day: shortDay(s.date, today) }))];
  const due = (c: Has<"work">["cards"][number]) => (c.due ? (c.due === today ? "Due today" : `Due ${new Date(`${c.due}T00:00:00`).toLocaleDateString([], { day: "numeric", month: "short" })}`) : "");
  const rows = [
    ...shifts.map(({ s, day }, i) => ({ key: `s${i}`, url: s.url, icon: CalendarDays, title: `${day}${shiftTime(s) ? `, ${shiftTime(s)}` : ""}`, second: [s.roster, s.note].filter(Boolean).join(", "), late: false })),
    ...work.cards.map((c) => ({ key: c.id, url: c.url, icon: ListTodo, title: c.title, second: [due(c), c.workspace].filter(Boolean).join(", "), late: c.overdue })),
  ];
  const { shown, more } = cut(rows, room, 46, shifts.length ? 44 : 0);
  return (
    <Tile
      mark={<AppMark app="workspaces" />}
      title="Workspaces"
      aside={shifts.length > 0 ? undefined : work.due_count ? `${work.due_count} due` : work.open_count ? `${work.open_count} open` : undefined}
      to={work.url}
      actions={
        shifts.length > 0 ? (
          <Button size="sm" variant="ghost" leftIcon={<Link2 className="h-4 w-4" />} onClick={() => void copyFeed()} className="-ml-2">
            Shifts in your own calendar
          </Button>
        ) : undefined
      }
    >
      <Lines two={room.w > 1}>
        {shown.map((r) => (
          <Line key={r.key} to={r.url} icon={r.icon} title={r.title} second={<span className={r.late ? "text-[var(--danger)]" : undefined}>{r.second}</span>} />
        ))}
      </Lines>
      <More n={more} to={work.url} />
    </Tile>
  );
}

// ----------------------------------------------------- workout, meals, rest

function WorkoutTile({ w, room }: { w: Has<"workout">; room: Room }) {
  const one = w.sessions[0];
  const says = (x: typeof one) => (x.status === "done" ? "Done" : [x.time ? hhmm(x.time) : "", x.exercises ? plural(x.exercises, "exercise") : ""].filter(Boolean).join(", ") || "Planned for today");
  return (
    <Tile mark={<AppMark app="workout" />} title="Workout" to={w.url} foot={w.sessions.length === 1 ? says(one) : undefined}>
      {w.sessions.length === 1 ? <p className="tl-say line-clamp-2">{one.name}</p> : w.sessions.slice(0, room.set ? holds(room, 46) : 5).map((x) => <Line key={x.id} to={w.url} title={x.name} second={says(x)} done={x.status === "done"} />)}
    </Tile>
  );
}

function MealsTile({ m, room }: { m: Has<"meals">; room: Room }) {
  const { shown, more } = cut(m.meals, room, 42);
  const slot = (x: (typeof m.meals)[number]) => `${x.slot.charAt(0).toUpperCase()}${x.slot.slice(1)}${x.leftovers ? ", leftovers" : ""}`;
  if (m.meals.length === 1)
    return (
      <Tile mark={<AppMark app={appAt(m.url) || "mealplan"} />} title={`${slot(m.meals[0])} today`} to={m.url} foot={m.meals[0].cooked ? "Cooked" : undefined}>
        <p className="tl-say">{m.meals[0].title}</p>
      </Tile>
    );
  return (
    <Tile mark={<AppMark app={appAt(m.url) || "mealplan"} />} title="Today's meals" to={m.url}>
      <Lines two={room.w > 1}>
        {shown.map((x) => (
          <Line key={x.id} to={m.url} title={x.title} second={slot(x)} done={x.cooked} />
        ))}
      </Lines>
      <More n={more} to={m.url} />
    </Tile>
  );
}

function PhotosTile({ p, year }: { p: Has<"photos">; year: number }) {
  const items = p.items.filter((x) => x.thumb);
  const [at, setAt] = useState(0);
  // A few of them, one after the other, while you look.
  useEffect(() => {
    if (items.length < 2) return;
    const t = window.setInterval(() => !document.hidden && setAt((n) => n + 1), 9000);
    return () => window.clearInterval(t);
  }, [items.length]);
  const ago = p.years.map((y) => year - y).filter((n) => n > 0);
  const words = ago.length ? `On this day, ${ago.length > 1 ? `${ago.slice(0, -1).join(", ")} and ` : ""}${plural(ago[ago.length - 1], "year")} ago` : "On this day";
  const one = items[at % Math.max(1, items.length)];
  if (!one) return <Tile mark={<AppMark app="photos" />} title="Photos" to={p.url} foot={plural(p.count, "photo")}><p className="tl-say">{words}</p></Tile>;
  return <Tile key={one.id} picture={one.thumb!} title={words} label={`${words}, ${plural(p.count, "photo")}`} to={p.url} className="tl-photo" />;
}

function PasswordsTile({ p }: { p: Has<"passwords"> }) {
  return (
    <Tile mark={<AppMark app="passwords" />} title="Passwords" foot="Open the check-up to see which" to="/passwords#/security">
      <p className="tl-say">
        {plural(p.attention, "password")} {p.attention === 1 ? "needs" : "need"} a look
      </p>
    </Tile>
  );
}

function AutomationsTile({ a, room }: { a: Has<"automations">; room: Room }) {
  const { shown, more } = cut(a.next, room, 46);
  return (
    <Tile mark={<AppMark app="automations" />} title="AI tasks" to={a.url} aside={a.failed_24h ? <span className="text-[var(--danger)]">{a.failed_24h} went wrong</span> : undefined}>
      {shown.map((t) => (
        <Line key={t.id} to={a.url} icon={Clock} title={t.title} second={new Date(t.at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })} />
      ))}
      <More n={more} to={a.url} />
    </Tile>
  );
}

function DiscoverTile({ apps, room }: { apps: TodayData["discover"]; room: Room }) {
  return (
    <Tile mark={<Mark icon={LayoutGrid} colour={APP_COLOURS.settings} size={22} />} title="More for your board" to="/apps/store">
      {apps.slice(0, room.set ? holds(room, 46) : 4).map((a) => (
        <Line key={a.kind} to="/apps/store" lead={<AppMark app={a.kind} />} title={a.name} second={a.why} />
      ))}
    </Tile>
  );
}

// ------------------------------------------------------------- needs you

const ATTENTION_ICON: Record<string, LucideIcon> = { med: Pill, task: ListTodo, appointment: Stethoscope, bill: Receipt, budget: Wallet, person: Cake, message: MessageCircle, automation: Workflow, leave: Navigation, arriving: Navigation, trip: Plane, mail: Mail };

/** What needs you now, most pressing first: the lines of the bell that wait for
 *  something, with what can be done right here. */
function AttentionTile({ items, room }: { items: BellLine[]; room: Room }) {
  const { open, press, callBack } = useBellActions();
  const inFrame = useInFrame();
  const all = useFrame((s) => s.show);
  const { shown, more } = cut(items, room, 46);
  return (
    <Tile title="Needs you" aside={items.length > 1 ? items.length : undefined}>
      <Lines two={room.w > 1} label="Needs you">
        {shown.map((a) => {
          const Icon = ATTENTION_ICON[a.kind] as LucideIcon | undefined;
          const button = a.call ? { do: "", title: "Call back" } : a.buttons[0];
          return (
            <div key={a.id} className="flex min-w-0 items-center gap-1.5">
              <button type="button" onClick={() => open(a)} className="tl min-w-0 flex-1">
                {Icon && !a.actor ? <Icon aria-hidden className={a.level === "danger" ? "!text-[var(--danger)]" : a.level === "warn" ? "!text-[var(--accent)]" : undefined} /> : <BellFace line={a} size={22} />}
                <span className="tl-words">
                  <span className="font-medium">{a.title}</span>
                  {a.body && <span className="tl-second">{a.body}</span>}
                </span>
              </button>
              {button && (
                <Button size="sm" aria-label={`${button.title}: ${a.title}`} onClick={() => void (a.call ? callBack(a) : press(a, button.do))}>
                  {button.title}
                </Button>
              )}
            </div>
          );
        })}
      </Lines>
      {more > 0 &&
        (inFrame ? (
          <button type="button" className="tl-more hover:text-[var(--text)]" onClick={() => all("inbox")}>
            and {more} more
          </button>
        ) : (
          <p className="tl-more">and {more} more</p>
        ))}
    </Tile>
  );
}

/** Numbers of the apps whose own tile was taken off the board. */
function glanceOf(s: Sections, off: (key: string) => boolean): { label: string; value: string; to: string }[] {
  const out: { label: string; value: string; to: string }[] = [];
  if (s.health?.doses.length && off("meds")) out.push({ label: "Doses taken", value: `${s.health.doses_taken} of ${s.health.doses.filter((d) => d.state !== "skipped").length}`, to: s.health.url });
  if (s.tasks && off("tasks")) out.push({ label: "Tasks today", value: String(s.tasks.today_count + s.tasks.overdue_count), to: s.tasks.url });
  if (s.habits && off("habits")) out.push({ label: "Habits done", value: `${s.habits.habits.length - s.habits.left} of ${s.habits.habits.length}`, to: s.habits.url });
  if (s.nutrition?.kcal_target && off("nutrition")) {
    const left = Math.round(s.nutrition.kcal_target - s.nutrition.kcal);
    out.push({ label: left >= 0 ? "Calories left" : "Calories over", value: Math.abs(left).toLocaleString(), to: s.nutrition.url });
  }
  if (s.nutrition?.water_target && off("nutrition")) out.push({ label: "Water", value: `${(s.nutrition.water_ml / 1000).toFixed(1)} L`, to: s.nutrition.url });
  if (s.health?.weight && off("health")) out.push({ label: "Weight", value: s.health.weight, to: s.health.url });
  if (s.budget?.ok && off("budget")) out.push({ label: s.budget.over ? "Over by" : "Free to spend", value: s.budget.free ?? "", to: s.budget.url });
  if (s.study?.due && off("study")) out.push({ label: "Cards due", value: String(s.study.due), to: s.study.url });
  return out;
}

function GlanceTile({ numbers, room }: { numbers: ReturnType<typeof glanceOf>; room: Room }) {
  return (
    <Tile title="At a glance">
      <Lines two={room.w > 1}>
        {(room.set ? numbers.slice(0, holds(room, 42) * (room.w > 1 ? 2 : 1)) : numbers).map((n) => (
          <Line key={n.label} to={n.to} title={n.label} end={<b className="text-sm font-semibold text-[var(--text)]">{n.value}</b>} />
        ))}
      </Lines>
    </Tile>
  );
}

// ------------------------------------------------------------------- all

/** The weight and its line, then how they feel or their other numbers, then the next visit. */
function healthRows(h: Has<"health">) {
  const line = h.weight_series.filter((v) => v !== null).length > 1 ? 64 : 0;
  const numbers = Math.min(4, h.goals.length + h.numbers.filter((n) => n.value && !["mood", "weight"].includes(n.metric)).length);
  const mood = h.numbers.some((n) => n.metric === "mood");
  return rows(52 + line + (mood ? 62 : numbers * 30) + (h.appointments.length ? 50 : 0));
}

/** The tiles there is something to say on, by their key. ``attention``: what
 *  needs them, from the bell (``useBell``), without what the brief says. */
export function tilesOf(data: TodayData, hidden: Set<string>, start: boolean, attention: BellLine[] = []): Record<string, Def | undefined> {
  const s = data.sections;
  const agenda = agendaOf(data, !hidden.has("events"));
  const calendar = s.events || data.schedule.items.length > 0 || data.schedule.all_day.length > 0;
  const rest = calendar && !hidden.has("events") ? agenda.rest : data.coming;
  const bookings = data.bookings ?? [];
  const glance = glanceOf(s, (k) => hidden.has(k));
  const today = Math.min(agenda.left.length, 5);
  const calendarPx = (data.schedule.all_day.length ? 32 : 0) + (today ? today * 46 : 30) + (agenda.next.length ? 28 + agenda.next.length * 46 : 0);
  const due = s.tasks ? s.tasks.overdue.length + s.tasks.today.length : 0;
  const lines = s.budget ? s.budget.bills.length + s.budget.overspent.length : 0;
  const circles = s.habits?.habits.filter((h) => h.in_tasks !== false).length ?? 0;
  const photoYear = new Date(data.date).getFullYear();
  return {
    attention: attention.length ? { w: 1, h: listRows(Math.min(attention.length, 5), 46), full: true, body: (r) => <AttentionTile items={attention} room={r} /> } : undefined,
    glance: glance.length ? { w: glance.length > 5 ? 2 : 1, h: listRows(glance.length), full: true, body: (r) => <GlanceTile numbers={glance} room={r} /> } : undefined,
    weather: data.weather ? { w: 1, h: 2, body: (r) => <WeatherTile w={data.weather!} room={r} /> } : undefined,
    events: calendar ? { w: 2, h: rows(calendarPx), full: true, to: s.events?.url ?? "/calendar", body: (r) => <CalendarTile data={data} withNext={!hidden.has("events")} room={r} /> } : undefined,
    // Joining a call from a page nobody sees any more would be a surprise.
    voice: !start && s.voice?.channels.length ? { w: 1, h: listRows(s.voice.channels.length, 46), full: true, to: "/rooms", body: (r) => <VoiceTile v={s.voice!} room={r} /> } : undefined,
    tasks: s.tasks ? { w: 1, h: due > 2 ? listRows(Math.min(due, 6), 44, 42) : 2, full: due > 3, to: s.tasks.url, body: (r) => <TasksTile tasks={s.tasks!} room={r} /> } : undefined,
    rooms: s.rooms ? { w: 1, h: listRows(Math.min(s.rooms.rooms.length, 6), 44), full: s.rooms.rooms.length > 1, to: s.rooms.rooms.length === 1 ? s.rooms.rooms[0].url : s.rooms.url, body: (r) => <RoomsTile rooms={s.rooms!} room={r} /> } : undefined,
    mail: s.mail ? { w: 1, h: listRows(Math.min(s.mail.items.length, 4), 46, s.mail.needs_reply ? 28 : 0), full: s.mail.items.length > 0, to: s.mail.url, body: (r) => <MailTile m={s.mail!} room={r} /> } : undefined,
    meds: s.health?.doses.length ? { w: 1, h: rows(Math.min(s.health.doses.length, 6) * 48 + (s.health.doses.filter((d) => d.state === "due").length > 1 ? 44 : 0)), full: true, body: (r) => <MedsTile health={s.health!} room={r} /> } : undefined,
    notes: s.notes ? { w: 1, h: listRows(Math.min(5, s.notes.pinned.length + s.notes.transcribing.length), 46), full: s.notes.pinned.length + s.notes.transcribing.length > 1, to: s.notes.url, body: (r) => <NotesTile n={s.notes!} room={r} /> } : undefined,
    habits: circles ? { w: circles > 8 ? 2 : 1, h: (w) => rows(tileHeight(circles, w)), full: true, to: s.habits!.url, body: (r) => <HabitsTile habits={s.habits!} room={r} /> } : undefined,
    nutrition: s.nutrition ? { w: 1, h: (w) => (w > 1 ? 3 : 4), full: true, to: s.nutrition.url, body: (r) => <MacrosTile n={s.nutrition!} room={r} /> } : undefined,
    health: s.health ? { w: 1, h: healthRows(s.health), full: true, to: s.health.url, body: (r) => <HealthTile health={s.health!} today={data.date} hideWater={!!s.nutrition} room={r} /> } : undefined,
    workout: s.workout ? { w: 1, h: rows(s.workout.sessions.length > 2 ? s.workout.sessions.length * 46 : 90), full: s.workout.sessions.length > 1, to: s.workout.url, body: (r) => <WorkoutTile w={s.workout!} room={r} /> } : undefined,
    meals: s.meals ? { w: 1, h: listRows(Math.min(5, s.meals.meals.length), 44), full: s.meals.meals.length > 1, to: s.meals.url, body: (r) => <MealsTile m={s.meals!} room={r} /> } : undefined,
    budget: s.budget ? { w: 1, h: (w) => (!s.budget!.ok ? rows(40 + Math.min(3, lines) * 44) : lines ? rows(w > 1 && lines < 3 ? 96 : 96 + Math.min(3, lines) * 44) : 2), full: lines > 0, to: s.budget.url, body: (r) => <BudgetTile b={s.budget!} today={data.date} room={r} /> } : undefined,
    learn: s.learn ? { w: 1, h: 2, to: "/study", body: () => <LearnTile l={s.learn!} /> } : undefined,
    study: s.study ? { w: 1, h: 2, to: s.study.url, body: (r) => <CardsTile s={s.study!} room={r} /> } : undefined,
    trip: s.trip ? { w: 1, h: rows(66 + Math.min(2, s.trip.next.length) * 42 + (s.trip.packing_total ? 40 : 0)), full: !!(s.trip.next.length || s.trip.packing_total), to: s.trip.url, body: (r) => <TripTile t={s.trip!} room={r} /> } : undefined,
    maps: s.maps ? { w: 1, h: rows((s.maps.next ? 84 : 0) + ((s.maps.arriving?.length ?? 0) + (s.maps.parked ? 1 : 0)) * 46), full: true, to: "/maps", body: (r) => <MapsTile m={s.maps!} room={r} /> } : undefined,
    porch: s.porch ? { w: 1, h: rows(s.porch.birthdays.length * 50 + (s.porch.new_posts ? 90 : 0)), full: true, to: s.porch.url, body: (r) => <PorchTile p={s.porch!} room={r} /> } : undefined,
    people: s.people ? { w: 1, h: listRows(Math.min(5, s.people.dates.length + s.people.catchup.length), 46), full: true, to: s.people.url, body: (r) => <PeopleTile p={s.people!} today={data.date} room={r} /> } : undefined,
    journal: s.journal ? { w: 1, h: 2, to: s.journal.url, body: (r) => <JournalTile j={s.journal!} room={r} /> } : undefined,
    coming: rest.length + bookings.length > 0 ? { w: 1, h: listRows(Math.min(5, rest.length), 46, bookings.length * 56), full: true, body: (r) => <ComingTile coming={rest} bookings={bookings} today={data.date} room={r} /> } : undefined,
    work: s.work ? { w: 1, h: listRows(Math.min(5, s.work.cards.length + s.work.shifts.length + (s.work.upcoming?.length ?? 0)), 46), full: true, to: s.work.url, body: (r) => <WorkTile work={s.work!} today={data.date} room={r} /> } : undefined,
    forms: s.forms ? { w: 1, h: listRows(Math.min(5, s.forms.forms.length + s.forms.closing.length + (s.forms.to_mark?.length ?? 0))), full: true, to: s.forms.url, body: (r) => <FormsTile f={s.forms!} room={r} /> } : undefined,
    passwords: s.passwords ? { w: 1, h: 2, to: "/passwords", body: () => <PasswordsTile p={s.passwords!} /> } : undefined,
    automations: s.automations ? { w: 1, h: listRows(Math.min(4, s.automations.next.length), 46), full: true, to: s.automations.url, body: (r) => <AutomationsTile a={s.automations!} room={r} /> } : undefined,
    photos: s.photos ? { w: 2, h: 2, full: true, to: s.photos.url, body: () => <PhotosTile p={s.photos!} year={photoYear} /> } : undefined,
    discover: data.discover.length ? { w: 1, h: listRows(Math.min(4, data.discover.length), 46), full: true, to: "/apps", body: (r) => <DiscoverTile apps={data.discover} room={r} /> } : undefined,
  };
}
