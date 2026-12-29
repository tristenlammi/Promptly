import { ArrowDown, ArrowUp } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { IconButton } from "@/components/shared/IconButton";
import { Segmented } from "@/components/shared/Segmented";
import { Toggle } from "@/components/shared/Toggle";

import { ConnectWatch } from "./Connect";
import type { Item } from "./edit";
import { allMetrics, metricDef, type MetricDef } from "./metrics";
import type { Settings } from "./types";
import { allRows } from "./watch";

/** What stands on Now, in which order. The first five are always in sight. */
export function FollowSheet({ item, open, onClose, macros }: { item: Item; open: boolean; onClose: () => void; macros: boolean }) {
  const { data } = item;
  const tiles = data.settings.today_tiles;
  const rows = allRows(data);
  const on = tiles.map((id) => metricDef(data, id)).filter((m): m is MetricDef => !!m && !(m.id === "water" && macros));
  const others = [...allMetrics(data), ...["exercise", "heart"].filter((id) => rows[id]).map((id) => metricDef(data, id) as MetricDef)].filter((m) => !tiles.includes(m.id) && !(m.id === "water" && macros));
  // What they've written down before, first.
  others.sort((a, b) => Number(!!rows[b.id]) - Number(!!rows[a.id]));
  const move = (id: string, by: number) =>
    item.update((d) => {
      const t = d.settings.today_tiles;
      const seen = t.filter((x) => on.some((m) => m.id === x));
      const i = t.indexOf(id);
      const j = t.indexOf(seen[seen.indexOf(id) + by]);
      if (i >= 0 && j >= 0) [t[i], t[j]] = [t[j], t[i]];
    });
  const line = (m: MetricDef, i: number) => (
    <div key={m.id} className="ui-row">
      <m.icon className="h-5 w-5 shrink-0 text-[var(--text-muted)]" aria-hidden />
      <span className="ui-row-title min-w-0 flex-1">{m.label}</span>
      {i >= 0 && on.length > 1 && (
        <>
          <IconButton label={`${m.label} up`} icon={ArrowUp} disabled={i === 0} onClick={() => move(m.id, -1)} />
          <IconButton label={`${m.label} down`} icon={ArrowDown} disabled={i === on.length - 1} onClick={() => move(m.id, 1)} />
        </>
      )}
      <Toggle
        label={m.label}
        checked={i >= 0}
        onChange={(v) =>
          item.update((d) => {
            const t = d.settings.today_tiles.filter((x) => x !== m.id);
            d.settings.today_tiles = v && t.length < 24 ? [...t, m.id] : t;
          })
        }
      />
    </div>
  );
  return (
    <Dialog open={open} onClose={onClose} title="What you keep an eye on" description="The first five are always in sight." widthClass="max-w-[460px]">
      {on.length > 0 && <div className="ui-list">{on.map(line)}</div>}
      <div className={on.length ? "ui-list mt-4" : "ui-list"}>{others.map((m) => line(m, -1))}</div>
    </Dialog>
  );
}

const CHOICES = ["weight", "bp", "sleep", "mood", "steps", "glucose"];

/**
 * A new person: what would they like to keep an eye on? Nothing else is asked.
 * Height and birthday come up when something needs them, goals when they want one.
 */
export function Welcome({ item, go }: { item: Item; go: (tab: string) => void }) {
  const { data } = item;
  const s = data.settings;
  const [picked, setPicked] = useState<string[]>([]);
  const [units, setUnits] = useState<"kg" | "lb">(s.weight_unit);
  const flip = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const start = () => {
    const us = units === "lb";
    const patch: Partial<Settings> = units === s.weight_unit ? {} : us ? { weight_unit: "lb", length_unit: "in", glucose_unit: "mgdl", temp_unit: "f", water_unit: "oz" } : { weight_unit: "kg", length_unit: "cm", glucose_unit: "mmol", temp_unit: "c", water_unit: "ml" };
    item.update((d) => {
      Object.assign(d.settings, patch, { onboarded: true, cycle_tracking: d.settings.cycle_tracking || picked.includes("cycle") });
      const own = picked.filter((p) => CHOICES.includes(p));
      d.settings.today_tiles = [...new Set([...d.settings.today_tiles, ...own])];
    });
    if (picked[0] === "medicines") go("medicines");
    else if (picked[0] === "results") go("results");
  };
  const choice = (id: string, label: string) => (
    <button key={id} type="button" className="he-pick" aria-pressed={picked.includes(id)} onClick={() => flip(id)}>
      {label}
    </button>
  );
  return (
    <div className="mx-auto max-w-[560px]">
      <h2 className="he-say">What would you like to keep an eye on?</h2>
      <p className="mb-5 text-[15px] text-[var(--text-muted)]">Two or three is plenty. You can change it any time.</p>
      <div className="he-picks" role="group" aria-label="What to keep an eye on">
        {CHOICES.map((id) => choice(id, metricDef(data, id)?.label ?? id))}
        {choice("medicines", "Medicines")}
        {choice("results", "Test results")}
        {choice("feel", "How I feel")}
        {choice("cycle", "My cycle")}
      </div>
      <div className="mt-5 flex items-center justify-between gap-3">
        <span className="text-[15px]">You measure in</span>
        <Segmented label="You measure in" value={units} onChange={setUnits} options={[{ value: "kg", label: "kg and cm" }, { value: "lb", label: "lb and inches" }]} />
      </div>
      <Button variant={picked.length ? "primary" : "secondary"} size="lg" block className="mt-6" onClick={start}>
        {picked.length ? "Start" : "Just look around"}
      </Button>
      <ConnectWatch />
      <p className="mt-5 text-sm text-[var(--text-muted)]">Everything stays on this server, and only you see it unless you share it. Health keeps your records. It isn't a doctor, and for anything urgent call your local emergency number.</p>
    </div>
  );
}
