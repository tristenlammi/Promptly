import { X } from "lucide-react";
import type { CSSProperties } from "react";

import { Field, Select, TextArea, TextInput } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { Segmented } from "@/components/shared/Segmented";
import { Button } from "@/components/shared/Button";
import { Stepper } from "@/items/ui";
import { cn } from "@/utils/cn";

import { WEEKDAY_NAMES } from "./engine";
import { PICTURES, pictureOf } from "./pictures";
import type { Habit, HabitType, ScheduleKind } from "./types";
import { COLOURS, TIMES } from "./util";

const TYPES: { value: HabitType; label: string }[] = [
  { value: "yes_no", label: "Done or not" },
  { value: "count", label: "How many" },
  { value: "duration", label: "Minutes" },
  { value: "avoid", label: "Giving up" },
];

const KINDS: { value: ScheduleKind; label: string }[] = [
  { value: "daily", label: "Every day" },
  { value: "weekdays", label: "On some days" },
  { value: "per_week", label: "Times a week" },
  { value: "per_month", label: "Times a month" },
  { value: "every_n_days", label: "Every few days" },
];

/** Every field of a habit, for the ones who want to change more than its one
 *  line says. It writes into ``h`` as you go; the sheet around it saves. */
export function HabitForm({ h, set, areas, name = true }: { h: Habit; set: (patch: Partial<Habit>) => void; areas: string[]; name?: boolean }) {
  const s = h.schedule;
  const sized = h.type === "count" || h.type === "duration";
  const weekend = h.day_targets?.["5"];
  return (
    <div className="flex flex-col gap-4">
      {name && (
        <Field label="Name">
          <TextInput value={h.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />
        </Field>
      )}

      <div className="flex flex-col gap-1.5">
        <span className="ui-small font-medium">What counts</span>
        <Segmented label="What counts" value={h.type} options={TYPES} className="w-full" onChange={(type) => set({ type, target: type === "duration" ? Math.max(5, h.type === "duration" ? h.target : 10) : type === "count" ? Math.max(2, h.type === "count" ? h.target : 2) : 1, day_targets: {} })} />
        {h.type === "avoid" && <p className="ui-small">A day counts when you've ticked it.</p>}
        {sized && (
          <div className="mt-1 grid grid-cols-2 gap-2">
            <Stepper label={h.type === "duration" ? "Minutes a day" : "A day"} value={h.target} min={1} step={h.type === "duration" ? 5 : 1} onChange={(target) => set({ target, day_targets: weekend && weekend >= target ? {} : h.day_targets })} />
            {h.type === "count" && (
              <Field label="Of what">
                <TextInput value={h.unit} placeholder="glasses, pages" maxLength={24} onChange={(e) => set({ unit: e.target.value })} />
              </Field>
            )}
            {(weekend || h.type === "duration") && s.kind === "daily" && (
              <Stepper label="At weekends" value={weekend ?? h.target} min={1} step={h.type === "duration" ? 5 : 1} onChange={(v) => set({ day_targets: v === h.target ? {} : { "5": v, "6": v } })} />
            )}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <Field label="How often">
          <Select value={s.kind} onChange={(e) => set({ schedule: { ...s, kind: e.target.value as ScheduleKind, days: e.target.value === "weekdays" && !s.days.length ? [0, 1, 2, 3, 4] : s.days } })}>
            {KINDS.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </Select>
        </Field>
        {s.kind === "weekdays" && (
          <div className="grid grid-cols-7 gap-1">
            {WEEKDAY_NAMES.map((d, i) => {
              const on = s.days.includes(i);
              return (
                <button
                  key={d}
                  type="button"
                  aria-label={d}
                  aria-pressed={on}
                  onClick={() => {
                    const days = on ? s.days.filter((x) => x !== i) : [...s.days, i].sort();
                    if (days.length) set({ schedule: { ...s, days } });
                  }}
                  className={cn("h-11 rounded-[var(--r-btn)] text-sm transition", on ? "bg-[var(--active)] font-semibold text-[var(--text)]" : "text-[var(--text-muted)] hover:bg-[var(--hover)]")}
                >
                  {d.slice(0, 2)}
                </button>
              );
            })}
          </div>
        )}
        {(s.kind === "per_week" || s.kind === "per_month") && <Stepper ariaLabel="How many times" value={s.times} min={1} max={s.kind === "per_week" ? 7 : 31} unit={s.kind === "per_week" ? "a week" : "a month"} onChange={(times) => set({ schedule: { ...s, times } })} />}
        {s.kind === "every_n_days" && <Stepper ariaLabel="Every how many days" value={s.every} min={2} max={365} unit="days" onChange={(every) => set({ schedule: { ...s, every } })} />}
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="ui-small font-medium">Part of the day</span>
        <Segmented label="Part of the day" value={h.time_of_day} options={TIMES.map((t) => ({ value: t.id, label: t.label }))} className="w-full" onChange={(time_of_day) => set({ time_of_day })} />
      </div>

      <Field label="What it comes after" hint="Easier to keep when it hangs on something you do anyway">
        <TextInput value={h.intention} placeholder="After I've brushed my teeth" maxLength={300} onChange={(e) => set({ intention: e.target.value })} />
      </Field>

      <div className="flex flex-col gap-1.5">
        <span className="ui-small font-medium">Picture</span>
        <div className="hb-pics" role="group" aria-label="Picture">
          {Object.entries(PICTURES).map(([id, Icon]) => (
            <button key={id} type="button" aria-label={id.replace(/-/g, " ")} aria-pressed={pictureOf(h) === id} onClick={() => set({ icon: id })}>
              <Icon className="h-5 w-5" strokeWidth={1.75} aria-hidden />
            </button>
          ))}
        </div>
        <div className="flex flex-wrap" role="group" aria-label="Colour">
          {[...new Set([...COLOURS, h.color])].map((c, i) => (
            <button key={c} type="button" aria-label={`Colour ${i + 1}`} aria-pressed={c === h.color} onClick={() => set({ color: c })} className="hb-dot hc-tint" style={{ "--hc-own": c } as CSSProperties} />
          ))}
        </div>
      </div>

      <Field label="Part of life">
        <Select value={h.area} onChange={(e) => set({ area: e.target.value })}>
          <option value="">None</option>
          {[...new Set([...areas, ...(h.area ? [h.area] : [])])].map((a) => (
            <option key={a}>{a}</option>
          ))}
        </Select>
      </Field>
      {(h.why || h.identity) && (
        <Field label="Why">
          <TextArea value={h.why || h.identity} maxLength={h.why ? 1000 : 200} onChange={(e) => set(h.why ? { why: e.target.value } : { identity: e.target.value })} />
        </Field>
      )}
      <Field label="Notes">
        <TextArea value={h.notes} maxLength={2000} rows={2} onChange={(e) => set({ notes: e.target.value })} />
      </Field>
    </div>
  );
}

/** The times it reminds you, each to change or take off. */
export function Reminders({ times, onChange }: { times: string[]; onChange: (times: string[]) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {times.map((t, i) => (
        <span key={i} className="flex items-center">
          <TextInput type="time" aria-label="Remind me at" value={t} className="!w-32" onChange={(e) => e.target.value && onChange([...new Set(times.map((x, k) => (k === i ? e.target.value : x)))].sort())} />
          {times.length > 1 && <IconButton label="Take this time off" icon={X} onClick={() => onChange(times.filter((_, k) => k !== i))} />}
        </span>
      ))}
      {times.length < 6 && (
        <Button variant="ghost" size="sm" onClick={() => onChange([...new Set([...times, ["08:00", "12:30", "18:00", "21:00", "07:00", "15:00", "20:00"].find((x) => !times.includes(x)) ?? "10:00"])].sort())}>
          Another time
        </Button>
      )}
    </div>
  );
}
