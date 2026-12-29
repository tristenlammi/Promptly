import { Plus, X } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { Field, Select, TextInput } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { Segmented } from "@/components/shared/Segmented";
import { ToggleRow } from "@/components/shared/Toggle";

import { tell, type Item } from "./edit";
import { FormDialog, NumberInput, useFresh } from "./forms";
import { changePlan, newMedication, planChanges, planOn, scheduleText, WEEKDAYS } from "./meds";
import { unitOf } from "./Now";
import { dayWords } from "./say";
import type { Medication, MedForm as Form, Schedule } from "./types";
import { todayISO } from "./zone";

const FORMS: Form[] = ["tablet", "capsule", "liquid", "injection", "inhaler", "drops", "patch", "cream", "powder", "spray", "other"];

interface Plan {
  schedule: Schedule;
  dose: string;
  per_dose: number;
}
interface Later {
  from: string;
  dose: string;
  per_dose: number | null;
}

function tidy(s: Schedule): Schedule {
  const times = [...new Set(s.times)].sort();
  const own = Object.entries(s.slot_doses ?? {}).filter(([t, v]) => times.includes(t) && (v.dose.trim() || v.per_dose));
  return { ...s, times, weekdays: [...new Set(s.weekdays)].sort(), slot_doses: Object.fromEntries(own.map(([t, v]) => [t, { dose: v.dose.trim(), per_dose: v.per_dose }])), anchor: s.anchor ?? null };
}
const same = (a: Plan, b: Plan) => JSON.stringify({ ...a, schedule: tidy(a.schedule), dose: a.dose.trim() }) === JSON.stringify({ ...b, schedule: tidy(b.schedule), dose: b.dose.trim() });

/**
 * Add a medicine in three questions (name, amount, when), or change one. What
 * they take and when changes from a day on (today, unless they say another):
 * the days before keep the plan they had, so a dose that was taken never turns
 * into one that was missed. Only what they changed is written, over whatever is
 * there by then.
 */
export function MedForm({ item, open, editing, onClose }: { item: Item; open: boolean; editing?: Medication | null; onClose: () => void }) {
  const on = open || !!editing;
  const { n, held } = useFresh(on, editing);
  return n ? <Med key={n} open={on} item={item} editing={held} onClose={onClose} /> : null;
}

function Med({ open, item, editing, onClose }: { open: boolean; item: Item; editing?: Medication | null; onClose: () => void }) {
  const today = todayISO();
  const base = useMemo(() => (editing ? structuredClone(editing) : newMedication()), [editing]);
  const was = useMemo<Plan>(() => {
    const p = planOn(base, today);
    return { schedule: structuredClone(p.schedule), dose: p.dose, per_dose: p.per_dose };
  }, [base, today]);
  const [m, setM] = useState<Medication>(base);
  const [plan, setPlan] = useState<Plan>(was);
  const [from, setFrom] = useState(base.start && base.start > today ? base.start : today);
  const [later, setLater] = useState<Later[]>([]);
  const [uneven, setUneven] = useState(Object.keys(was.schedule.slot_doses ?? {}).length > 0);
  const [more, setMore] = useState(!!editing);

  const set = (patch: Partial<Medication>) => setM((c) => ({ ...c, ...patch }));
  const sch = plan.schedule;
  const setSch = (patch: Partial<Schedule>) => setPlan((c) => ({ ...c, schedule: { ...c.schedule, ...patch } }));
  const at = (t: string) => sch.slot_doses?.[t] ?? { dose: "", per_dose: null };
  const setAt = (t: string, patch: Partial<{ dose: string; per_dose: number | null }>) => setSch({ slot_doses: { ...(sch.slot_doses ?? {}), [t]: { ...at(t), ...patch } } });

  const changed = !same(plan, was);
  const twice = !editing && item.data.medications.some((x) => x.active && x.name.trim().toLowerCase() === m.name.trim().toLowerCase());
  const planned = editing ? planChanges(base).filter((c) => c.until === null || c.until >= today) : [];
  const replaced = planned.filter((c) => c.from > from);
  const laterOk = later.every((s) => s.from > (editing ? from : today) && (s.dose.trim() || s.per_dose));
  const ok =
    !!m.name.trim() &&
    !twice &&
    (sch.type === "as_needed" || sch.times.length > 0) &&
    (sch.type !== "days" || sch.weekdays.length > 0) &&
    (sch.type !== "interval" || !!(sch.anchor || m.start)) &&
    !(m.start && m.end && m.end < m.start) &&
    !(editing && changed && m.start && from < m.start) &&
    laterOk;

  const save = () => {
    const name = m.name.trim();
    const next: Plan = { schedule: tidy({ ...sch, anchor: sch.type === "interval" ? sch.anchor || m.start : sch.anchor }), dose: plan.dose.trim(), per_dose: plan.per_dose || 1 };
    const steps = [...later].sort((a, b) => (a.from < b.from ? -1 : 1));
    const step = (med: Medication) => {
      for (const s of steps) {
        const p = planOn(med, s.from);
        changePlan(med, s.from, { schedule: p.schedule, dose: s.dose.trim() || p.dose, per_dose: s.per_dose || p.per_dose });
      }
    };
    if (!editing) {
      const med: Medication = { ...m, name, ...next };
      step(med);
      item.update((d) => {
        if (!d.medications.some((x) => x.id === med.id)) d.medications.push(structuredClone(med));
      });
      tell(`${name} added`, () => item.update((d) => void (d.medications = d.medications.filter((x) => x.id !== med.id))));
      return;
    }
    const fields: (keyof Medication)[] = ["kind", "form", "with_food", "purpose", "prescriber", "instructions", "start", "end", "max_per_day", "min_hours_between", "remaining"];
    const mine = fields.filter((f) => JSON.stringify(m[f] ?? null) !== JSON.stringify(base[f] ?? null));
    item.update((d) => {
      const cur = d.medications.find((x) => x.id === base.id);
      if (!cur) return;
      if (name !== base.name) cur.name = name;
      for (const f of mine) (cur as unknown as Record<string, unknown>)[f] = m[f] ?? null;
      if (changed) changePlan(cur, from, next);
      step(cur);
    });
    tell(`${name} saved`, () =>
      item.update((d) => {
        const i = d.medications.findIndex((x) => x.id === base.id);
        // How many are left goes on counting from what was taken since.
        if (i >= 0) d.medications[i] = { ...structuredClone(base), remaining: mine.includes("remaining") ? base.remaining : d.medications[i].remaining };
      }),
    );
  };
  const remove = () => {
    const id = base.id;
    const doses = item.data.doses.filter((x) => x.med_id === id);
    item.update((d) => {
      d.medications = d.medications.filter((x) => x.id !== id);
      d.doses = d.doses.filter((x) => x.med_id !== id);
    });
    tell(`${base.name} and its history removed`, () =>
      item.update((d) => {
        if (d.medications.some((x) => x.id === id)) return;
        d.medications.push(structuredClone(base));
        d.doses.push(...structuredClone(doses));
        d.doses.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
      }),
    );
  };

  return (
    <FormDialog open={open} onClose={onClose} title={editing ? editing.name : "Add a medicine"} ready={ok} onSave={save} onRemove={editing ? remove : undefined} save={editing ? "Save" : "Add"}>
      <Field label="Name" error={twice ? "It's on your list already." : undefined}>
        <TextInput value={m.name} maxLength={120} placeholder="As it says on the box" onChange={(e) => set({ name: e.target.value })} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="How much">
          <TextInput value={plan.dose} maxLength={60} placeholder="500 mg" onChange={(e) => setPlan((p) => ({ ...p, dose: e.target.value }))} />
        </Field>
        <Field label="What it is">
          <Select value={m.form} onChange={(e) => set({ form: e.target.value as Form })}>
            {FORMS.map((f) => (
              <option key={f} value={f}>
                {f[0].toUpperCase() + f.slice(1)}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <div className="flex flex-col gap-3">
        <span className="ui-small font-medium">When</span>
        <Segmented
          label="When"
          value={sch.type}
          onChange={(type) => setSch({ type, anchor: type === "interval" ? (sch.anchor ?? m.start ?? today) : sch.anchor })}
          className="-mt-2 w-full"
          options={[
            { value: "daily", label: "Every day" },
            { value: "days", label: "Some days" },
            { value: "interval", label: "Now and then" },
            { value: "as_needed", label: "If needed" },
          ]}
        />
        {sch.type === "days" && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days">
            {WEEKDAYS.map((w, i) => (
              <Chip key={w} active={sch.weekdays.includes(i)} onClick={() => setSch({ weekdays: sch.weekdays.includes(i) ? sch.weekdays.filter((x) => x !== i) : [...sch.weekdays, i] })}>
                {w}
              </Chip>
            ))}
          </div>
        )}
        {sch.type === "interval" && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Every how many days">
              <NumberInput value={sch.every_days} onChange={(v) => setSch({ every_days: Math.max(1, Math.min(90, Math.round(v ?? 1))) })} />
            </Field>
            <Field label="Counting from">
              <TextInput type="date" value={sch.anchor ?? m.start ?? ""} onChange={(e) => setSch({ anchor: e.target.value || null })} />
            </Field>
          </div>
        )}
        {sch.type !== "as_needed" ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {sch.times.map((t, i) => (
                <span key={i} className="ui-field ui-fieldbox !w-auto !gap-0 !pr-0">
                  <input
                    type="time"
                    aria-label={`Time ${i + 1}`}
                    value={t}
                    onChange={(e) => {
                      const to = e.target.value;
                      if (!to) return;
                      const own = { ...(sch.slot_doses ?? {}) };
                      if (own[t]) {
                        own[to] = own[t];
                        delete own[t];
                      }
                      setSch({ times: sch.times.map((x, j) => (j === i ? to : x)), slot_doses: own });
                    }}
                  />
                  {sch.times.length > 1 && <IconButton label={`Without ${t}`} icon={X} onClick={() => setSch({ times: sch.times.filter((_, j) => j !== i) })} />}
                </span>
              ))}
              {sch.times.length < 12 && (
                <Button leftIcon={<Plus className="h-4 w-4" />} onClick={() => setSch({ times: [...sch.times, ["08:00", "20:00", "13:00", "17:00"].find((x) => !sch.times.includes(x)) ?? "22:00"] })}>
                  Time
                </Button>
              )}
            </div>
            {(uneven || sch.times.length > 1) && (
              <div className="ui-list">
                <ToggleRow
                  title="Not the same amount each time"
                  checked={uneven}
                  onChange={(v) => {
                    setUneven(v);
                    if (!v) setSch({ slot_doses: {} });
                  }}
                />
              </div>
            )}
            {uneven &&
              sch.times.map((t) => (
                <div key={t} className="grid grid-cols-[3rem_minmax(0,2fr)_minmax(0,1fr)] items-center gap-2">
                  <span className="text-[15px] font-semibold tabular-nums">{t}</span>
                  <TextInput aria-label={`How much at ${t}`} value={at(t).dose} maxLength={60} placeholder={plan.dose || "500 mg"} onChange={(e) => setAt(t, { dose: e.target.value })} />
                  <NumberInput label={`How many at ${t}`} value={at(t).per_dose} placeholder={String(plan.per_dose)} onChange={(v) => setAt(t, { per_dose: v && v > 0 ? v : null })} />
                </div>
              ))}
          </>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Field label="At most a day">
              <NumberInput value={m.max_per_day ?? null} placeholder="No limit" onChange={(v) => set({ max_per_day: v && v >= 1 ? Math.min(48, Math.round(v)) : null })} />
            </Field>
            <Field label="Hours in between">
              <NumberInput value={m.min_hours_between ?? null} placeholder="At least" onChange={(v) => set({ min_hours_between: v && v > 0 ? Math.min(72, v) : null })} />
            </Field>
          </div>
        )}
      </div>

      {editing && changed && (
        <Field label="From when" hint={replaced.length ? `This takes the place of what was planned from ${replaced.map((c) => dayWords(c.from, today)).join(", ")}.` : "The days before keep the plan they had."}>
          <TextInput type="date" value={from} min={m.start ?? undefined} onChange={(e) => e.target.value.length === 10 && setFrom(e.target.value)} />
        </Field>
      )}

      {!more ? (
        <Button variant="ghost" className="self-start !px-0" onClick={() => setMore(true)}>
          Food, how many are left, what it's for
        </Button>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label="With food?">
              <Select value={m.with_food} onChange={(e) => set({ with_food: e.target.value as Medication["with_food"] })}>
                <option value="any">Doesn't matter</option>
                <option value="with">With food</option>
                <option value="before">Before food</option>
                <option value="after">After food</option>
                <option value="empty">On an empty stomach</option>
              </Select>
            </Field>
            <Field label={`How many ${unitOf(m.form, 2)} each time`}>
              <NumberInput value={plan.per_dose} onChange={(v) => setPlan((p) => ({ ...p, per_dose: v && v > 0 ? v : 1 }))} />
            </Field>
            <Field label="How many are left" hint="To tell you when it runs out">
              <NumberInput value={m.remaining} placeholder="Not counted" onChange={(v) => set({ remaining: v === null ? null : Math.max(0, v) })} />
            </Field>
            <Field label="What it's for">
              <TextInput value={m.purpose} maxLength={200} onChange={(e) => set({ purpose: e.target.value })} />
            </Field>
            <Field label="Since">
              <TextInput type="date" value={m.start ?? ""} onChange={(e) => set({ start: e.target.value || null })} />
            </Field>
            <Field label="Until">
              <TextInput type="date" value={m.end ?? ""} min={m.start ?? undefined} onChange={(e) => set({ end: e.target.value || null })} />
            </Field>
            <Field label="From which doctor">
              <TextInput value={m.prescriber} maxLength={120} onChange={(e) => set({ prescriber: e.target.value })} />
            </Field>
            <Field label="A note">
              <TextInput value={m.instructions} maxLength={500} placeholder="As on the label" onChange={(e) => set({ instructions: e.target.value })} />
            </Field>
            {sch.type !== "as_needed" && (
              <>
                <Field label="At most a day">
                  <NumberInput value={m.max_per_day ?? null} placeholder="No limit" onChange={(v) => set({ max_per_day: v && v >= 1 ? Math.min(48, Math.round(v)) : null })} />
                </Field>
                <Field label="Hours in between">
                  <NumberInput value={m.min_hours_between ?? null} placeholder="No minimum" onChange={(v) => set({ min_hours_between: v && v > 0 ? Math.min(72, v) : null })} />
                </Field>
              </>
            )}
          </div>
          <div className="ui-list">
            <ToggleRow title="It's a supplement" detail="Vitamins, iron, that sort of thing" checked={m.kind === "supplement"} onChange={(v) => set({ kind: v ? "supplement" : "medication" })} />
          </div>
          {sch.type !== "as_needed" && (
            <div className="flex flex-col gap-2">
              <span className="ui-small font-medium">Changes on a day, as your doctor said</span>
              {planned.length > 1 &&
                planned.map((c) => (
                  <p key={c.from} className="text-sm text-[var(--text-muted)]">
                    <span className="text-[var(--text)]">{c.plan.stopped ? "Not taken" : c.plan.dose || scheduleText({ ...base, schedule: c.plan.schedule, schedule_history: [] })}</span> {c.from > today ? `from ${dayWords(c.from, today)}` : "now"}
                    {c.until ? `, until ${dayWords(c.until, today)}` : ""}
                  </p>
                ))}
              {later.map((s, i) => (
                <div key={i} className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,0.7fr)_auto] items-center gap-2">
                  <TextInput type="date" aria-label="From" value={s.from} min={today} onChange={(e) => setLater(later.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))} />
                  <TextInput aria-label="Then how much" value={s.dose} maxLength={60} placeholder="20 mg" onChange={(e) => setLater(later.map((x, j) => (j === i ? { ...x, dose: e.target.value } : x)))} />
                  <NumberInput label="How many each time" value={s.per_dose} placeholder="1" onChange={(v) => setLater(later.map((x, j) => (j === i ? { ...x, per_dose: v && v > 0 ? v : null } : x)))} />
                  <IconButton label="Without this change" icon={X} onClick={() => setLater(later.filter((_, j) => j !== i))} />
                </div>
              ))}
              {later.length > 0 && !laterOk && <p className="text-sm text-[var(--text-muted)]">Each change needs a later day and a new amount.</p>}
              {later.length < 10 && (
                <Button className="self-start" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setLater([...later, { from: "", dose: "", per_dose: null }])}>
                  A change
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </FormDialog>
  );
}
