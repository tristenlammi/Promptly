import { Watch } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { List, ListRow } from "@/components/shared/ListRow";

import { insertReading, tell, type Item } from "./edit";
import { Entry } from "./Entry";
import { metricDef } from "./metrics";
import { ago, phases, valueOf } from "./say";
import type { HealthData, Reading } from "./types";
import { fromWhere, measured, rowsOf, takeOut } from "./watch";
import { todayISO } from "./zone";

const PAGE = 60;

/** The one small mark for what the person didn't type. */
export function Measured({ data, r }: { data: HealthData; r: Reading }) {
  if (!measured(r)) return null;
  const from = fromWhere(data, r);
  return <Watch role="img" aria-label={from} className="inline h-3.5 w-3.5 text-[var(--text-muted)]" />;
}

/** What it says under a value: when, and what was written with it. */
function about(data: HealthData, r: Reading): string {
  return [ago(r.at.slice(0, 10), todayISO()), dayLine(data, r)].filter(Boolean).join(", ");
}

export function dayLine(data: HealthData, r: Reading): string {
  const time = r.id.includes(":") ? "" : r.at.slice(11, 16);
  const night = r.metric === "sleep" && r.bed ? `${r.bed.slice(11, 16)} to ${time}` : time;
  const context = r.context && r.context !== "random" ? { fasting: "fasting", pre_meal: "before a meal", post_meal: "after a meal", bedtime: "at bedtime" }[r.context] : "";
  return [night, r.pulse ? `pulse ${r.pulse}` : "", context, r.what, phases(r), r.src === "journal" ? fromWhere(data, r).toLowerCase() : "", r.note].filter(Boolean).join(", ");
}

export function dropReading(item: Item, r: Reading, label: string): void {
  const before = structuredClone(item.data.watch?.[r.at.slice(0, 10)]);
  const own = item.data.readings.some((x) => x.id === r.id);
  item.update((d) => takeOut(d, r.id));
  tell(`${label} removed`, () =>
    item.update((d) => {
      d.gone = (d.gone ?? []).filter((x) => x !== r.id);
      if (own) insertReading(d, structuredClone(r));
      else if (before) d.watch = { ...(d.watch ?? {}), [r.at.slice(0, 10)]: structuredClone(before) };
    }),
  );
}

/** Everything there is of one thing, the newest first. */
export function EntriesSheet({ item, metric, onClose, onEdit, onLog }: { item: Item; metric: string | null; onClose: () => void; onEdit: (r: Reading) => void; onLog: (metric: string) => void }) {
  const { data } = item;
  const [n, setN] = useState(PAGE);
  const def = metric ? metricDef(data, metric) : null;
  const rows = useMemo(() => (metric ? [...rowsOf(data, metric)].reverse() : []), [data, metric]);
  const typed = !!metric && !["exercise", "heart"].includes(metric);
  return (
    <Dialog
      open={!!metric}
      onClose={() => {
        setN(PAGE);
        onClose();
      }}
      title={def?.label}
      description={rows.length ? `${rows.length.toLocaleString()} ${rows.length === 1 ? "entry" : "entries"}` : undefined}
      widthClass="max-w-[460px]"
      footer={
        item.canEdit && typed ? (
          <Button block onClick={() => metric && onLog(metric)}>
            Add one
          </Button>
        ) : undefined
      }
    >
      {def && (
        <List>
          {rows.slice(0, n).map((r) => (
            <ListRow
              key={r.id}
              title={<span className="tabular-nums">{valueOf(data, def, r)}</span>}
              subtitle={about(data, r)}
              trailing={<Measured data={data} r={r} />}
              onClick={item.canEdit ? () => onEdit(r) : undefined}
            />
          ))}
        </List>
      )}
      {rows.length > n && (
        <Button variant="ghost" block className="mt-2" onClick={() => setN(n + 200)}>
          Older ones
        </Button>
      )}
    </Dialog>
  );
}

/** Change or remove one entry. What a watch sent can go too; it isn't sent again. */
export function EditEntry({ item, reading, onClose }: { item: Item; reading: Reading | null; onClose: () => void }) {
  const def = reading ? metricDef(item.data, reading.metric) : null;
  const typed = !!reading && !["exercise", "heart"].includes(reading.metric);
  return (
    <Dialog
      open={!!reading}
      onClose={onClose}
      title={def?.label}
      description={reading && measured(reading) ? `${fromWhere(item.data, reading)}${typed ? ". Change it, and yours counts." : "."}` : undefined}
      widthClass="max-w-[460px]"
    >
      {reading && def && (
        <>
          {typed ? <Entry key={reading.id} item={item} metric={reading.metric} editing={reading} onDone={onClose} /> : <p className="he-big">{valueOf(item.data, def, reading)}</p>}
          <Button
            variant="ghost"
            block
            className="mt-1 !text-[var(--danger-ink)]"
            onClick={() => {
              dropReading(item, reading, `${def.label}, ${valueOf(item.data, def, reading)}`);
              onClose();
            }}
          >
            Remove
          </Button>
        </>
      )}
    </Dialog>
  );
}
