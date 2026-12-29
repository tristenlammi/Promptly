import { Download, Printer } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Field, Select, TextInput } from "@/components/shared/Field";
import { ToggleRow } from "@/components/shared/Toggle";
import { addDays } from "@/items/ui/format";
import { useAuthStore } from "@/store/authStore";

import type { Item } from "./edit";
import { rangeWords, outside, shown } from "./labs";
import { useFresh } from "./forms";
import { countryFor, lineFor } from "./lines";
import { adherenceBetween, doseRowsBetween } from "./reportData";
import { ageYears, allMetrics, bpCategory, dailySeries, fmtMetric, glucoseShown, MEASURED, metricDef, toDisplay, unitLabel, type MetricDef } from "./metrics";
import { isActiveOn, isAsNeededOn, scheduleText, slotDose } from "./meds";
import { Grow } from "./Now";
import { howBad } from "./parse";
import { dayWords } from "./say";
import type { HealthData, Reading } from "./types";
import { allRows, fromWhere } from "./watch";
import { nowISO, todayISO } from "./zone";

/*
 * One page for the doctor: who they are, their questions, what they take, how
 * the numbers went, what a lab found outside its own range, and how they felt.
 * Made on this device from what's written down, so it works offline; printing
 * shows only the page. The CSV has every single entry.
 */

type CsvPart = "all" | "readings" | "doses" | "symptoms" | "labs";

const PRINT_CSS = `
.hp-print-root { display: none; }
@media print {
  @page { margin: 14mm; }
  body > *:not(.hp-print-root) { display: none !important; }
  html, body { background: #fff !important; overflow: visible !important; height: auto !important; }
  .hp-print-root { display: block !important; }
  .hp-print-root .he-paper { padding: 0; box-shadow: none; font-size: 10.5pt; }
  .hp-print-root .he-paper .r { break-inside: avoid; }
  .hp-print-root .he-paper h4 { break-after: avoid; }
}
`;

function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  // Spreadsheet formula injection: a cell starting with = + - @ is text.
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function download(name: string, text: string) {
  const blob = new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function readingValue(r: Reading, def: MetricDef | null, data: HealthData): { value: string; unit: string; detail: string } {
  const s = data.settings;
  if (r.metric === "bp") {
    return { value: `${r.sys}/${r.dia}`, unit: "mmHg", detail: [r.pulse ? `pulse ${r.pulse}` : "", r.arm ? `${r.arm} arm` : "", r.position ?? ""].filter(Boolean).join("; ") };
  }
  if (!def || r.value === null) return { value: r.quality ? `quality ${r.quality}/5` : "", unit: "", detail: "" };
  if (r.metric === "sleep") return { value: String(Math.round(r.value * 100) / 100), unit: "h", detail: [r.bed ? `bed ${r.bed.slice(11, 16)}` : "", r.quality ? `quality ${r.quality}/5` : ""].filter(Boolean).join("; ") };
  const unit = unitLabel(def, s);
  const v = def.dim === "glucose" ? glucoseShown(r.value, s.glucose_unit) : Math.round(toDisplay(r.value, def.dim, s) * 100) / 100;
  return { value: String(v), unit: unit === "/5" ? "/5" : unit, detail: r.context ? r.context.replace("_", " ") : "" };
}

/** Every entry of these days, for a spreadsheet. */
export function buildCsv(data: HealthData, from: string, to: string, section: CsvPart, notes: boolean): string {
  const rows: unknown[][] = [["section", "date", "time", "item", "value", "unit", "details", ...(notes ? ["note"] : [])]];
  const inRange = (day: string) => day >= from && day <= to;
  if (section === "all" || section === "readings")
    for (const r of Object.values(allRows(data)).flat()) {
      if (!inRange(r.at.slice(0, 10))) continue;
      const def = metricDef(data, r.metric);
      const v = readingValue(r, def, data);
      rows.push(["reading", r.at.slice(0, 10), r.at.slice(11, 16), def?.label ?? r.metric, v.value, v.unit, [v.detail, r.src ? fromWhere(data, r) : ""].filter(Boolean).join("; "), ...(notes ? [r.note] : [])]);
    }
  if (section === "all" || section === "doses")
    for (const d of doseRowsBetween(data, from, to))
      rows.push(["dose", d.day, d.slot ?? "", d.med, d.status, d.dose, d.takenAt ? `taken ${d.takenAt}` : d.slot === null ? "as needed" : "", ...(notes ? [d.note] : [])]);
  if (section === "all" || section === "symptoms")
    for (const x of data.symptoms) {
      if (!inRange(x.at.slice(0, 10))) continue;
      rows.push(["symptom", x.at.slice(0, 10), x.at.slice(11, 16), x.name, x.severity, "/10", x.tags.join("; "), ...(notes ? [x.note] : [])]);
    }
  if (section === "all" || section === "labs")
    for (const l of data.labs) {
      if (!inRange(l.day)) continue;
      const ref = l.ref_low !== null || l.ref_high !== null ? `ref ${l.ref_low ?? ""}–${l.ref_high ?? ""}` : "";
      rows.push(["lab", l.day, "", l.test, l.value ?? l.value_text, l.unit, [ref, l.flag && l.flag !== "normal" ? l.flag.toUpperCase() : "", l.panel].filter(Boolean).join("; "), ...(notes ? [l.note] : [])]);
    }
  const head = rows[0];
  const body = rows.slice(1).sort((a, b) => (`${a[1]}${a[2]}` < `${b[1]}${b[2]}` ? -1 : 1));
  return [head, ...body].map((r) => r.map(csvCell).join(",")).join("\r\n");
}

interface Paper {
  about: string;
  questions: string[];
  meds: [string, string][];
  readings: [string, string][];
  labs: [string, string][];
  felt: [string, string][];
}

const average = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

export function paperOf(data: HealthData, from: string, to: string, today = todayISO()): Paper {
  const s = data.settings;
  const p = data.profile;
  const age = ageYears(p.birth_date, today);
  const about = [
    age !== null ? `${age} years` : "",
    p.sex !== "unspecified" ? p.sex : "",
    p.height_cm ? (s.length_unit === "in" ? `${Math.round(p.height_cm / 2.54)} in` : `${p.height_cm} cm`) : "",
  ].filter(Boolean);
  const more = [`Allergies: ${p.allergies.join(", ") || "none written down"}`, `Conditions: ${p.conditions.join(", ") || "none written down"}`, ...(p.blood_type && p.blood_type !== "unknown" ? [`Blood type: ${p.blood_type}`] : [])];

  const kept = adherenceBetween(data, from, to);
  const meds = data.medications
    .filter((m) => isActiveOn(m, to) || (m.end !== null && m.end >= from && (!m.start || m.start <= to)))
    .map((m): [string, string] => {
      const day = m.end && m.end < to ? m.end : to;
      const a = kept.get(m.id);
      const taken = isAsNeededOn(m, day) ? data.doses.filter((d) => d.med_id === m.id && d.status !== "skipped" && d.day >= from && d.day <= to).length : null;
      return [
        [m.name, slotDose(m, day, null), scheduleText(m, day)].filter(Boolean).join(", "),
        [m.start ? `since ${dayWords(m.start, today)}` : "", m.end && m.end < today ? `stopped ${dayWords(m.end, today)}` : "", taken !== null ? `taken ${taken} time${taken === 1 ? "" : "s"}` : a?.due ? `${a.ok} of ${a.due} doses ticked` : ""].filter(Boolean).join(", "),
      ];
    });

  const by = allRows(data);
  const within = (r: Reading) => r.at.slice(0, 10) >= from && r.at.slice(0, 10) <= to;
  const line = lineFor(data, countryFor(data), today);
  const readings: [string, string][] = [];
  for (const def of [...allMetrics(data), ...MEASURED]) {
    const rows = (by[def.id] ?? []).filter(within);
    if (!rows.length) continue;
    if (def.kind === "bp") {
      const own = rows.filter((r) => r.sys !== null && r.dia !== null);
      if (!own.length) continue;
      const sys = own.map((r) => r.sys as number);
      const dia = own.map((r) => r.dia as number);
      const high = own.filter((r) => bpCategory(r.sys, r.dia)?.id === "crisis").length;
      readings.push([
        "Blood pressure at home",
        `${Math.round(average(sys))}/${Math.round(average(dia))} on average, from ${Math.min(...sys)}/${Math.min(...dia)} to ${Math.max(...sys)}/${Math.max(...dia)}, ${own.length} reading${own.length === 1 ? "" : "s"}${high ? `, ${high} over 180/120` : ""}. ${line.own ? `Told to stay under ${line.sys}/${line.dia}` : `${line.words.charAt(0).toUpperCase()}${line.words.slice(1)} at home is ${line.sys}/${line.dia}`}.`,
      ]);
      continue;
    }
    if (def.id === "glucose") {
      const at = new Map<string, number[]>();
      for (const r of rows) if (r.value !== null) at.set(r.context ?? "", [...(at.get(r.context ?? "") ?? []), r.value]);
      const words: Record<string, string> = { fasting: "fasting", pre_meal: "before meals", post_meal: "after meals", bedtime: "at bedtime", random: "at other times", "": "" };
      readings.push([def.label, `${[...at].map(([k, v]) => `${fmtMetric(def, average(v), s)} on average${words[k] ? ` ${words[k]}` : ""} (${v.length})`).join(", ")}`]);
      continue;
    }
    const days = dailySeries(rows, def.id, def.agg);
    if (!days.length) continue;
    const v = days.map((d) => d.v);
    const f = (n: number) => fmtMetric(def, n, s);
    readings.push([def.label, def.id === "weight" || def.dim === "length" ? (days.length > 1 ? `${f(v[0])} to ${f(v[v.length - 1])}, ${days.length} days written down` : f(v[0])) : `${f(average(v))} on average, from ${f(Math.min(...v))} to ${f(Math.max(...v))}`]);
  }

  const labs = data.labs
    .filter((l) => l.day >= from && l.day <= to && outside(l))
    .sort((a, b) => (a.day < b.day ? 1 : -1))
    .map((l): [string, string] => [l.test, `${shown(l)}${l.value !== null && l.unit ? ` ${l.unit}` : ""}, ${[rangeWords(l) ? `the lab's range is ${rangeWords(l)}` : `marked ${l.flag} by the lab`, dayWords(l.day, today)].join(", ")}`]);

  const felt = new Map<string, { name: string; sev: number[]; last: string; tags: Map<string, number> }>();
  for (const x of data.symptoms) {
    const day = x.at.slice(0, 10);
    if (day < from || day > to) continue;
    const row = felt.get(x.name.toLowerCase()) ?? { name: x.name, sev: [], last: day, tags: new Map<string, number>() };
    row.sev.push(x.severity);
    row.last = day;
    for (const t of x.tags) row.tags.set(t, (row.tags.get(t) ?? 0) + 1);
    felt.set(x.name.toLowerCase(), row);
  }
  const feels = [...felt.values()]
    .sort((a, b) => b.sev.length - a.sev.length)
    .slice(0, 12)
    .map((r): [string, string] => {
      const tag = [...r.tags].sort((a, b) => b[1] - a[1])[0];
      return [r.name, `${r.sev.length} time${r.sev.length === 1 ? "" : "s"}, mostly ${howBad(Math.round(average(r.sev)))}, the last ${dayWords(r.last, today)}${tag ? `, often with ${tag[0]}` : ""}`];
    });
  const appt = data.appointments.find((a) => !a.done && a.at.slice(0, 10) >= today);
  return { about: [about.join(", "), ...more].filter(Boolean).join(". ") + ".", questions: appt?.questions ?? [], meds, readings, labs, felt: feels };
}

function Sheet({ paper, title, sub }: { paper: Paper; title: string; sub: string }) {
  const part = (name: string, rows: [string, string][]): ReactNode =>
    rows.length > 0 && (
      <>
        <h4>{name}</h4>
        {rows.map(([a, b], i) => (
          <div key={i} className="r">
            <span>{a}</span>
            <span>{b}</span>
          </div>
        ))}
      </>
    );
  return (
    <article className="he-paper" aria-label="A page for your doctor">
      <h3>{title}</h3>
      <p>{sub}</p>
      <h4>About</h4>
      <p>{paper.about}</p>
      {paper.questions.length > 0 && (
        <>
          <h4>Questions</h4>
          <ol>
            {paper.questions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ol>
        </>
      )}
      {part("Medicines", paper.meds)}
      {part("Readings", paper.readings)}
      {part("Outside the lab's range", paper.labs)}
      {part("How it's felt", paper.felt)}
      {!paper.meds.length && !paper.readings.length && !paper.labs.length && !paper.felt.length && <p className="mt-4">Nothing else is written down for these days.</p>}
      <p className="he-small">Written down at home and put together by Promptly. No diagnosis.</p>
    </article>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function VisitReport({ item, open, onClose }: { item: Item; open: boolean; onClose: () => void }) {
  const { n } = useFresh(open, null);
  return n ? <Inside key={n} item={item} open={open} onClose={onClose} /> : null;
}

function Inside({ item, open, onClose }: { item: Item; open: boolean; onClose: () => void }) {
  const { data } = item;
  const today = todayISO();
  const now = nowISO();
  const next = data.appointments.find((a) => !a.done && a.at.slice(0, 10) >= today);
  // Since the last time they saw somebody, when that says something.
  const last = [...data.appointments].reverse().find((a) => a.at < now && a.at.slice(0, 10) <= addDays(today, -14) && a.at.slice(0, 10) >= addDays(today, -400) && (!next?.who || a.who === next.who));
  const since = last?.at.slice(0, 10) ?? addDays(today, -89);
  const [from, setFrom] = useState(since);
  const [to, setTo] = useState(today);
  const [part, setPart] = useState<CsvPart>("all");
  const [notes, setNotes] = useState(false);
  const [more, setMore] = useState(false);
  const user = useAuthStore((s) => s.user);
  const ok = from <= to;
  const paper = useMemo(() => (ok ? paperOf(data, from, to) : null), [data, from, to, ok]);
  const name = user?.username || "";
  const title = next ? `For ${next.who || next.title}, ${dayWords(next.at.slice(0, 10), today)}` : "My health";
  const sub = `${name ? `${cap(name)}. ` : ""}From ${dayWords(from, today)} to ${to === today ? "today" : dayWords(to, today)}${last && from === since ? ", since the last visit" : ""}.`;
  const sheet = paper && <Sheet paper={paper} title={title} sub={sub} />;
  return (
    <>
      <style>{PRINT_CSS}</style>
      {open && sheet && createPortal(<div className="hp-print-root">{sheet}</div>, document.body)}
      <Dialog
        open={open}
        onClose={onClose}
        title={next ? "Get ready for this visit" : "A page for your doctor"}
        description="Show it, or take it with you on paper."
        size="lg"
        footer={
          <>
            <Button className="mr-auto" variant="ghost" aria-expanded={more} onClick={() => setMore(!more)}>
              {more ? "Less" : "Other days, or a table"}
            </Button>
            <Button variant="primary" leftIcon={<Printer className="h-4 w-4" />} disabled={!ok} onClick={() => window.print()}>
              Print or save as PDF
            </Button>
          </>
        }
      >
        <Grow open={more}>
          <div className="flex flex-col gap-3 pb-5">
            <div className="grid grid-cols-2 gap-3">
              <Field label="From">
                <TextInput type="date" value={from} max={to} onChange={(e) => e.target.value.length === 10 && setFrom(e.target.value)} />
              </Field>
              <Field label="To" error={ok ? undefined : "It ends before it begins."}>
                <TextInput type="date" value={to} max={today} onChange={(e) => e.target.value.length === 10 && setTo(e.target.value)} />
              </Field>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Every entry, for a spreadsheet" className="min-w-40 flex-1">
                <Select value={part} onChange={(e) => setPart(e.target.value as CsvPart)}>
                  <option value="all">All of it</option>
                  <option value="readings">Readings</option>
                  <option value="doses">Medicines taken</option>
                  <option value="symptoms">How you've felt</option>
                  <option value="labs">Test results</option>
                </Select>
              </Field>
              <Button leftIcon={<Download className="h-4 w-4" />} disabled={!ok} onClick={() => download(`health-${part}-${from}-to-${to}.csv`, buildCsv(data, from, to, part, notes))}>
                Save the table
              </Button>
            </div>
            <div className="ui-list">
              <ToggleRow title="With my notes in the table" checked={notes} onChange={setNotes} />
            </div>
          </div>
        </Grow>
        {sheet}
      </Dialog>
    </>
  );
}
