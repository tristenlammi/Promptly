import { outside, shown } from "./labs";
import { scheduleText, slotDose } from "./meds";
import { allMetrics, metricDef } from "./metrics";
import { dayWords, valueOf } from "./say";
import type { HealthData } from "./types";
import type { Pane } from "./panes";
import { allRows } from "./watch";

export interface Hit {
  key: string;
  title: string;
  second: string;
  /** Where it is: a part of Records and one thing in it, or all entries of a metric. */
  pane?: Pane;
  id?: string;
  metric?: string;
}

/** Everything that can be found by name, the newest of each first. */
export function index(data: HealthData, today: string): (Hit & { words: string })[] {
  const out: (Hit & { words: string })[] = [];
  const add = (h: Hit, more = "") => out.push({ ...h, words: `${h.title} ${h.second} ${more}`.toLowerCase() });
  const tests = new Set<string>();
  for (const l of [...data.labs].sort((a, b) => (a.day < b.day ? 1 : -1))) {
    const k = l.test.trim().toLowerCase();
    if (tests.has(k)) continue;
    tests.add(k);
    add({ key: l.id, title: l.test, second: `${shown(l)}${l.value !== null && l.unit ? ` ${l.unit}` : ""}, ${dayWords(l.day, today)}`, pane: "results", id: l.id }, `${l.panel} ${l.source ?? ""} ${outside(l) ? "outside the range" : ""}`);
  }
  for (const a of [...data.appointments].reverse()) add({ key: a.id, title: `${a.who || a.title}, ${dayWords(a.at.slice(0, 10), today)}`, second: (a.who ? a.title : "") || a.notes.split("\n")[0] || a.location, pane: "visits", id: a.id }, `${a.notes} ${a.questions.join(" ")} ${a.location}`);
  for (const m of data.medications) add({ key: m.id, title: m.name, second: [slotDose(m, today, null), m.active ? scheduleText(m, today) : "stopped"].filter(Boolean).join(", "), pane: "medicines", id: m.id }, `${m.purpose} ${m.prescriber}`);
  for (const v of [...data.vaccinations].reverse()) add({ key: v.id, title: v.name, second: `Vaccination, ${dayWords(v.day, today)}`, pane: "vaccinations", id: v.id }, `${v.lot} ${v.provider}`);
  const felt = new Map<string, { name: string; n: number; last: string; tags: string }>();
  for (const s of data.symptoms) {
    const k = s.name.trim().toLowerCase();
    const x = felt.get(k) ?? { name: s.name, n: 0, last: "", tags: "" };
    felt.set(k, { name: s.name, n: x.n + 1, last: s.at.slice(0, 10), tags: x.tags.length < 400 ? `${x.tags} ${s.tags.join(" ")}` : x.tags });
  }
  for (const [k, x] of felt) add({ key: `felt ${k}`, title: x.name, second: `${x.n === 1 ? "Once" : `${x.n} times`}, the last ${dayWords(x.last, today)}`, pane: "felt", id: x.name }, x.tags);
  const rows = allRows(data);
  for (const m of allMetrics(data)) {
    const r = rows[m.id];
    const def = metricDef(data, m.id);
    if (r?.length && def) add({ key: `m ${m.id}`, title: m.label, second: `${valueOf(data, def, r[r.length - 1])}, ${dayWords(r[r.length - 1].at.slice(0, 10), today)}`, metric: m.id });
  }
  for (const x of data.profile.allergies) add({ key: `a ${x}`, title: x, second: "Allergy", pane: "about" });
  for (const x of data.profile.conditions) add({ key: `c ${x}`, title: x, second: "Condition", pane: "about" });
  for (const c of data.profile.care_team) add({ key: c.id, title: c.name, second: [c.role, c.clinic, c.phone].filter(Boolean).join(", "), pane: "about" });
  return out;
}

/** What has every word of the search in it; a name that begins with it first. */
export function find(list: (Hit & { words: string })[], q: string): Hit[] {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const rank = (h: Hit) => (h.title.toLowerCase().startsWith(words[0]) ? 0 : h.title.toLowerCase().includes(words[0]) ? 1 : 2);
  return list.filter((h) => words.every((w) => h.words.includes(w))).sort((a, b) => rank(a) - rank(b)).slice(0, 12);
}
