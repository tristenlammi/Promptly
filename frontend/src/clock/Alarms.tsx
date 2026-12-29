import { Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { apiClient } from "@/api/client";
import { uses12h } from "@/calendar/dates";
import { cn } from "@/utils/cn";
import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { Toggle } from "@/components/shared/Toggle";

import { useMinute } from "./now";
import { Choice, Coming, Fold, NameBox } from "./parts";
import { quiet, soundOf, SOUNDS, tryOut } from "./sound";
import { changeAlarm, keyDate, nextDay, nextRing, removeAlarm, turnAlarm, useClock, type Alarm, type Named } from "./store";
import { parts } from "./times";
import { ahead, cap, dayName, daysWords, EVERY_DAY, whichDay, type Day } from "./words";

const DAY = 86_400_000;

/** What an alarm row says under its time. */
function says(a: Alarm, now: number): string {
  const next = nextRing(a, now);
  const skips = a.on && a.skip && keyDate(a.skip).getTime() > now - DAY / 2;
  const rings = next === null || (a.days.length === 1 && next - now > DAY) ? "" : ahead(next, now);
  const days = !a.days.length && a.on ? "" : daysWords(a.days);
  return cap([a.label, days, skips ? `not ${whichDay(keyDate(a.skip!), new Date(now))}` : rings].filter(Boolean).join(", "));
}

export function Alarms({ alarms, open, onOpen }: { alarms: Alarm[]; open: string | null; onOpen: (id: string | null) => void }) {
  const phones = useClock((s) => s.phones);
  const now = useMinute();
  // In order of time, but the one you're changing doesn't run off while you turn it.
  const order = useRef<string[]>([]);
  if (!open || alarms.some((a) => !order.current.includes(a.id))) order.current = alarms.map((a) => a.id);
  const rows = [...alarms].sort((a, b) => order.current.indexOf(a.id) - order.current.indexOf(b.id));
  return (
    <Coming
      items={rows}
      id={(a) => a.id}
      row={(a) => {
        const [time, half] = parts(a.hour, a.minute);
        return (
          <div className="border-t border-[var(--border)]">
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-expanded={open === a.id}
                onClick={() => onOpen(open === a.id ? null : a.id)}
                className={cn("min-h-[76px] min-w-0 flex-1 rounded-xl py-2 text-left transition-opacity duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]", !a.on && "opacity-55")}
              >
                <span className="flex items-baseline gap-1.5">
                  <span className="clock-num text-[31px] leading-tight text-[var(--text)]">{time}</span>
                  <span className="text-[15px] text-[var(--text-muted)]">{half}</span>
                </span>
                <span className="block text-[15px] text-[var(--text-muted)] [overflow-wrap:anywhere]">{says(a, now)}</span>
                {phones.length > 1 && <span className="block text-[13px] text-[var(--text-muted)]">Rings on {a.deviceName || "your phone"}</span>}
              </button>
              <Toggle checked={a.on} label={`${a.label || "Alarm"}, ${time} ${half}`.trim()} onChange={(on) => turnAlarm(a.id, on)} />
            </div>
            <Fold open={open === a.id}>
              <Editor a={a} now={now} phones={phones} onDone={() => onOpen(null)} />
            </Fold>
          </div>
        );
      }}
    />
  );
}

/** Changing an alarm, right under it. What you change is set at once: there's nothing to lose by leaving. */
function Editor({ a, now, phones, onDone }: { a: Alarm; now: number; phones: Named[]; onDone: () => void }) {
  const [routines, setRoutines] = useState<(Named & { home?: string })[] | null>(null);
  const load = () => {
    apiClient.get<{ routines: (Named & { home?: string })[] }>("/clock/routines").then((r) => setRoutines(r.data.routines), () => setRoutines([]));
  };
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Once it has unfolded: all of it above the box at the bottom.
    const t = setTimeout(() => box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 320);
    return () => clearTimeout(t);
  }, []);
  const next = a.on && a.days.length > 0 ? nextDay(a, now) : null;
  const skipping = !!a.skip && a.skip === next;
  return (
    <div ref={box} className="flex scroll-mb-32 flex-col gap-3 pb-5">
      <TimeBox hour={a.hour} minute={a.minute} onChange={(hour, minute) => changeAlarm(a.id, { hour, minute, on: true, skip: null })} />
      <div className="mx-auto flex w-full max-w-[24rem] justify-between" role="group" aria-label="Days it repeats">
        {week().map((d) => {
          const on = a.days.includes(d);
          return (
            <button
              key={d}
              type="button"
              aria-pressed={on}
              aria-label={dayName(d, "long")}
              onClick={() => changeAlarm(a.id, { days: (on ? a.days.filter((x) => x !== d) : [...a.days, d]).sort(), on: true, skip: null })}
              className={cn("h-11 w-11 rounded-full text-[15px] font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]", on ? "bg-[var(--text)] text-[var(--bg)]" : "text-[var(--text-muted)] hover:bg-[var(--hover)]")}
            >
              {dayName(d, "narrow")}
            </button>
          );
        })}
      </div>
      {next && (
        <Button onClick={() => changeAlarm(a.id, { skip: skipping ? null : next })}>
          {skipping ? `Ring ${whichDay(keyDate(next), new Date(now))} after all` : `Skip it ${whichDay(keyDate(next), new Date(now))}`}
        </Button>
      )}
      <div>
        <Choice label="Sound" value={soundOf(a.sound).name} title="Sound" about="A tap plays it here. The alarm rings on your phone, at its alarm volume." all={SOUNDS.map((s) => ({ id: s.key, name: s.name }))} chosen={soundOf(a.sound).key} onClose={quiet} onPick={(s) => (tryOut(s.id), changeAlarm(a.id, { sound: s.id }))} />
        <Choice
          label="Start at home"
          value={a.routineName || "Nothing"}
          title="Start at home"
          about={routines === null ? "Looking for your routines…" : routines.length ? "Starts when the alarm rings. Routines that touch a door, a lock or a garage aren't here: an alarm never opens one." : "Routines you make in Promptly Home show here, except any that touch a door, a lock or a garage."}
          all={[{ id: "", name: "Nothing" }, ...(routines ?? [])]}
          chosen={a.routine}
          load={load}
          onPick={(r) => changeAlarm(a.id, { routine: r.id, routineName: r.id ? r.name : "" })}
        />
        {phones.length > 1 && (
          <Choice label="Rings on" value={a.deviceName || "Your phone"} title="Rings on" about="Phones where you've opened Promptly's Clock." all={phones} chosen={a.device} onPick={(p) => changeAlarm(a.id, { device: p.id, deviceName: p.name })} />
        )}
      </div>
      <div className="flex items-center gap-2">
        <NameBox value={a.label} label="Name" onChange={(label) => changeAlarm(a.id, { label })} />
        <IconButton label="Delete alarm" icon={Trash2} onClick={() => (onDone(), removeAlarm(a.id))} />
        <Button variant="primary" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

/** The week from the day it starts on where you live. */
function week(): Day[] {
  let first = 1;
  try {
    const l = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    first = (l.getWeekInfo?.() ?? l.weekInfo)?.firstDay ?? 1;
  } catch {
    /* Monday */
  }
  return EVERY_DAY.map((_d, i) => (((first - 1 + i) % 7) + 1) as Day);
}

/** Large numbers to type over, or turn with the arrow keys or the wheel. */
function TimeBox({ hour, minute, onChange }: { hour: number; minute: number; onChange: (hour: number, minute: number) => void }) {
  const as12 = uses12h();
  const pm = hour >= 12;
  const setHour = (h: number) => onChange(as12 ? (h % 12) + (pm ? 12 : 0) : h % 24, minute);
  return (
    <div className="mx-auto flex items-center rounded-2xl bg-[var(--surface-1)] px-3 py-1" role="group" aria-label="Time">
      <Digits label="Hour" value={as12 ? hour % 12 || 12 : hour} low={as12 ? 1 : 0} high={as12 ? 12 : 23} pad={!as12} onChange={setHour} />
      <span aria-hidden className="clock-num pb-1.5 text-[44px] leading-none text-[var(--text-muted)]">:</span>
      <Digits label="Minute" value={minute} low={0} high={59} pad onChange={(m) => onChange(hour, m)} />
      {as12 && (
        <button type="button" aria-label={pm ? "Afternoon. Change to morning" : "Morning. Change to afternoon"} onClick={() => onChange((hour + 12) % 24, minute)} className="ml-2 h-12 w-14 rounded-xl text-[19px] text-[var(--text)] transition hover:bg-[var(--hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
          {pm ? "pm" : "am"}
        </button>
      )}
    </div>
  );
}

function Digits({ label, value, low, high, pad, onChange }: { label: string; value: number; low: number; high: number; pad?: boolean; onChange: (n: number) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const by = (n: number) => {
    const size = high - low + 1;
    setTyped(null);
    onChange(((((value - low + n) % size) + size) % size) + low);
  };
  const turn = useRef(by);
  turn.current = by;
  useEffect(() => {
    // React's own wheel listener can't stop the page from scrolling along.
    const el = box.current;
    const wheel = (e: WheelEvent) => {
      if (document.activeElement !== el) return;
      e.preventDefault();
      turn.current(e.deltaY > 0 ? -1 : 1);
    };
    el?.addEventListener("wheel", wheel, { passive: false });
    return () => el?.removeEventListener("wheel", wheel);
  }, []);
  const keep = () => {
    const n = typed === null || typed === "" ? NaN : +typed;
    if (n >= low && n <= high && n !== value) onChange(n);
    setTyped(null);
  };
  return (
    <input
      ref={box}
      role="spinbutton"
      inputMode="numeric"
      autoComplete="off"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={low}
      aria-valuemax={high}
      value={typed ?? (pad ? String(value).padStart(2, "0") : String(value))}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setTyped(e.target.value.replace(/\D/g, "").slice(-2))}
      onBlur={keep}
      onKeyDown={(e) => {
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          by(e.key === "ArrowUp" ? 1 : -1);
        } else if (e.key === "Enter") e.currentTarget.blur();
      }}
      className="clock-num h-16 w-[4.6rem] rounded-xl bg-transparent text-center text-[44px] leading-none text-[var(--text)] outline-none transition focus:bg-[var(--hover-strong)]"
    />
  );
}
