import { ChevronLeft, ChevronRight, Plus, X } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Tick } from "@/components/shared/CheckRow";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Dialog } from "@/components/shared/Dialog";
import { TextInput } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { addDays, uid } from "@/items/ui/format";

import { tell, type Item } from "./edit";
import { MedForm } from "./MedForm";
import { adherence, doseIndex, FOOD_LABEL, isActiveOn, isAsNeededOn, isCurrent, limitWarnings, markDose, planChanges, removeDose, resumeMed, scheduleText, slotDose, slotsFor, stopMed, supply, type Slot } from "./meds";
import { Grow } from "./Grow";
import { unitOf } from "./Now";
import { ago, dayWords } from "./say";
import type { Medication } from "./types";
import { momentAt, nowISO, todayISO } from "./zone";

type Level = "all" | "some" | "none" | "open" | "off";
const DAYS = 30;

/** An as-needed dose, now or then; past what the plan says, it asks first. */
export async function takeOne(item: Item, m: Medication, at: string): Promise<boolean> {
  const over = limitWarnings(item.data, m, at);
  if (over.length && !(await confirm({ title: `Take ${m.name}?`, message: over.join(" "), confirmLabel: "Log it anyway", cancelLabel: "Don't log" }))) return false;
  const id = uid("d");
  item.update((d) => {
    if (!d.doses.some((x) => x.id === id)) markDose(d, m.id, at.slice(0, 10), null, "taken", at, id);
  });
  tell(`${m.name} taken`, () => item.update((d) => removeDose(d, id)));
  return true;
}

export function Medicines({ item, hit }: { item: Item; hit: string | null }) {
  const { data } = item;
  const today = todayISO();
  const [open, setOpen] = useState<string | null>(hit);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Medication | null>(null);
  const [filling, setFilling] = useState(false);
  const [showOld, setShowOld] = useState(false);
  const now = data.medications.filter((m) => isCurrent(m, today));
  const old = data.medications.filter((m) => !isCurrent(m, today));

  const strips = useMemo(() => {
    const index = doseIndex(data.doses);
    const mine = data.medications.filter((m) => isCurrent(m, today));
    const out = new Map<string, Level[]>(mine.map((m) => [m.id, []]));
    for (let i = DAYS - 1; i >= 0; i--) {
      const slots = slotsFor({ ...data, medications: mine }, addDays(today, -i), Date.now(), index);
      for (const m of mine) {
        const own = slots.filter((s) => s.med.id === m.id);
        const ok = own.filter((s) => s.state === "taken" || s.state === "late").length;
        const wait = own.some((s) => s.state === "due" || s.state === "upcoming");
        out.get(m.id)?.push(!own.length ? "off" : ok === own.length ? "all" : wait ? "open" : ok ? "some" : "none");
      }
    }
    return out;
  }, [data, today]);

  const stop = (m: Medication) => {
    const was = { active: m.active, end: m.end, stopped_at: m.stopped_at ?? null };
    const at = nowISO();
    item.update((d) => {
      const x = d.medications.find((y) => y.id === m.id);
      if (x) stopMed(x, at);
    });
    tell(`${m.name} stopped. What you took stays.`, () => item.update((d) => void Object.assign(d.medications.find((y) => y.id === m.id) ?? {}, was)));
  };
  const again = (m: Medication) => {
    const was = structuredClone(m);
    item.update((d) => {
      const x = d.medications.find((y) => y.id === m.id);
      if (x) resumeMed(x, today, d.doses);
    });
    tell(`Taking ${m.name} again`, () =>
      item.update((d) => {
        const i = d.medications.findIndex((y) => y.id === m.id);
        if (i >= 0) d.medications[i] = { ...structuredClone(was), remaining: d.medications[i].remaining };
      }),
    );
  };

  const row = (m: Medication) => {
    const on = open === m.id;
    const strip = strips.get(m.id);
    const needed = isAsNeededOn(m, today);
    const days = strip?.filter((l) => l !== "off" && l !== "open").length ?? 0;
    const full = strip?.filter((l) => l === "all").length ?? 0;
    const a = on && !needed ? adherence(data, DAYS, m.id) : null;
    const sup = supply(m);
    const next = planChanges(m).find((c) => c.from > today);
    const last = needed ? [...data.doses].reverse().find((d) => d.med_id === m.id && d.status !== "skipped") : null;
    const about = [m.purpose ? `For ${m.purpose.charAt(0).toLowerCase()}${m.purpose.slice(1)}` : m.kind === "supplement" ? "Supplement" : "", m.start ? `since ${dayWords(m.start, today)}` : ""].filter(Boolean).join(", ");
    return (
      <div key={m.id} className="he-m" data-open={on || undefined}>
        <button type="button" className="he-row !py-3.5" aria-expanded={on} onClick={() => setOpen(on ? null : m.id)}>
          <span className="he-t">
            <b>{m.name}</b>
            <span>{[slotDose(m, today, null), scheduleText(m, today)].filter(Boolean).join(", ")}</span>
            {needed ? <span>{last ? `Last taken ${dayWords(last.day, today)}${last.at ? ` at ${last.at.slice(11, 16)}` : ""}` : "Not taken yet"}</span> : about && <span>{about.charAt(0).toUpperCase() + about.slice(1)}</span>}
            {strip && !needed && days > 0 && (
              <span className="he-days" role="img" aria-label={`${full} of the last ${days} days`}>
                {strip.map((l, i) => (
                  <i key={i} data-l={l} />
                ))}
              </span>
            )}
          </span>
        </button>
        <Grow open={on}>
          <div className="he-body">
            <p>
              {[
                a?.due ? `${a.taken + a.late} of ${a.due} taken in the last ${DAYS} days${a.skipped ? `, ${a.skipped} skipped` : ""}.` : "",
                sup && m.remaining !== null ? `${m.remaining} ${unitOf(m.form, m.remaining)} left${sup.daysLeft !== null ? `, until about ${dayWords(sup.runsOut ?? today, today)}` : ""}.` : "",
                FOOD_LABEL[m.with_food] ? `${FOOD_LABEL[m.with_food]}.` : "",
                next ? `From ${dayWords(next.from, today)}: ${next.plan.stopped ? "not taken" : next.plan.dose || "another plan"}.` : "",
                needed && about ? `${about.charAt(0).toUpperCase() + about.slice(1)}.` : "",
                m.prescriber ? `From ${m.prescriber}.` : "",
                m.instructions,
              ]
                .filter(Boolean)
                .join(" ") || "Nothing more is written down about it."}
            </p>
            {item.canEdit && (
              <div className="mt-3 flex flex-wrap gap-2">
                {needed && isCurrent(m, today) && <Button onClick={() => void takeOne(item, m, nowISO())}>Took one now</Button>}
                <Button onClick={() => setEditing(m)}>Change</Button>
                {isCurrent(m, today) ? <Button onClick={() => stop(m)}>Stop taking it</Button> : <Button onClick={() => again(m)}>Take it again</Button>}
              </div>
            )}
          </div>
        </Grow>
      </div>
    );
  };

  return (
    <>
      <h2 className="he-title">Medicines</h2>
      <p className="he-sub">{now.length ? "The last 30 days. A gap is a day without a tick." : "What you take, when, and a reminder for each."}</p>
      {now.length > 0 && <div className="ui-list">{now.map(row)}</div>}
      <div className="mt-4 flex flex-wrap gap-2">
        {item.canEdit && (
          <Button leftIcon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)}>
            Add a medicine
          </Button>
        )}
        {data.medications.length > 0 && <Button onClick={() => setFilling(true)}>Another day</Button>}
      </div>
      {old.length > 0 && (
        <>
          <button type="button" className="he-more" aria-expanded={showOld} onClick={() => setShowOld(!showOld)}>
            {showOld ? "Hide the ones you stopped" : `${old.length === 1 ? "One" : old.length} you stopped`}
          </button>
          <Grow open={showOld}>
            <div className="ui-list">{old.map(row)}</div>
          </Grow>
        </>
      )}
      <MedForm item={item} open={adding} editing={editing} onClose={() => (setAdding(false), setEditing(null))} />
      <Dialog open={filling} onClose={() => setFilling(false)} title="Another day" description="Fill in what you took, or when.">
        <DayOfDoses item={item} />
      </Dialog>
    </>
  );
}

/** One day's doses, the ones already ticked too: put right what was forgotten. */
function DayOfDoses({ item }: { item: Item }) {
  const { data } = item;
  const today = todayISO();
  const [day, setDay] = useState(addDays(today, -1));
  const slots = useMemo(() => slotsFor(data, day), [data, day]);
  const needed = data.medications.filter((m) => isActiveOn(m, day) && isAsNeededOn(m, day));
  const extra = data.doses.filter((d) => d.day === day && d.slot === null && d.status !== "skipped");

  const mark = (s: Slot, status: "taken" | "skipped" | null, at = day === today ? nowISO() : momentAt(day, s.time)) => {
    const id = uid("d");
    item.update((d) => markDose(d, s.med.id, s.day, s.time, status, at, id));
  };
  const words = (s: Slot) => (s.state === "taken" ? "Taken" : s.state === "late" ? "Taken later" : s.state === "skipped" ? "Skipped" : s.state === "missed" ? "Not ticked" : s.state === "due" ? "Now" : "Later");
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-1">
        <IconButton label="The day before" icon={ChevronLeft} onClick={() => setDay(addDays(day, -1))} />
        <TextInput type="date" aria-label="Day" className="flex-1 text-center" value={day} max={today} onChange={(e) => e.target.value.length === 10 && e.target.value <= today && setDay(e.target.value)} />
        <IconButton label="The day after" icon={ChevronRight} disabled={day >= today} onClick={() => setDay(addDays(day, 1))} />
      </div>
      <p className="text-center text-sm text-[var(--text-muted)]">{ago(day, today)}</p>
      {slots.length > 0 && (
        <div className="ui-list">
          {slots.map((s) => {
            const done = s.state === "taken" || s.state === "late";
            return (
              <div key={`${s.med.id} ${s.time}`} className="he-row">
                <span className="he-t">
                  <b>{s.med.name}</b>
                  <span>{[s.time, s.dose, words(s)].filter(Boolean).join(", ")}</span>
                </span>
                {done && s.record?.at && item.canEdit && (
                  <TextInput
                    type="time"
                    aria-label={`When you took ${s.med.name}`}
                    className="!w-[7.2rem]"
                    value={s.record.at.slice(11, 16)}
                    onChange={(e) => {
                      if (!e.target.value) return;
                      const at = momentAt(day, e.target.value);
                      if (new Date(at).getTime() > Date.now() + 60_000) return;
                      item.update((d) => {
                        const x = d.doses.find((y) => y.id === s.record?.id);
                        if (x) Object.assign(x, { at, status: new Date(at).getTime() - new Date(momentAt(day, s.time)).getTime() > 3_600_000 ? "late" : "taken" });
                      });
                    }}
                  />
                )}
                {item.canEdit && (
                  <>
                    {!done && (
                      <button type="button" className="he-skip" aria-pressed={s.state === "skipped"} onClick={() => mark(s, s.state === "skipped" ? null : "skipped")}>
                        {s.state === "skipped" ? "Not skipped" : "Skip"}
                      </button>
                    )}
                    <button type="button" role="checkbox" aria-checked={done} aria-label={`${s.med.name} at ${s.time} taken`} className="he-take" onClick={() => mark(s, done ? null : "taken")}>
                      <Tick done={done} size={30} />
                    </button>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      {(extra.length > 0 || needed.length > 0) && (
        <div className="ui-list">
          {extra.map((d) => (
            <div key={d.id} className="he-row">
              <span className="he-t">
                <b>{data.medications.find((m) => m.id === d.med_id)?.name ?? "A medicine"}</b>
                <span>{d.at ? `Taken at ${d.at.slice(11, 16)}` : "Taken"}</span>
              </span>
              {item.canEdit && <IconButton label="Take this one out" icon={X} onClick={() => item.update((x) => removeDose(x, d.id))} />}
            </div>
          ))}
          {item.canEdit && needed.map((m) => <NeededRow key={m.id} item={item} m={m} day={day} />)}
        </div>
      )}
      {!slots.length && !extra.length && !needed.length && <p className="py-4 text-center text-[15px] text-[var(--text-muted)]">Nothing to take that day.</p>}
    </div>
  );
}

function NeededRow({ item, m, day }: { item: Item; m: Medication; day: string }) {
  const [time, setTime] = useState(() => nowISO().slice(11, 16));
  const at = momentAt(day, time || "12:00");
  return (
    <div className="he-row">
      <span className="he-t">
        <b>{m.name}</b>
        <span>If needed</span>
      </span>
      <TextInput type="time" aria-label={`When you took ${m.name}`} className="!w-[7.2rem]" value={time} onChange={(e) => setTime(e.target.value)} />
      <Button disabled={!time || new Date(at).getTime() > Date.now() + 60_000} onClick={() => void takeOne(item, m, at)}>
        Took it
      </Button>
    </div>
  );
}
