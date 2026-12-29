import { CalendarDays, ChevronLeft, ChevronRight, FlaskConical, Flower2, List as ListIcon, Pill, Plus, Settings2, Stethoscope, Syringe, UserRound, type LucideIcon } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { SearchField, Select } from "@/components/shared/Field";
import { List, ListRow } from "@/components/shared/ListRow";
import { addDays } from "@/items/ui/format";

import { About } from "./About";
import type { Around } from "./api";
import { Cycle } from "./Cycle";
import type { Item } from "./edit";
import { Measured, dayLine } from "./Entries";
import { find, index } from "./find";
import { SymptomForm, VaxForm } from "./forms";
import { outside, reports } from "./labs";
import { Medicines } from "./Medicines";
import { isAsNeededOn, isCurrent, timesOn } from "./meds";
import { metricDef } from "./metrics";
import type { Tools } from "./Now";
import type { Pane } from "./panes";
import { howBad } from "./parse";
import { Results } from "./Results";
import { ago, dayWords, valueOf } from "./say";
import { Settings } from "./Settings";
import type { HealthData, Reading, Symptom, Vaccination } from "./types";
import { Visits } from "./Visits";
import { allRows } from "./watch";

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const TIMES = ["never", "once", "twice", "three times", "four times", "five times", "six times"];
const often = (n: number) => TIMES[n] ?? `${n} times`;

interface Part {
  id: Pane;
  label: string;
  icon: LucideIcon;
  second: string;
}

function partsOf(data: HealthData, today: string): Part[] {
  const last = reports(data)[0];
  const out = last?.rows.filter(outside).length ?? 0;
  const next = data.appointments.find((a) => !a.done && a.at.slice(0, 10) >= today);
  const meds = data.medications.filter((m) => isCurrent(m, today));
  const daily = meds.filter((m) => !isAsNeededOn(m, today));
  const doses = daily.reduce((n, m) => n + timesOn(m, today).length, 0);
  const since = addDays(today, -29);
  const felt = new Map<string, number>();
  for (let i = data.symptoms.length - 1; i >= 0 && data.symptoms[i].at.slice(0, 10) >= since; i--) felt.set(data.symptoms[i].name, (felt.get(data.symptoms[i].name) ?? 0) + 1);
  const top = [...felt].sort((a, b) => b[1] - a[1])[0];
  const newest = new Map(data.vaccinations.map((v) => [v.name.trim().toLowerCase(), v]));
  const due = [...newest.values()].filter((v) => v.next_due).sort((a, b) => ((a.next_due as string) < (b.next_due as string) ? -1 : 1))[0];
  return [
    { id: "results", label: "Test results", icon: FlaskConical, second: last ? `${dayWords(last.day, today)}${out ? `, ${out === 1 ? "one" : out} outside the range` : ""}` : "Blood tests and the like" },
    { id: "visits", label: "Visits", icon: CalendarDays, second: next ? `The next is ${dayWords(next.at.slice(0, 10), today)}` : data.appointments.length ? "Nothing planned" : "Doctors, and what to ask them" },
    { id: "medicines", label: "Medicines", icon: Pill, second: meds.length ? [doses ? `${count(doses, "dose")} today` : daily.length ? "Nothing today" : "", meds.length > daily.length ? `${meds.length - daily.length} when needed` : ""].filter(Boolean).join(", ") : "What you take, and when" },
    { id: "felt", label: "How you've felt", icon: Stethoscope, second: top ? `${top[0]} ${often(top[1])} this month` : data.symptoms.length ? "Nothing this month" : "Headaches, pain, anything" },
    { id: "vaccinations", label: "Vaccinations", icon: Syringe, second: due ? `${due.name} ${(due.next_due as string) < today ? "was due" : "due"} ${dayWords(due.next_due as string, today)}` : data.vaccinations.length ? count(data.vaccinations.length, "vaccination") : "What you had, and what's next" },
    ...(data.settings.cycle_tracking ? [{ id: "cycle" as Pane, label: "Cycle", icon: Flower2, second: data.periods.length ? `Last written down ${dayWords(data.periods[data.periods.length - 1].day, today)}` : "Your period, and the next one" }] : []),
    { id: "about", label: "About you", icon: UserRound, second: "Allergies, doctors, emergency card" },
    { id: "everything", label: "Everything written down", icon: ListIcon, second: "By day, the newest first" },
    { id: "settings", label: "Settings", icon: Settings2, second: "Reminders, units, goals" },
  ];
}

export function Records({ item, now, wide, own, pane, id, around, go, tools, onEditEntry, onReport }: { item: Item; now: string; wide: boolean; own: boolean; pane: Pane | null; id: string | null; around: Around | undefined; go: (tab: string | null, id?: string) => void; tools: Tools; onEditEntry: (r: Reading) => void; onReport: () => void }) {
  const { data } = item;
  const today = now.slice(0, 10);
  const [q, setQ] = useState("");
  const query = useDeferredValue(q);
  const all = useMemo(() => partsOf(data, today), [data, today]);
  const list = useMemo(() => (query.trim() ? index(data, today) : []), [data, today, query]);
  const hits = useMemo(() => find(list, query), [list, query]);
  const cur = pane ?? (wide ? "results" : null);
  const next = data.appointments.find((a) => !a.done && a.at.slice(0, 10) >= today);
  const doctor = next ? next.who || "your visit" : "";
  const box = useRef<HTMLDivElement>(null);
  const was = useRef(pane);
  useEffect(() => {
    // On a phone a part lies over the list: begin at its top.
    if (was.current !== pane && !wide) box.current?.closest(".overflow-y-auto")?.scrollTo({ top: 0 });
    was.current = pane;
  }, [pane, wide]);

  const side = (
    <div className="he-side">
      <SearchField value={q} onChange={setQ} label="Find a result, visit or medicine" />
      <div className="mt-2 flex flex-col">
        {query.trim() ? (
          hits.length ? (
            hits.map((h) => <ListRow key={h.key} title={h.title} subtitle={h.second} onClick={() => (h.metric ? tools.entries(h.metric) : go(h.pane ?? null, h.id))} />)
          ) : (
            <p className="px-3 py-4 text-[15px] text-[var(--text-muted)]">Nothing by that name. Try the test or the doctor.</p>
          )
        ) : (
          all.map((p) => <ListRow key={p.id} leading={<p.icon className="h-5 w-5" aria-hidden />} title={p.label} subtitle={p.second} selected={wide && p.id === cur} trailing={wide ? undefined : <ChevronRight className="h-5 w-5" aria-hidden />} onClick={() => go(p.id)} />)
        )}
      </div>
    </div>
  );

  const body =
    cur === "results" ? (
      <Results item={item} hit={id} doctor={doctor} tools={tools} />
    ) : cur === "visits" ? (
      <Visits item={item} now={now} hit={id} go={go} onReport={onReport} />
    ) : cur === "medicines" ? (
      <Medicines item={item} hit={id} />
    ) : cur === "felt" ? (
      <Felt item={item} today={today} name={id} go={go} />
    ) : cur === "vaccinations" ? (
      <Vaccinations item={item} today={today} hit={id} />
    ) : cur === "cycle" ? (
      <Cycle item={item} />
    ) : cur === "about" ? (
      <About item={item} own={own} />
    ) : cur === "everything" ? (
      <Everything item={item} today={today} onEditEntry={onEditEntry} />
    ) : cur === "settings" ? (
      <Settings item={item} own={own} around={around} />
    ) : null;

  return (
    <div ref={box} className="he-recs">
      {(wide || !cur) && side}
      {cur && (
        <div key={`${cur} ${cur === "visits" || cur === "results" ? (id ?? "") : ""}`} className="he-pane">
          {!wide && (
            <button type="button" className="he-back" onClick={() => go("records")}>
              <ChevronLeft aria-hidden />
              Records
            </button>
          )}
          {body}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------- how they've felt

function Felt({ item, today, name, go }: { item: Item; today: string; name: string | null; go: (tab: string, id?: string) => void }) {
  const { data } = item;
  const [editing, setEditing] = useState<Symptom | null>(null);
  const [adding, setAdding] = useState(false);
  const [n, setN] = useState(40);
  const key = name?.toLowerCase() ?? null;
  const names = useMemo(() => {
    const m = new Map<string, { name: string; n: number }>();
    for (const s of data.symptoms) m.set(s.name.toLowerCase(), { name: s.name, n: (m.get(s.name.toLowerCase())?.n ?? 0) + 1 });
    return [...m.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 6);
  }, [data.symptoms]);
  const rows = useMemo(() => data.symptoms.filter((s) => !key || s.name.toLowerCase() === key).reverse(), [data.symptoms, key]);
  const since = addDays(today, -29);
  const month = rows.filter((s) => s.at.slice(0, 10) >= since);
  // Counting only. What comes with what is a question for Ask, and for a doctor.
  const said = useMemo(() => {
    if (!month.length) return data.symptoms.length ? "Nothing in the last month." : "";
    const by = new Map<string, Symptom[]>();
    for (const s of month) by.set(s.name, [...(by.get(s.name) ?? []), s]);
    return [...by.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, 2)
      .map(([what, list]) => {
        const tags = new Map<string, number>();
        for (const s of list) for (const t of s.tags) tags.set(t, (tags.get(t) ?? 0) + 1);
        const top = [...tags].sort((a, b) => b[1] - a[1])[0];
        return `${what} came ${often(list.length)} this month${top && top[1] > 1 ? `, ${often(top[1])} with “${top[0]}” beside it` : ""}.`;
      })
      .join(" ");
  }, [month, data.symptoms.length]);
  return (
    <>
      <h2 className="he-title">How you've felt</h2>
      <p className="he-sub">{said || "Write down a headache or a bad back when it comes, and how bad. After a few weeks you can see how often it really is."}</p>
      {names.length > 1 && (
        <div className="mb-3 flex flex-wrap gap-2">
          <Chip active={!key} onClick={() => go("felt")}>
            All
          </Chip>
          {names.map(([k, x]) => (
            <Chip key={k} active={key === k} onClick={() => go("felt", x.name)}>
              {x.name}
            </Chip>
          ))}
        </div>
      )}
      {rows.length > 0 && (
        <List>
          {rows.slice(0, n).map((s) => (
            <ListRow key={s.id} title={s.name} subtitle={[cap([howBad(s.severity), ...s.tags].join(", ")), s.note].filter(Boolean).join(". ")} trailing={dayWords(s.at.slice(0, 10), today, true)} onClick={item.canEdit ? () => setEditing(s) : undefined} />
          ))}
        </List>
      )}
      {rows.length > n && (
        <button type="button" className="he-more" onClick={() => setN(n + 200)}>
          Older ones
        </button>
      )}
      {item.canEdit && (
        <Button className="mt-4 !flex" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)}>
          Write down how you feel
        </Button>
      )}
      <SymptomForm item={item} open={adding} start={name ?? ""} editing={editing} onClose={() => (setAdding(false), setEditing(null))} />
    </>
  );
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ------------------------------------------------------------------ vaccinations

function Vaccinations({ item, today, hit }: { item: Item; today: string; hit: string | null }) {
  const { data } = item;
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Vaccination | null>(() => (item.canEdit && data.vaccinations.find((v) => v.id === hit)) || null);
  const seen = new Set<string>();
  const rows = [...data.vaccinations].reverse().map((v) => {
    const k = v.name.trim().toLowerCase();
    const newest = !seen.has(k);
    seen.add(k);
    return { v, newest };
  });
  return (
    <>
      <h2 className="he-title">Vaccinations</h2>
      <p className="he-sub">{data.settings.vaccination_reminders ? "You get a reminder a month before one is due." : "Reminders for these are off, in Settings."}</p>
      {rows.length > 0 && (
        <List>
          {rows.map(({ v, newest }) => (
            <ListRow
              key={v.id}
              title={[v.name, v.dose_label].filter(Boolean).join(", ")}
              subtitle={!newest ? "" : v.next_due ? `${v.next_due < today ? "The next one was due" : "The next one"} ${dayWords(v.next_due, today)}` : "No date for the next one"}
              trailing={dayWords(v.day, today)}
              onClick={item.canEdit ? () => setEditing(v) : undefined}
            />
          ))}
        </List>
      )}
      {item.canEdit && (
        <Button className="mt-4" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)}>
          Add a vaccination
        </Button>
      )}
      <VaxForm item={item} open={adding} editing={editing} onClose={() => (setAdding(false), setEditing(null))} />
    </>
  );
}

// ------------------------------------------------------------- everything, by day

type Row = { at: string; r?: Reading; s?: Symptom };
const PAGE = 80;

function Everything({ item, today, onEditEntry }: { item: Item; today: string; onEditEntry: (r: Reading) => void }) {
  const { data } = item;
  const [what, setWhat] = useState("");
  const [year, setYear] = useState("");
  const [n, setN] = useState(PAGE);
  const [symptom, setSymptom] = useState<Symptom | null>(null);
  const by = allRows(data);
  const all = useMemo(() => {
    const out: Row[] = [];
    for (const [m, rows] of Object.entries(by)) if (!what || what === m) for (const r of rows) out.push({ at: r.at, r });
    if (!what || what === "felt") for (const s of data.symptoms) out.push({ at: s.at, s });
    return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  }, [by, data.symptoms, what]);
  const years = useMemo(() => [...new Set(all.map((x) => x.at.slice(0, 4)))], [all]);
  const rows = useMemo(() => (year ? all.filter((x) => x.at.startsWith(year)) : all), [all, year]);
  const days: { day: string; rows: Row[] }[] = [];
  for (const x of rows.slice(0, n)) {
    const day = x.at.slice(0, 10);
    if (days[days.length - 1]?.day !== day) days.push({ day, rows: [] });
    days[days.length - 1].rows.push(x);
  }
  return (
    <>
      <h2 className="he-title">Everything written down</h2>
      <p className="he-sub">{all.length ? `${count(all.length, "entry", "entries").replace(/^\d+/, (d) => Number(d).toLocaleString())}. Tap one to change it.` : "What you log shows up here, by day."}</p>
      {all.length > 0 && (
        <div className="mb-1 flex flex-wrap gap-2">
          <Select aria-label="What" className="!w-auto" value={what} onChange={(e) => (setWhat(e.target.value), setN(PAGE))}>
            <option value="">All of it</option>
            {Object.keys(by)
              .filter((m) => metricDef(data, m))
              .map((m) => (
                <option key={m} value={m}>
                  {metricDef(data, m)?.label}
                </option>
              ))}
            {data.symptoms.length > 0 && <option value="felt">How you've felt</option>}
          </Select>
          {(years.length > 1 || year) && (
            <Select aria-label="Which year" className="!w-auto" value={year} onChange={(e) => (setYear(e.target.value), setN(PAGE))}>
              <option value="">Every year</option>
              {years.map((y) => (
                <option key={y}>{y}</option>
              ))}
            </Select>
          )}
        </div>
      )}
      {days.map((d) => (
        <section key={d.day}>
          <h3 className="he-h !mb-2 !mt-5">{ago(d.day, today)}</h3>
          <List>
            {d.rows.map(({ r, s }) => {
              if (s) return <ListRow key={s.id} title={s.name} subtitle={s.at.slice(11, 16)} trailing={cap(howBad(s.severity))} onClick={item.canEdit ? () => setSymptom(s) : undefined} />;
              const def = r && metricDef(data, r.metric);
              if (!r || !def) return null;
              return (
                <ListRow
                  key={r.id}
                  title={def.label}
                  subtitle={dayLine(data, r)}
                  trailing={
                    <>
                      <Measured data={data} r={r} />
                      <span className="text-[15px] font-semibold text-[var(--text)]">{valueOf(data, def, r)}</span>
                    </>
                  }
                  onClick={item.canEdit ? () => onEditEntry(r) : undefined}
                />
              );
            })}
          </List>
        </section>
      ))}
      {rows.length > n && (
        <Button className="mt-4" onClick={() => setN(n + 200)}>
          Older ones
        </Button>
      )}
      <SymptomForm item={item} open={false} editing={symptom} onClose={() => setSymptom(null)} />
    </>
  );
}
