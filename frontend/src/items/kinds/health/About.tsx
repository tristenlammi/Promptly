import { Phone, Plus } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Field, Select, TextArea, TextInput } from "@/components/shared/Field";
import { List, ListRow } from "@/components/shared/ListRow";
import { uid } from "@/items/ui/format";
import { PersonInput } from "@/items/ui/PersonInput";

import { round, tell, type Item } from "./edit";
import { FormDialog, ListInput, NumberInput, useFresh } from "./forms";
import { isCurrent, scheduleText, slotDose } from "./meds";
import { ageYears, bmiOf } from "./metrics";
import type { BloodType, CareProvider, HealthData, Profile, Sex } from "./types";
import { rowsOf } from "./watch";
import { todayISO } from "./zone";

const BLOOD: Record<string, string> = { "A+": "A positive", "A-": "A negative", "B+": "B positive", "B-": "B negative", "AB+": "AB positive", "AB-": "AB negative", "O+": "O positive", "O-": "O negative", unknown: "Not known" };
const SEX: Record<Sex, string> = { female: "Female", male: "Male", intersex: "Intersex", unspecified: "" };
const tall = (d: HealthData) => (d.profile.height_cm === null ? "" : d.settings.length_unit === "in" ? `${Math.floor(Math.round(d.profile.height_cm / 2.54) / 12)} ft ${Math.round(d.profile.height_cm / 2.54) % 12} in` : `${round(d.profile.height_cm, 1)} cm`);
const born = (d: HealthData) => (d.profile.birth_date ? new Date(`${d.profile.birth_date}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "");

export function About({ item, own }: { item: Item; own: boolean }) {
  const { data } = item;
  const p = data.profile;
  const [editing, setEditing] = useState(false);
  const [person, setPerson] = useState<CareProvider | "new" | null>(null);
  const [card, setCard] = useState(false);
  const age = ageYears(p.birth_date);
  const weight = rowsOf(data, "weight");
  const bmi = age !== null && age < 18 ? null : bmiOf(weight.length ? weight[weight.length - 1].value : null, p.height_cm);
  const rows: [string, string][] = [
    ["Allergies", p.allergies.join(", ")],
    ["Conditions", p.conditions.join(", ")],
    ["Blood type", BLOOD[p.blood_type] ?? ""],
    ["Height", tall(data)],
    ["Born", born(data)],
    ["Sex", SEX[p.sex]],
    ["Body mass index", bmi ? bmi.toFixed(1) : ""],
    ["In an emergency", p.emergency_contact],
  ];
  const known = rows.filter(([, v]) => v);
  return (
    <>
      <h2 className="he-title">About you</h2>
      <p className="he-sub">{own ? "Height, birthday, sex and weight are shared with Macros and Workout. The rest stays here." : "What's written down about this person."}</p>
      {known.length > 0 && (
        <div className="ui-list">
          {known.map(([k, v]) => (
            <div key={k} className="he-kv">
              <span>{k}</span>
              <b>{v}</b>
            </div>
          ))}
          {p.emergency_notes && (
            <div className="he-kv !block">
              <span>Good to know in an emergency</span>
              <p className="mt-1 whitespace-pre-wrap">{p.emergency_notes}</p>
            </div>
          )}
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {item.canEdit && <Button onClick={() => setEditing(true)}>{known.length ? "Change" : "Fill it in"}</Button>}
        <Button onClick={() => setCard(true)}>Show the emergency card</Button>
      </div>

      <h3 className="he-h">Your doctors</h3>
      {p.care_team.length > 0 ? (
        <List>
          {p.care_team.map((c) => (
            <ListRow
              key={c.id}
              title={c.name}
              subtitle={[c.role, c.clinic].filter(Boolean).join(", ")}
              onClick={item.canEdit ? () => setPerson(c) : undefined}
              action={
                c.phone ? (
                  <a href={`tel:${c.phone.replace(/[^\d+]/g, "")}`} aria-label={`Call ${c.name}`} className="grid h-11 w-11 place-items-center rounded-full text-[var(--text-muted)] hover:bg-[var(--hover)]">
                    <Phone className="h-5 w-5" aria-hidden />
                  </a>
                ) : undefined
              }
            />
          ))}
        </List>
      ) : (
        <p className="text-[15px] text-[var(--text-muted)]">Your GP, the dentist, the pharmacy. One tap to call, and there to choose for a visit.</p>
      )}
      {item.canEdit && (
        <Button className="mt-4" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setPerson("new")}>
          Add a doctor
        </Button>
      )}
      <AboutForm item={item} open={editing} onClose={() => setEditing(false)} />
      <DoctorForm item={item} who={person} onClose={() => setPerson(null)} />
      <EmergencyCard data={data} open={card} onClose={() => setCard(false)} />
    </>
  );
}

function AboutForm({ item, open, onClose }: { item: Item; open: boolean; onClose: () => void }) {
  const { n } = useFresh(open, null);
  return n ? <AboutFields key={n} item={item} open={open} onClose={onClose} /> : null;
}
function AboutFields({ item, open, onClose }: { item: Item; open: boolean; onClose: () => void }) {
  const base = item.data.profile;
  const inches = item.data.settings.length_unit === "in";
  const [p, setP] = useState<Profile>(base);
  const set = (patch: Partial<Profile>) => setP((c) => ({ ...c, ...patch }));
  const height = p.height_cm === null ? null : round(inches ? p.height_cm / 2.54 : p.height_cm, 1);
  const save = () => {
    // Only what they changed: the rest may have been changed elsewhere meanwhile.
    const mine = (Object.keys(p) as (keyof Profile)[]).filter((k) => JSON.stringify(p[k]) !== JSON.stringify(base[k]));
    if (!mine.length) return;
    const put = (from: Profile) => item.update((d) => void Object.assign(d.profile, structuredClone(Object.fromEntries(mine.map((k) => [k, from[k]])))));
    put(p);
    tell("Saved", () => put(base));
  };
  return (
    <FormDialog open={open} onClose={onClose} title="About you" ready={p.height_cm === null || (p.height_cm >= 40 && p.height_cm <= 260)} onSave={save}>
      <Field label="Allergies" hint="With commas in between">
        <ListInput value={p.allergies} placeholder="Penicillin, peanuts" onChange={(allergies) => set({ allergies })} />
      </Field>
      <Field label="Conditions" hint="What a doctor should know you have">
        <ListInput value={p.conditions} placeholder="Asthma" onChange={(conditions) => set({ conditions })} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={`Height, in ${inches ? "inches" : "cm"}`}>
          <NumberInput value={height} onChange={(v) => set({ height_cm: v === null ? null : round(inches ? v * 2.54 : v, 1) })} />
        </Field>
        <Field label="Born">
          <TextInput type="date" value={p.birth_date ?? ""} max={todayISO()} onChange={(e) => set({ birth_date: e.target.value || null })} />
        </Field>
        <Field label="Sex">
          <Select value={p.sex} onChange={(e) => set({ sex: e.target.value as Sex })}>
            <option value="unspecified">Rather not say</option>
            <option value="female">Female</option>
            <option value="male">Male</option>
            <option value="intersex">Intersex</option>
          </Select>
        </Field>
        <Field label="Blood type">
          <Select value={p.blood_type} onChange={(e) => set({ blood_type: e.target.value as BloodType })}>
            <option value="">Not filled in</option>
            {Object.entries(BLOOD).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Who to call in an emergency">
        <PersonInput value={p.emergency_contact} maxLength={300} placeholder="A name and a number" onChange={(emergency_contact) => set({ emergency_contact })} onPick={(c) => set({ emergency_contact: [c.name, c.phone].filter(Boolean).join(", ").slice(0, 300) })} />
      </Field>
      <Field label="Good to know in an emergency" hint="On the emergency card. Ask never sees it.">
        <TextArea rows={3} value={p.emergency_notes} maxLength={2000} onChange={(e) => set({ emergency_notes: e.target.value })} />
      </Field>
    </FormDialog>
  );
}

function DoctorForm({ item, who, onClose }: { item: Item; who: CareProvider | "new" | null; onClose: () => void }) {
  const { n, held } = useFresh(!!who, who);
  return n ? <DoctorFields key={n} item={item} open={!!who} editing={held === "new" ? null : held} onClose={onClose} /> : null;
}
function DoctorFields({ item, open, editing, onClose }: { item: Item; open: boolean; editing: CareProvider | null; onClose: () => void }) {
  const [c, setC] = useState<CareProvider>(() => editing ?? { id: uid("c"), name: "", role: "", clinic: "", phone: "", email: "", address: "", notes: "" });
  const set = (patch: Partial<CareProvider>) => setC((x) => ({ ...x, ...patch }));
  const put = (row: CareProvider) =>
    item.update((d) => {
      const i = d.profile.care_team.findIndex((x) => x.id === row.id);
      if (i >= 0) d.profile.care_team[i] = structuredClone(row);
      else d.profile.care_team.push(structuredClone(row));
    });
  const drop = (id: string) => item.update((d) => void (d.profile.care_team = d.profile.care_team.filter((x) => x.id !== id)));
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={editing ? editing.name : "Add a doctor"}
      ready={!!c.name.trim()}
      onSave={() => {
        put({ ...c, name: c.name.trim() });
        tell(editing ? "Saved" : `${c.name.trim()} added`, () => (editing ? put(editing) : drop(c.id)));
      }}
      onRemove={
        editing
          ? () => {
              drop(editing.id);
              tell(`${editing.name} removed`, () => put(editing));
            }
          : undefined
      }
    >
      <Field label="Name">
        <PersonInput
          contactsOnly
          value={c.name}
          maxLength={120}
          placeholder="Dr Lee"
          onChange={(name) => set({ name })}
          onPick={(x) => setC((o) => ({ ...o, name: x.name.slice(0, 120), phone: o.phone || x.phone.slice(0, 60), email: o.email || x.email.slice(0, 160), clinic: o.clinic || x.company.slice(0, 160), address: o.address || x.address.slice(0, 300) }))}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="What they are">
          <TextInput value={c.role} maxLength={80} placeholder="GP" onChange={(e) => set({ role: e.target.value })} />
        </Field>
        <Field label="Where">
          <TextInput value={c.clinic} maxLength={160} onChange={(e) => set({ clinic: e.target.value })} />
        </Field>
        <Field label="Phone">
          <TextInput type="tel" value={c.phone} maxLength={60} onChange={(e) => set({ phone: e.target.value })} />
        </Field>
        <Field label="Email">
          <TextInput type="email" value={c.email} maxLength={160} onChange={(e) => set({ email: e.target.value })} />
        </Field>
      </div>
      <Field label="Address">
        <TextInput value={c.address} maxLength={300} onChange={(e) => set({ address: e.target.value })} />
      </Field>
      <Field label="Note">
        <TextArea rows={2} value={c.notes} maxLength={1000} onChange={(e) => set({ notes: e.target.value })} />
      </Field>
    </FormDialog>
  );
}

/** What somebody who finds them has to know, large. */
function EmergencyCard({ data, open, onClose }: { data: HealthData; open: boolean; onClose: () => void }) {
  const p = data.profile;
  const age = ageYears(p.birth_date);
  const meds = data.medications.filter((m) => isCurrent(m));
  const number = p.emergency_contact.match(/\+?\d[\d\s()-]{5,}\d/)?.[0];
  const parts: [string, string][] = [
    ["Allergies", p.allergies.join(", ") || "None written down"],
    ["Conditions", p.conditions.join(", ") || "None written down"],
    ["Medicines", meds.map((m) => [m.name, slotDose(m, todayISO(), null), scheduleText(m)].filter(Boolean).join(", ")).join("\n") || "None written down"],
    ["Blood type", BLOOD[p.blood_type] ?? "Not written down"],
    ...(age !== null ? ([["Age", String(age)]] as [string, string][]) : []),
    ...(p.emergency_notes ? ([["Good to know", p.emergency_notes]] as [string, string][]) : []),
    ["Call", p.emergency_contact || "Nobody written down"],
  ];
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="In an emergency"
      size="md"
      footer={
        number ? (
          <a className="ui-btn w-full justify-center" data-variant="primary" data-block="true" href={`tel:${number.replace(/[^\d+]/g, "")}`}>
            Call {p.emergency_contact.replace(number, "").replace(/[\s,·:]+$/, "").trim() || number}
          </a>
        ) : undefined
      }
    >
      <dl className="flex flex-col gap-4 pb-2">
        {parts.map(([k, v]) => (
          <div key={k}>
            <dt className="text-sm text-[var(--text-muted)]">{k}</dt>
            <dd className="whitespace-pre-wrap text-xl font-semibold leading-snug">{v}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
