import { Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { Dialog } from "@/components/shared/Dialog";
import { Field, Select, TextArea, TextInput } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { addDays, uid } from "@/items/ui/format";

import { dropRow, parseNum, putRow, tell, type Item } from "./edit";
import { When } from "./Entry";
import { COMMON_FEELINGS, HOW_BAD } from "./parse";
import type { Appointment, LabResult, Symptom, Vaccination } from "./types";
import { momentAt, nowISO, todayISO } from "./zone";

/* The forms behind "Write more", "Add a visit", "Correct it" and so on. */

/** A fresh form every time it opens, and the same one while its dialog goes away. */
export function useFresh<T>(open: boolean, now: T): { n: number; held: T } {
  const r = useRef({ n: 0, was: false, held: now });
  if (open && !r.current.was) r.current.n += 1;
  if (open) r.current.held = now;
  r.current.was = open;
  return r.current;
}

/** One thing in a dialog: Save at the bottom, and Remove (with Undo) when it's already there. */
export function FormDialog({ open, onClose, title, description, ready, onSave, onRemove, save = "Save", children, wide }: { open: boolean; onClose: () => void; title: string; description?: string; ready: boolean; onSave: () => void; onRemove?: () => void; save?: string; children: ReactNode; wide?: boolean }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      size={wide ? "lg" : "md"}
      footer={
        <>
          {onRemove && (
            <Button
              variant="ghost"
              className="mr-auto !text-[var(--danger-ink)]"
              onClick={() => {
                onRemove();
                onClose();
              }}
            >
              Remove
            </Button>
          )}
          <Button
            variant="primary"
            block={!onRemove}
            disabled={!ready}
            onClick={() => {
              onSave();
              onClose();
            }}
          >
            {save}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">{children}</div>
    </Dialog>
  );
}

/** A number typed freely ("5,4" too); what isn't one is nothing. */
export function NumberInput({ value, onChange, label, ...rest }: { value: number | null; onChange: (v: number | null) => void; label?: string; placeholder?: string; disabled?: boolean; className?: string }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  useEffect(() => setText((t) => (parseNum(t) === value ? t : value === null ? "" : String(value))), [value]);
  return (
    <TextInput
      {...rest}
      inputMode="decimal"
      aria-label={label}
      value={text}
      maxLength={10}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parseNum(e.target.value));
      }}
    />
  );
}

/** "Penicillin, peanuts" as a list; saved when they leave the field. */
export function ListInput({ value, onChange, ...rest }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string; disabled?: boolean }) {
  const [text, setText] = useState(value.join(", "));
  return (
    <TextInput
      {...rest}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const parts = e.target.value
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        onChange(parts.filter((s, i) => parts.findIndex((x) => x.toLowerCase() === s.toLowerCase()) === i).slice(0, 60));
      }}
    />
  );
}

// -------------------------------------------------------------------- how they feel

export function SymptomForm({ item, open, start = "", editing, onClose }: { item: Item; open: boolean; start?: string; editing?: Symptom | null; onClose: () => void }) {
  const on = open || !!editing;
  const { n, held } = useFresh(on, { start, editing });
  return n ? <Feeling key={n} open={on} item={item} onClose={onClose} {...held} /> : null;
}

function Feeling({ open, item, start, editing, onClose }: { item: Item; open: boolean; start: string; editing?: Symptom | null; onClose: () => void }) {
  const { data } = item;
  const [name, setName] = useState(editing?.name ?? start);
  const [severity, setSeverity] = useState<number | null>(editing?.severity ?? null);
  const [tags, setTags] = useState<string[]>(editing?.tags ?? []);
  const [text, setText] = useState("");
  const [note, setNote] = useState(editing?.note ?? "");
  const [at, setAt] = useState(editing?.at ?? nowISO());
  const seen = useMemo(() => {
    const names: string[] = [];
    const before: string[] = [];
    for (let i = data.symptoms.length - 1; i >= 0 && (names.length < 6 || before.length < 10); i--) {
      const s = data.symptoms[i];
      if (!names.some((n) => n.toLowerCase() === s.name.toLowerCase())) names.push(s.name);
      for (const t of s.tags) if (!before.includes(t)) before.push(t);
    }
    for (const n of COMMON_FEELINGS) if (!names.some((x) => x.toLowerCase() === n.toLowerCase())) names.push(n);
    return { names: names.slice(0, 8), tags: before.slice(0, 10) };
  }, [data.symptoms]);
  const add = (t: string) => {
    const v = t.trim().toLowerCase().slice(0, 40);
    if (v && !tags.includes(v) && tags.length < 12) setTags([...tags, v]);
    setText("");
  };
  const save = () => {
    const row: Symptom = { id: editing?.id ?? uid("s"), at, name: name.trim(), severity: severity ?? 5, tags, note: note.trim() };
    putRow(item, "symptoms", row);
    tell(editing ? "Saved" : `${row.name} saved`, editing ? () => putRow(item, "symptoms", editing) : () => item.update((d) => void (d.symptoms = d.symptoms.filter((x) => x.id !== row.id))));
  };
  return (
    <FormDialog open={open} onClose={onClose} title={editing ? editing.name : "How do you feel?"} ready={!!name.trim() && severity !== null} onSave={save} onRemove={editing ? () => dropRow(item, "symptoms", editing.id, `${editing.name} removed`) : undefined}>
      <div className="flex flex-col gap-2">
        <TextInput aria-label="What is it?" value={name} maxLength={80} placeholder="What is it?" onChange={(e) => setName(e.target.value)} />
        {!editing && (
          <div className="flex flex-wrap gap-2">
            {seen.names.map((n) => (
              <Chip key={n} active={name.toLowerCase() === n.toLowerCase()} onClick={() => setName(n)}>
                {n}
              </Chip>
            ))}
          </div>
        )}
      </div>
      <Severity value={severity} onChange={setSeverity} />
      <div className="flex flex-col gap-2">
        <span className="ui-small font-medium">What might have to do with it?</span>
        <div className="flex flex-wrap gap-2">
          {tags.map((t) => (
            <Chip key={t} active onClick={() => setTags(tags.filter((x) => x !== t))}>
              {t}
            </Chip>
          ))}
          {seen.tags
            .filter((t) => !tags.includes(t))
            .map((t) => (
              <Chip key={t} onClick={() => add(t)}>
                {t}
              </Chip>
            ))}
        </div>
        <TextInput
          aria-label="Something else it might have to do with"
          value={text}
          placeholder="Coffee, a short night, stress"
          onChange={(e) => (e.target.value.endsWith(",") ? add(e.target.value.slice(0, -1)) : setText(e.target.value))}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            add(text);
          }}
          onBlur={() => add(text)}
        />
      </div>
      <When value={at} onChange={setAt} />
      <Field label="Note">
        <TextArea rows={2} value={note} maxLength={1000} placeholder="Where, how long, what helped" onChange={(e) => setNote(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

/** "A little", "Quite a bit", "A lot", and one to ten for who wants it finer. */
function Severity({ value, onChange }: { value: number | null; onChange: (v: number) => void }) {
  const [fine, setFine] = useState(value !== null && !HOW_BAD.some((h) => h.severity === value));
  return (
    <div className="flex flex-col gap-2">
      <span className="ui-small font-medium">How bad?</span>
      <div className="flex flex-wrap gap-2" role="group" aria-label="How bad?">
        {fine
          ? Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
              <Chip key={n} active={value === n} className="min-w-11 justify-center !px-0" onClick={() => onChange(n)}>
                {n}
              </Chip>
            ))
          : HOW_BAD.map((h) => (
              <Chip key={h.words} active={value === h.severity} onClick={() => onChange(h.severity)}>
                {h.words}
              </Chip>
            ))}
        {!fine && <Chip onClick={() => setFine(true)}>From 1 to 10</Chip>}
      </div>
    </div>
  );
}

// -------------------------------------------------------------------------- a visit

export function VisitForm({ item, open, editing, questions = [], onClose, onSave }: { item: Item; open: boolean; editing?: Appointment | null; questions?: string[]; onClose: () => void; onSave: (a: Appointment) => void }) {
  const on = open || !!editing;
  const { n, held } = useFresh(on, { questions, editing });
  return n ? <Visit key={n} open={on} item={item} onClose={onClose} onSave={onSave} {...held} /> : null;
}

function Visit({ open, item, editing, questions, onClose, onSave }: { open: boolean; item: Item; editing?: Appointment | null; questions: string[]; onClose: () => void; onSave: (a: Appointment) => void }) {
  const team = item.data.profile.care_team;
  const [a, setA] = useState<Appointment>(() => editing ?? { id: uid("a"), at: momentAt(addDays(todayISO(), 7), "09:00"), title: "", who: "", provider_id: null, location: "", questions, notes: "", done: false });
  const set = (patch: Partial<Appointment>) => setA((cur) => ({ ...cur, ...patch }));
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={editing ? "Change the visit" : "Add a visit"}
      description={questions.length ? "Your question goes with it." : undefined}
      ready={!!a.title.trim() || !!a.who.trim()}
      onSave={() => onSave({ ...a, title: a.title.trim(), who: a.who.trim(), location: a.location.trim() })}
      onRemove={editing ? () => dropRow(item, "appointments", editing.id, "Visit removed") : undefined}
    >
      <div className="flex flex-col gap-2">
        <Field label="Who with">
          <TextInput value={a.who} maxLength={120} placeholder="Dr Lee" onChange={(e) => set({ who: e.target.value, provider_id: null })} />
        </Field>
        {team.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {team.map((c) => (
              <Chip key={c.id} active={a.provider_id === c.id} onClick={() => set(a.provider_id === c.id ? { provider_id: null } : { provider_id: c.id, who: c.name, location: a.location || c.address || c.clinic })}>
                {c.name}
              </Chip>
            ))}
          </div>
        )}
      </div>
      <Field label="What for">
        <TextInput value={a.title} maxLength={160} placeholder="Check-up" onChange={(e) => set({ title: e.target.value })} />
      </Field>
      <When value={a.at} future onChange={(at) => set({ at })} />
      <Field label="Where">
        <TextInput value={a.location} maxLength={300} onChange={(e) => set({ location: e.target.value })} />
      </Field>
    </FormDialog>
  );
}

// ------------------------------------------------------------------------- a result

/** What the lab said of it wins; else where it is in the lab's own range. */
export function autoFlag(r: Pick<LabResult, "value" | "ref_low" | "ref_high" | "flag">): LabResult["flag"] {
  if (r.flag && r.flag !== "normal") return r.flag;
  if (r.value === null) return r.flag;
  if (r.ref_low !== null && r.value < r.ref_low) return "low";
  if (r.ref_high !== null && r.value > r.ref_high) return "high";
  if (r.ref_low !== null || r.ref_high !== null) return "normal";
  return "";
}

export function LabForm({ item, open, editing, day, onClose }: { item: Item; open: boolean; editing?: LabResult | null; day?: string; onClose: () => void }) {
  const on = open || !!editing;
  const { n, held } = useFresh(on, { day, editing });
  return n ? <Lab key={n} open={on} item={item} onClose={onClose} {...held} /> : null;
}

function Lab({ open, item, editing, day, onClose }: { open: boolean; item: Item; editing?: LabResult | null; day?: string; onClose: () => void }) {
  const [r, setR] = useState<LabResult>(() => editing ?? { id: uid("l"), day: day ?? todayISO(), test: "", value: null, value_text: "", unit: "", ref_low: null, ref_high: null, flag: "", panel: "", note: "" });
  const [words, setWords] = useState(!!editing?.value_text);
  const set = (patch: Partial<LabResult>) => setR((cur) => ({ ...cur, ...patch }));
  const tests = useMemo(() => [...new Set(item.data.labs.map((l) => l.test))].slice(-60), [item.data.labs]);
  // A test they had before: the same unit and the same range to begin with.
  const known = (name: string) => {
    const was = [...item.data.labs].reverse().find((l) => l.test === name);
    if (was && !editing) set({ unit: r.unit || was.unit, ref_low: r.ref_low ?? was.ref_low, ref_high: r.ref_high ?? was.ref_high, panel: r.panel || was.panel });
  };
  const save = () => {
    // Corrected, it's judged anew; a mark the lab itself gave stays unless they change it.
    const own = r.flag !== (editing?.flag ?? "") ? r.flag : ["critical", "abnormal"].includes(r.flag) ? r.flag : "";
    const row = { ...r, test: r.test.trim(), value: words ? null : r.value, value_text: words ? r.value_text.trim() : "" };
    putRow(item, "labs", { ...row, flag: autoFlag({ ...row, flag: own === "normal" ? "" : own }) });
    tell(editing ? "Corrected" : `${row.test} saved`, editing ? () => putRow(item, "labs", editing) : () => item.update((d) => void (d.labs = d.labs.filter((x) => x.id !== row.id))));
  };
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={editing ? `Correct ${editing.test}` : "Write down a result"}
      ready={!!r.test.trim() && (words ? !!r.value_text.trim() : r.value !== null) && !(r.ref_low !== null && r.ref_high !== null && r.ref_low > r.ref_high)}
      onSave={save}
      onRemove={editing ? () => dropRow(item, "labs", editing.id, `${editing.test} removed`) : undefined}
    >
      <Field label="Test">
        <TextInput value={r.test} list="he-tests" maxLength={120} placeholder="Ferritin" onChange={(e) => (set({ test: e.target.value }), tests.includes(e.target.value) && known(e.target.value))} />
        <datalist id="he-tests">
          {tests.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
      </Field>
      {words ? (
        <Field label="Result, in words">
          <TextInput value={r.value_text} maxLength={120} placeholder="Negative" onChange={(e) => set({ value_text: e.target.value })} />
        </Field>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Result">
            <NumberInput value={r.value} onChange={(value) => set({ value })} />
          </Field>
          <Field label="Unit">
            <TextInput value={r.unit} maxLength={30} placeholder="µg/L" onChange={(e) => set({ unit: e.target.value })} />
          </Field>
        </div>
      )}
      <button type="button" className="he-quiet !mx-0 !-mt-3 !self-start !px-0" onClick={() => setWords(!words)}>
        {words ? "It's a number" : "It's words, not a number"}
      </button>
      {!words && (
        <div className="grid grid-cols-2 gap-3">
          <Field label="The lab's range, from">
            <NumberInput value={r.ref_low} onChange={(ref_low) => set({ ref_low })} />
          </Field>
          <Field label="To">
            <NumberInput value={r.ref_high} onChange={(ref_high) => set({ ref_high })} />
          </Field>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Day it was taken">
          <TextInput type="date" value={r.day} max={todayISO()} onChange={(e) => e.target.value.length === 10 && set({ day: e.target.value })} />
        </Field>
        <Field label="Marked by the lab as">
          <Select value={r.flag === "normal" ? "" : r.flag} onChange={(e) => set({ flag: e.target.value as LabResult["flag"] })}>
            <option value="">Nothing special</option>
            <option value="low">Low</option>
            <option value="high">High</option>
            <option value="abnormal">Not normal</option>
            <option value="critical">Critical</option>
          </Select>
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Part of">
          <TextInput value={r.panel} maxLength={80} placeholder="Iron studies" onChange={(e) => set({ panel: e.target.value })} />
        </Field>
        <Field label="Note">
          <TextInput value={r.note} maxLength={500} onChange={(e) => set({ note: e.target.value })} />
        </Field>
      </div>
    </FormDialog>
  );
}

// -------------------------------------------------------------------- a vaccination

export function VaxForm({ item, open, editing, onClose }: { item: Item; open: boolean; editing?: Vaccination | null; onClose: () => void }) {
  const on = open || !!editing;
  const { n, held } = useFresh(on, { editing });
  return n ? <Vax key={n} open={on} item={item} onClose={onClose} {...held} /> : null;
}

const NEXT: [string, number][] = [
  ["In a year", 1],
  ["In 5 years", 5],
  ["In 10 years", 10],
];

function Vax({ open, item, editing, onClose }: { open: boolean; item: Item; editing?: Vaccination | null; onClose: () => void }) {
  const [v, setV] = useState<Vaccination>(() => editing ?? { id: uid("v"), day: todayISO(), name: "", dose_label: "", next_due: null, provider: "", lot: "", note: "" });
  const set = (patch: Partial<Vaccination>) => setV((cur) => ({ ...cur, ...patch }));
  const later = (years: number) => `${Number(v.day.slice(0, 4)) + years}${v.day.slice(4) === "-02-29" ? "-02-28" : v.day.slice(4)}`;
  const save = () => {
    const row = { ...v, name: v.name.trim() };
    putRow(item, "vaccinations", row);
    tell(editing ? "Saved" : `${row.name} saved`, editing ? () => putRow(item, "vaccinations", editing) : () => item.update((d) => void (d.vaccinations = d.vaccinations.filter((x) => x.id !== row.id))));
  };
  return (
    <FormDialog open={open} onClose={onClose} title={editing ? editing.name : "Add a vaccination"} ready={!!v.name.trim()} onSave={save} onRemove={editing ? () => dropRow(item, "vaccinations", editing.id, `${editing.name} removed`) : undefined}>
      <Field label="Which one">
        <TextInput value={v.name} maxLength={120} placeholder="Flu" onChange={(e) => set({ name: e.target.value })} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Day">
          <TextInput type="date" value={v.day} max={todayISO()} onChange={(e) => e.target.value.length === 10 && set({ day: e.target.value })} />
        </Field>
        <Field label="Next one due">
          <TextInput type="date" value={v.next_due ?? ""} min={v.day} onChange={(e) => set({ next_due: e.target.value || null })} />
        </Field>
      </div>
      <div className="-mt-1 flex flex-wrap gap-2">
        {NEXT.map(([label, years]) => (
          <Chip key={label} active={v.next_due === later(years)} onClick={() => set({ next_due: v.next_due === later(years) ? null : later(years) })}>
            {label}
          </Chip>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Dose">
          <TextInput value={v.dose_label} maxLength={60} placeholder="Booster" onChange={(e) => set({ dose_label: e.target.value })} />
        </Field>
        <Field label="Given by">
          <TextInput value={v.provider} maxLength={120} onChange={(e) => set({ provider: e.target.value })} />
        </Field>
        <Field label="Batch">
          <TextInput value={v.lot} maxLength={60} onChange={(e) => set({ lot: e.target.value })} />
        </Field>
        <Field label="Note">
          <TextInput value={v.note} maxLength={500} onChange={(e) => set({ note: e.target.value })} />
        </Field>
      </div>
    </FormDialog>
  );
}

// ------------------------------------------------------------ the list of questions

/** What to ask at a visit: read, take one out, add one. */
export function Questions({ list, onChange, canEdit }: { list: string[]; onChange: (next: string[], said?: string) => void; canEdit: boolean }) {
  const [q, setQ] = useState("");
  const add = () => {
    const t = q.trim();
    if (t && !list.includes(t)) onChange([...list, t].slice(0, 40));
    setQ("");
  };
  return (
    <div className="ui-list px-4 pb-3 pt-1">
      {list.map((x) => (
        <div key={x} className="flex items-start gap-2 border-b border-[var(--line)] py-3 text-[15px]">
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{x}</span>
          {canEdit && <IconButton label={`Take out: ${x}`} icon={X} className="-my-2 -mr-2" onClick={() => onChange(list.filter((y) => y !== x), "Question taken out")} />}
        </div>
      ))}
      {canEdit && (
        <form
          className="!border-0 flex gap-2 pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <TextInput aria-label="Another question" placeholder={list.length ? "Another question" : "What do you want to ask?"} value={q} maxLength={500} onChange={(e) => setQ(e.target.value)} />
          <Button type="submit" leftIcon={<Plus className="h-4 w-4" />} disabled={!q.trim()}>
            Add
          </Button>
        </form>
      )}
      {!canEdit && !list.length && <p className="py-3 text-[15px] text-[var(--text-muted)]">No questions yet.</p>}
    </div>
  );
}
