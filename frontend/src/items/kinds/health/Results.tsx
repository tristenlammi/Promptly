import { FileText, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { Button } from "@/components/shared/Button";
import { Select } from "@/components/shared/Field";
import { Segmented } from "@/components/shared/Segmented";
import { prefersReducedMotion } from "@/components/shared/usePresence";

import type { Item } from "./edit";
import { LabForm } from "./forms";
import { gauge, historyOf, labWords, outside, rangeWords, reports, sameUnit, shown } from "./labs";
import { Grow, type Tools } from "./Now";
import { dayWords } from "./say";
import type { LabResult } from "./types";
import { todayISO } from "./zone";

/** The bar with the lab's own range on it, and a dot for the result. */
function Gauge({ l }: { l: LabResult }) {
  const g = gauge(l);
  if (!g) return <span className="he-gauge" data-none />;
  return (
    <span className="he-gauge" data-out={outside(l) || undefined} aria-hidden>
      <i style={{ left: `${g.from}%`, right: `${100 - g.to}%` }} />
      <b style={{ left: `${g.at}%` }} />
    </span>
  );
}

const SHOWN = 6;

export function Results({ item, hit, doctor, tools }: { item: Item; hit: string | null; doctor: string; tools: Tools }) {
  const { data } = item;
  const today = todayISO();
  const all = useMemo(() => reports(data), [data]);
  const found = useMemo(() => (hit ? data.labs.find((l) => l.id === hit) : undefined), [data.labs, hit]);
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<LabResult | null>(null);

  useEffect(() => {
    if (!found) return;
    setPicked(found.day);
    setOpen(found.id);
    const t = window.setTimeout(() => document.getElementById(`he-lab-${found.id}`)?.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" }), 250);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hit]);

  const at = all.find((r) => r.day === picked) ?? all[0];
  const out = at?.rows.filter(outside) ?? [];
  const inn = at?.rows.filter((l) => !outside(l) && rangeWords(l)) ?? [];
  const rest = at?.rows.filter((l) => !outside(l) && !rangeWords(l)) ?? [];
  const ranged = at?.rows.filter((l) => rangeWords(l) || outside(l)).length ?? 0;
  const short = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("en-GB", { month: "short", year: "numeric" });

  const row = (l: LabResult) => {
    const on = open === l.id;
    const past = on ? historyOf(data, l) : [];
    return (
      <div key={l.id} id={`he-lab-${l.id}`} className="he-m" data-open={on || undefined}>
        <button type="button" className="he-row he-lab" aria-expanded={on} onClick={() => setOpen(on ? null : l.id)}>
          <b>{l.test}</b>
          <Gauge l={l} />
          <span className="he-val" data-words={l.value === null || undefined}>
            {shown(l)}
            {l.value !== null && l.unit && <small>{l.unit}</small>}
          </span>
        </button>
        <Grow open={on}>
          <div className="he-body">
            <p>{labWords(data, l, today)}</p>
            {l.note && <p className="mt-1 text-[var(--text-muted)]">{l.note}</p>}
            {past.length > 1 && (
              <div className="he-hist">
                {past.slice(0, SHOWN).map((x) => (
                  <div key={x.id}>
                    <span>{dayWords(x.day, today)}</span>
                    {sameUnit(x, l) ? <Gauge l={x} /> : <em>In another unit</em>}
                    <b>{sameUnit(x, l) ? shown(x) : `${shown(x)} ${x.unit}`}</b>
                  </div>
                ))}
                {past.length > SHOWN && <p className="he-from">And {past.length - SHOWN} before that</p>}
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {item.canEdit && outside(l) && (
                <Button onClick={() => tools.question(`${l.test} was ${shown(l)}${l.value !== null && l.unit ? ` ${l.unit}` : ""} on ${dayWords(l.day, today)}. Should we do anything about it?`)}>{doctor ? `Question for ${doctor}` : "Question for a doctor"}</Button>
              )}
              {past.length > 1 && <Button onClick={() => tools.ask(`How has my ${l.test} changed over the years?`)}>Over the years</Button>}
              {item.canEdit && <Button onClick={() => setEditing(l)}>Correct it</Button>}
            </div>
          </div>
        </Grow>
      </div>
    );
  };

  const add = item.canEdit && (
    <div className="mt-4 flex flex-wrap gap-2">
      <Button leftIcon={<Plus className="h-4 w-4" />} onClick={tools.attach}>
        Add a report
      </Button>
      <Button onClick={() => setAdding(true)}>Write one down</Button>
    </div>
  );
  const form = <LabForm item={item} open={adding} editing={editing} day={at?.day} onClose={() => (setAdding(false), setEditing(null))} />;

  if (!at)
    return (
      <>
        <h2 className="he-title">Test results</h2>
        <p className="he-sub">Attach the report from the lab, and each result is here with the lab's own range, the ones from before and the report itself.</p>
        {add}
        {form}
      </>
    );
  return (
    <>
      <h2 className="he-title">
        {at.title}, {dayWords(at.day, today)}
      </h2>
      <p className="he-sub">{!ranged ? `${at.rows.length} result${at.rows.length === 1 ? "" : "s"}.` : out.length ? `${ranged - out.length} of ${ranged} are inside the lab's range.` : ranged === 1 ? "Inside the lab's range." : `All ${ranged} are inside the lab's range.`}</p>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {all.length > 3 ? (
          <Select aria-label="Which report" className="!w-auto" value={at.day} onChange={(e) => setPicked(e.target.value)}>
            {all.map((r) => (
              <option key={r.day} value={r.day}>
                {dayWords(r.day, today)}, {r.title.toLowerCase()}
              </option>
            ))}
          </Select>
        ) : all.length > 1 ? (
          <Segmented label="Which report" value={at.day} onChange={setPicked} options={all.map((r) => ({ value: r.day, label: all.filter((x) => short(x.day) === short(r.day)).length > 1 ? dayWords(r.day, today, true) : short(r.day) }))} />
        ) : (
          <span />
        )}
        {at.files.map((f) => (
          <Link key={f.id} to={`/files/f/${f.id}`} className="he-open" title={f.name}>
            <FileText aria-hidden />
            {at.files.length > 1 ? f.name : "Open the report"}
          </Link>
        ))}
        {!at.files.length && at.source && <span className="text-sm text-[var(--text-muted)]">From {at.source}</span>}
      </div>
      {out.length > 0 && (
        <>
          <h3 className="he-h !mt-2">Outside the range</h3>
          <div className="ui-list">{out.map(row)}</div>
        </>
      )}
      {inn.length > 0 && (
        <>
          {out.length > 0 && <h3 className="he-h">Inside the range</h3>}
          <div className="ui-list">{inn.map(row)}</div>
        </>
      )}
      {rest.length > 0 && (
        <>
          {ranged > 0 && <h3 className="he-h">Without a range</h3>}
          <div className="ui-list">{rest.map(row)}</div>
        </>
      )}
      {add}
      {form}
    </>
  );
}
