import { X } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { DraftInput } from "@/components/shared/DraftInput";
import { EmptyState } from "@/components/shared/EmptyState";
import { Field, Select, TextInput } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { ListRow } from "@/components/shared/ListRow";
import { Toggle } from "@/components/shared/Toggle";
import { parseDay } from "@/items/ui";
import type { ItemHandle } from "@/items/useItem";

import { dn, ds, hits, sayHits, WEEKDAY_NAMES } from "./engine";
import { Picture } from "./pictures";
import { sayIt } from "./press";
import type { Habit, HabitSettings, HabitsData } from "./types";
import type { HabitTools } from "./useHabits";

type Item = ItemHandle<HabitsData>;

function Line({ title, detail, children }: { title: string; detail?: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-14 items-center justify-between gap-4 py-2">
      <span className="min-w-0 text-[15px] leading-snug text-[var(--text)]">
        {title}
        {detail && <span className="ui-small block">{detail}</span>}
      </span>
      <span className="shrink-0">{children}</span>
    </div>
  );
}

export function SettingsSheet({ open, onClose, item }: { open: boolean; onClose: () => void; item: Item }) {
  const s = item.data.settings;
  const set = (patch: Partial<HabitSettings>) => item.update((d) => void Object.assign(d.settings, patch));
  const [area, setArea] = useState("");
  const addArea = () => {
    const a = area.trim();
    if (a && !s.areas.includes(a)) set({ areas: [...s.areas, a] });
    setArea("");
  };
  return (
    <Dialog open={open} onClose={onClose} title="Settings" widthClass="max-w-[460px]">
      <div className="flex flex-col divide-y divide-[var(--line)]">
        <Line title="My day ends at" detail="A tick before then still counts for the evening">
          <Select aria-label="My day ends at" value={s.day_ends_at} onChange={(e) => set({ day_ends_at: Number(e.target.value) })}>
            <option value={0}>Midnight</option>
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>{`${n} am`}</option>
            ))}
          </Select>
        </Line>
        <Line title="My week starts on">
          <Select aria-label="My week starts on" value={s.week_start} onChange={(e) => set({ week_start: Number(e.target.value) })}>
            {[0, 5, 6].map((n) => (
              <option key={n} value={n}>
                {WEEKDAY_NAMES[n]}
              </option>
            ))}
          </Select>
        </Line>
        <Line title="Reminders" detail="Each habit has its own times">
          <Toggle label="Reminders" checked={s.reminders_on} onChange={(reminders_on) => set({ reminders_on })} />
        </Line>
        <Line title="What's left, in the evening" detail="One line, only when something is">
          <span className="flex items-center gap-2">
            {s.evening_summary && <TextInput type="time" aria-label="What's left, at" className="!w-32" value={s.evening_time} onChange={(e) => e.target.value && set({ evening_time: e.target.value })} />}
            <Toggle label="What's left, in the evening" checked={s.evening_summary} onChange={(evening_summary) => set({ evening_summary })} />
          </span>
        </Line>
        <Line title="One small idea a week" detail="Only when a habit keeps slipping">
          <span className="flex items-center gap-2">
            {s.review_reminder && (
              <Select aria-label="The idea comes on" value={s.review_weekday} onChange={(e) => set({ review_weekday: Number(e.target.value) })}>
                {WEEKDAY_NAMES.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </Select>
            )}
            <Toggle label="One small idea a week" checked={s.review_reminder} onChange={(review_reminder) => set({ review_reminder })} />
          </span>
        </Line>
        <Line title="A small wave when everything's done">
          <Toggle label="A small wave when everything's done" checked={s.celebrate} onChange={(celebrate) => set({ celebrate })} />
        </Line>
        <div className="flex flex-col gap-2 py-3">
          <span className="text-[15px] text-[var(--text)]">Parts of life</span>
          {s.areas.map((a, i) => (
            <span key={a} className="flex items-center gap-1">
              <DraftInput
                className="ui-field"
                aria-label={`Name of ${a}`}
                value={a}
                maxLength={40}
                onCommit={(next: string) => {
                  const to = next.trim();
                  if (!to || to === a || s.areas.includes(to)) return;
                  item.update((d) => {
                    d.settings.areas = d.settings.areas.map((x) => (x === a ? to : x));
                    for (const h of d.habits) if (h.area === a) h.area = to;
                  });
                }}
              />
              <IconButton
                label={`Take ${a} off`}
                icon={X}
                onClick={() => {
                  const had = item.data.habits.filter((h) => h.area === a).map((h) => h.id);
                  item.update((d) => {
                    d.settings.areas = d.settings.areas.filter((x) => x !== a);
                    for (const h of d.habits) if (h.area === a) h.area = "";
                  });
                  sayIt(`${a} is gone`, () =>
                    item.update((d) => {
                      if (!d.settings.areas.includes(a)) d.settings.areas.splice(i, 0, a);
                      for (const h of d.habits) if (had.includes(h.id) && !h.area) h.area = a;
                    }),
                  );
                }}
              />
            </span>
          ))}
          {s.areas.length < 20 && (
            <TextInput
              value={area}
              placeholder="Another one"
              aria-label="Another part of life"
              maxLength={40}
              onChange={(e) => setArea(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") addArea();
              }}
              onBlur={addArea}
            />
          )}
        </div>
      </div>
    </Dialog>
  );
}

/** Away or ill: nothing counts against them until then. One habit, or all of them. */
export function RestSheet({ open, onClose, habit, today, tools }: { open: boolean; onClose: () => void; habit?: Habit | null; today: string; tools: HabitTools }) {
  const [until, setUntil] = useState(today);
  useEffect(() => {
    if (open) setUntil(ds(dn(today) + 1));
  }, [open, today]);
  const day = parseDay(until || today);
  const name = habit ? habit.name : "Everything";
  const last = day.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={habit ? `Rest ${habit.name}` : "Rest everything"}
      description="Resting days never count against you."
      widthClass="max-w-[400px]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!until || until < today}
            onClick={() => {
              onClose();
              void tools.act("skip_habit", { ...(habit ? { habits: [habit.id] } : {}), day: today, until }, `${name} ${habit ? "is resting" : "rests"} until ${last}`);
            }}
          >
            Rest
          </Button>
        </>
      }
    >
      <Field label="Up to and including">
        <TextInput type="date" value={until} min={today} max={ds(dn(today) + 365)} onChange={(e) => setUntil(e.target.value)} />
      </Field>
    </Dialog>
  );
}

/** The ones that were stopped: their days are kept, and they can come back. */
export function StoppedSheet({ open, onClose, item, today }: { open: boolean; onClose: () => void; item: Item; today: string }) {
  const stopped = item.data.habits.filter((h) => h.archived);
  return (
    <Dialog open={open} onClose={onClose} title="Stopped habits" widthClass="max-w-[460px]">
      {!stopped.length ? (
        <EmptyState compact title="None stopped" />
      ) : (
        <div className="flex flex-col">
          {stopped.map((h) => {
            const last = h.logs.reduce((m, l) => (l.day > m ? l.day : m), "");
            const end = h.end_date || last || today;
            return (
              <ListRow
                key={h.id}
                leading={
                  <span className="[&_svg]:h-5 [&_svg]:w-5">
                    <Picture of={h} />
                  </span>
                }
                title={h.name}
                subtitle={hits(h, dn(end)).of ? `${sayHits(h, dn(end))}, up to ${parseDay(end).toLocaleDateString([], { day: "numeric", month: "long" })}` : `${h.logs.length} days kept`}
                action={
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      item.update((d) => {
                        const x = d.habits.find((y) => y.id === h.id);
                        if (x) [x.archived, x.end_date] = [false, null];
                      });
                      sayIt(`${h.name} is back`, () =>
                        item.update((d) => {
                          const x = d.habits.find((y) => y.id === h.id);
                          if (x) [x.archived, x.end_date] = [true, h.end_date ?? null];
                        }),
                      );
                    }}
                  >
                    Bring back
                  </Button>
                }
              />
            );
          })}
        </div>
      )}
    </Dialog>
  );
}

/** What was written in the weekly reviews, to read. */
export function ReviewsSheet({ open, onClose, item }: { open: boolean; onClose: () => void; item: Item }) {
  const list = [...item.data.reviews].sort((a, b) => (a.week < b.week ? 1 : -1));
  return (
    <Dialog open={open} onClose={onClose} title="Weekly reviews" description="What you wrote, to read back." widthClass="max-w-[560px]">
      <div className="hb-old flex flex-col gap-6">
        {list.map((r) => (
          <article key={r.week} className="flex flex-col gap-2 text-[15px] text-[var(--text)]">
            <h3 className="font-semibold">Week of {parseDay(r.week).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" })}</h3>
            {(
              [
                ["What went well", r.wins],
                ["What was hard", r.misses],
                ["Next week", r.focus],
                ["Notes", r.notes],
                ["From Promptly", r.insights],
              ] as const
            )
              .filter(([, t]) => t.trim())
              .map(([name, t]) => (
                <div key={name}>
                  <span className="ui-small">{name}</span>
                  <p>{t}</p>
                </div>
              ))}
          </article>
        ))}
      </div>
    </Dialog>
  );
}
