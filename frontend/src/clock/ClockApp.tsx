/**
 * The Clock (``/clock``): one living face, your timers and alarms under it
 * (beside it, where there's room), and one box to type either into.
 *
 *   /clock             the face, timers and alarms
 *   /clock/stopwatch   the stopwatch
 *   /clock/world       the world clock
 *
 * The same as the Android app (``android/…/clock``), on the same data
 * (``backend/app/clock``).
 */
import { Plus, X, Mic } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { uses12h } from "@/calendar/dates";
import { PageHeader } from "@/components/shared/PageHeader";
import { useDictation } from "@/hooks/useDictation";
import { useOwnBar } from "@/components/frame/dockState";
import { Composer } from "@/components/shared/Composer";
import { IconButton } from "@/components/shared/IconButton";

import { Alarms } from "./Alarms";
import "./clock.css";
import { spread } from "./dial";
import { Face, TONES } from "./Face";
import { useClockLive } from "./live";
import { useMinute, useSecond } from "./now";
import { Head, off } from "./parts";
import { getReady } from "./sound";
import { MINUTE, nextAlarm, nextDay, nextRing, putAlarm, startTimer, sync, useClock, type Alarm } from "./store";
import { clockTime, timeWords } from "./times";
import { Quick, Timers } from "./Timers";
import { Watch } from "./Watch";
import { ahead, daysWords, length, read, whichDay, type Typed } from "./words";
import { World } from "./World";
import { useIsMobile } from "@/hooks/useIsMobile";
import { VoicePill } from "@/rtc/ui/VoicePill";

const NO_PHONE = "Alarms ring on your phone. Open the Clock in Promptly on your phone once, then set them here.";

export function ClockApp() {
  useClockLive();
  const { pathname } = useLocation();
  const [adding, setAdding] = useState(false);
  if (pathname.startsWith("/clock/stopwatch"))
    return (
      <Page part="stopwatch">
        <Watch />
      </Page>
    );
  if (pathname.startsWith("/clock/world"))
    return (
      <Page part="world" action={{ label: adding ? "Close the search" : "Add a city", icon: adding ? X : Plus, onClick: () => setAdding(!adding) }}>
        <World adding={adding} onAdded={() => setAdding(false)} />
      </Page>
    );
  return <Main />;
}

const PARTS = [
  { value: "clock", label: "Clock" },
  { value: "stopwatch", label: "Stopwatch" },
  { value: "world", label: "World" },
] as const;
type Part = (typeof PARTS)[number]["value"];

/** The top of the Clock, with its three parts. The button stays there on a phone too: the box is at the bottom. */
function Top({ part, action }: { part: Part; action?: { label: string; icon?: typeof Plus; onClick: () => void } }) {
  const navigate = useNavigate();
  const phone = useIsMobile();
  return (
    <>
      {phone && <VoicePill />}
      <PageHeader<Part>
        title="Clock"
        sections={[...PARTS]}
        section={part}
        onSection={(v) => navigate(v === "clock" ? "/clock" : `/clock/${v}`)}
        action={action && { ...action, stays: true }}
      />
    </>
  );
}

function Page({ part, action, children }: { part: Part; action?: Parameters<typeof Top>[0]["action"]; children: React.ReactNode }) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <Top part={part} action={action} />
      <div className="clock-body promptly-scroll min-h-0 flex-1 overflow-y-auto">{children}</div>
    </div>
  );
}

/** A repeating alarm typed with "tomorrow" is quiet today. */
function toAlarm(t: Extract<Typed, { kind: "alarm" }>, now: number): Pick<Alarm, "label" | "hour" | "minute" | "days" | "on" | "skip"> {
  const a = { label: t.name, hour: t.hour, minute: t.minute, days: t.days, on: true, skip: null };
  const today = new Date(now);
  const next = nextRing(a, now);
  const isToday = next !== null && new Date(next).toDateString() === today.toDateString();
  return t.tomorrow && isToday ? { ...a, skip: nextDay(a as unknown as Alarm, now) } : a;
}

function Main() {
  // On a phone the box to type in stands where the bar does: one box, not two.
  useOwnBar();
  const s = useClock();
  const timers = useMemo(() => s.timers.filter((t) => !s.hidden.includes(t.id)), [s.timers, s.hidden]);
  const ids = timers.map((t) => t.id).join();
  const tones = useMemo(() => spread(ids ? ids.split(",") : [], TONES.length), [ids]);
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const phone = s.phones.find((p) => p.id === s.alarms.at(-1)?.device) ?? s.phones[0];

  const start = (ms: number, name = "") => {
    getReady();
    setNote("");
    return startTimer(ms, name).id;
  };
  const alarm = (a: Pick<Alarm, "hour" | "minute"> & Partial<Alarm>) => {
    if (!phone) {
      setNote(s.heard ? NO_PHONE : "Promptly can't be reached, so your phone wouldn't hear about this alarm. Try again in a moment.");
      if (!s.heard) void sync();
      return null;
    }
    setNote("");
    return putAlarm({ ...a, device: phone.id, deviceName: phone.name });
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <Top part="clock" action={{ label: "New alarm", onClick: () => setOpen(alarm({ hour: 7, minute: 0 })) }} />
      <div className="clock-body promptly-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="clock-grid clock-page">
          <section className="clock-first" aria-label="The time">
            <Living timers={timers} tones={tones} onSet={(m) => start(m * MINUTE)} />
          </section>
          <section>
            {s.trouble && (
              <p role="status" className="mb-2 rounded-xl bg-[var(--surface-1)] px-4 py-3 text-[15px] text-[var(--text-muted)]">
                {s.trouble === "refused" ? "That change couldn't be saved. This is how it is on your other devices." : "Promptly can't be reached. Timers started here still ring here; your other devices hear about them when it's back."}
              </p>
            )}
            <Head>Timers</Head>
            <Timers timers={timers} tones={tones} />
            <Quick />
            <div className="h-4" />
            <Head>Alarms</Head>
            {s.alarms.length === 0 && note !== NO_PHONE && <p className="pb-3 text-[15px] text-[var(--text-muted)]">{s.heard && !phone ? NO_PHONE : "None yet. Type a time below, or press New alarm."}</p>}
            <Alarms alarms={s.alarms} open={open} onOpen={setOpen} />
          </section>
        </div>
      </div>
      <Ask
        hidden={open !== null}
        note={note}
        onNote={setNote}
        onSet={(t) => {
          if (t.kind === "timer") start(t.ms, t.name);
          else if (!alarm(toAlarm(t, Date.now()))) return false;
          return true;
        }}
      />
    </div>
  );
}

/** The face, the time in words, and where your people are. */
function Living({ timers, tones, onSet }: { timers: Parameters<typeof Face>[0]["timers"]; tones: Record<string, number>; onSet: (minutes: number) => string }) {
  const alarms = useClock((s) => s.alarms);
  const cities = useClock((s) => s.cities);
  const now = useMinute();
  const [wind, setWind] = useState<number | null>(null);
  const next = nextAlarm(alarms, now);
  const nextWords = next ? `Next alarm ${clockTime(next.at)}, ${ahead(next.at, now)}` : "No alarms on";
  return (
    <div className="flex flex-col items-center">
      <div className="clock-dial">
        <Face timers={timers} tones={tones} alarmAt={next?.at ?? null} says={`Clock, ${clockTime(now)}. ${nextWords}.`} onWind={setWind} onSet={onSet} />
      </div>
      <div className="pt-1 text-center" aria-live={wind === null ? "off" : "polite"}>
        <p className="text-[22px] font-semibold tabular-nums text-[var(--text)]">{wind === null ? clockTime(now) : wind ? length(wind * MINUTE) : "Nothing"}</p>
        <p className="text-[15px] text-[var(--text-muted)]">{wind === null ? nextWords : wind ? <RingsAt ms={wind * MINUTE} /> : "Let go to leave it"}</p>
      </div>
      <Link to="/clock/world" aria-label="World clock" className="mt-1 flex min-h-[48px] max-w-full items-center gap-6 rounded-2xl px-4 py-1.5 transition hover:bg-[var(--hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
        {cities.length === 0 && <span className="text-[15px] text-[var(--text-muted)]">Add a city</span>}
        {cities.slice(0, 3).map((c) => (
          <span key={c.zone + c.name} className="min-w-0 text-center">
            <span className="block whitespace-nowrap text-[16px] font-semibold tabular-nums text-[var(--text)]">{clockTime(now, c.zone)}</span>
            <span className="block truncate text-[15px] text-[var(--text-muted)]">{c.who || c.name}</span>
          </span>
        ))}
      </Link>
    </div>
  );
}

const RingsAt = ({ ms }: { ms: number }) => <>Rings at {clockTime(useSecond() + ms)}</>;

/** The one box. It says what it understood while you type, so there's nothing to guess at. */
function Ask({ hidden, note, onNote, onSet }: { hidden: boolean; note: string; onNote: (s: string) => void; onSet: (t: Typed) => boolean }) {
  const [text, setText] = useState("");
  const now = useSecond();
  const typed = useMemo(() => read(text, !uses12h()), [text]);
  let says = note;
  if (typed?.kind === "timer") says = `${typed.name || "Timer"}, ${length(typed.ms)}. Rings at ${clockTime(now + typed.ms)}.`;
  else if (typed) {
    const next = nextRing(toAlarm(typed, now), now);
    const day = typed.days.length ? daysWords(typed.days).replace(/^(Every|Week)/, (w) => w.toLowerCase()) : next ? whichDay(new Date(next), new Date(now)) : "";
    says = `${typed.name || "Alarm"}, ${timeWords(typed.hour, typed.minute)} ${day}.`;
  }
  // Said instead of typed: it lands in the box, where you see it before it is set.
  const mic = useDictation({ autoStop: true, onFinal: (said) => (setText(said.replace(/[.!]\s*$/, "").slice(0, 120)), onNote("")) });
  const listening = mic.status !== "idle";
  if (listening) says = mic.isRecording ? "Listening" : "Writing it down";
  else if (mic.error && !text) says = mic.error;
  const set = () => {
    if (!typed) return text.trim() && onNote("Say how long, like “eggs 7 min”, or a time, like “6:15 weekdays”.");
    if (onSet(typed)) onNote("");
    setText("");
  };
  return (
    <div className="clock-ask pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-[var(--bg)] from-[calc(100%-2rem)] to-transparent px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-6 transition duration-300 data-[hidden]:translate-y-6 data-[hidden]:opacity-0" data-hidden={hidden || undefined}>
      <div className="pointer-events-auto mx-auto max-w-[35rem]" {...off(hidden)}>
        <p role="status" className="px-5 pb-2 text-center text-[length:var(--t-read)] text-[var(--text)] empty:p-0">
          {says}
        </p>
        <Composer label="Set a timer or an alarm" placeholder="Eggs 7 min, or 6:15 weekdays" sendLabel="Set it" value={text} onChange={(v) => (setText(v.slice(0, 120)), note && onNote(""))} onSend={set} className="shadow-[var(--shadow-md)]"
          after={!text && mic.supported && <IconButton label={listening ? "That's it" : "Say it"} icon={Mic} active={listening} disabled={mic.status === "transcribing"} onClick={mic.toggle} />}
        />
      </div>
    </div>
  );
}
