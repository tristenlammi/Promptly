import { ChevronLeft, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { IconButton } from "@/components/shared/IconButton";
import { addDays, parseDay } from "@/items/ui/format";

import type { Item } from "./edit";
import { tell } from "./edit";
import { cycleForecast } from "./metrics";
import { Grow } from "./Grow";
import { dayWords } from "./say";
import type { Flow, PeriodDay } from "./types";
import { todayISO } from "./zone";

const FLOWS: { value: Flow; label: string }[] = [
  { value: "spotting", label: "Spotting" },
  { value: "light", label: "Light" },
  { value: "medium", label: "Medium" },
  { value: "heavy", label: "Heavy" },
];
const byDay = (a: PeriodDay, b: PeriodDay) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0);

export function Cycle({ item }: { item: Item }) {
  const { data } = item;
  const today = todayISO();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [pick, setPick] = useState<string | null>(item.canEdit ? today : null);
  const fc = useMemo(() => cycleForecast(data.periods, today), [data.periods, today]);
  const flows = useMemo(() => new Map(data.periods.map((p) => [p.day, p.flow])), [data.periods]);
  const first = parseDay(`${month}-01`);
  const lead = (first.getDay() + 6) % 7;
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const cells = Array.from({ length: lead + days }, (_, i) => (i < lead ? null : `${month}-${String(i - lead + 1).padStart(2, "0")}`));
  const guessed = (d: string) => !!fc && d >= fc.nextPeriod && d < addDays(fc.nextPeriod, fc.avgPeriod);
  const fertile = (d: string) => !!fc && d >= fc.fertile[0] && d <= fc.fertile[1];
  const shift = (n: number) => {
    const d = new Date(first);
    d.setMonth(d.getMonth() + n);
    setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  };
  const write = (list: PeriodDay[], said: string) => {
    const touched = new Set(list.map((p) => p.day));
    const was = data.periods.filter((p) => touched.has(p.day)).map((p) => ({ ...p }));
    const put = (rows: PeriodDay[]) =>
      item.update((d) => {
        d.periods = [...d.periods.filter((p) => !touched.has(p.day)), ...rows.map((r) => ({ ...r }))].sort(byDay);
      });
    put(list);
    tell(said, () => put(was));
  };
  const one = (day: string, flow: Flow) => {
    if (flows.get(day) === flow) {
      const was = flow;
      item.update((d) => void (d.periods = d.periods.filter((p) => p.day !== day)));
      tell(`${dayWords(day, today)} taken out`, () => item.update((d) => void (d.periods = [...d.periods.filter((p) => p.day !== day), { day, flow: was }].sort(byDay))));
    } else write([{ day, flow }], `Period, ${dayWords(day, today)}`);
  };
  const began = (day: string) => {
    const out: PeriodDay[] = [];
    for (let i = 0; i < (fc?.avgPeriod ?? 5); i++) {
      const d = addDays(day, i);
      if (d > today) break;
      if (!flows.has(d)) out.push({ day: d, flow: i === 0 || i > 2 ? "light" : "medium" });
    }
    write(out, `Period from ${dayWords(day, today)}`);
  };
  const next = fc ? (fc.daysUntilNext > 0 ? `The next one in about ${fc.daysUntilNext} day${fc.daysUntilNext === 1 ? "" : "s"}, ${dayWords(fc.nextPeriod, today)}.` : fc.daysUntilNext === 0 ? "The next one is expected today." : `Expected ${dayWords(fc.nextPeriod, today)}, ${-fc.daysUntilNext} day${fc.daysUntilNext === -1 ? "" : "s"} ago.`) : "";

  return (
    <>
      <h2 className="he-title">{fc ? (fc.inPeriod ? `Period, day ${fc.cycleDay}` : `Cycle day ${fc.cycleDay}`) : "Cycle"}</h2>
      <p className="he-sub">{fc ? `${next} Usually ${fc.avgCycle} days, with ${fc.avgPeriod} days of period.` : "Tap the days you had your period. After two or three it can say when the next one is due."}</p>
      <div className="ui-list px-3 pb-4 pt-2">
        <div className="flex items-center justify-between !border-0">
          <IconButton label="The month before" icon={ChevronLeft} onClick={() => shift(-1)} />
          <span className="text-[15px] font-semibold">{first.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</span>
          <IconButton label="The month after" icon={ChevronRight} disabled={month >= addDays(today, 62).slice(0, 7)} onClick={() => shift(1)} />
        </div>
        <div className="he-cal !border-0">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
            <span key={d}>{d}</span>
          ))}
          {cells.map((d, i) =>
            d ? (
              <button
                key={d}
                type="button"
                disabled={!item.canEdit || d > today}
                aria-pressed={pick === d}
                data-flow={flows.get(d)}
                data-guess={(!flows.has(d) && guessed(d)) || undefined}
                data-fertile={(!flows.has(d) && fertile(d)) || undefined}
                data-today={d === today || undefined}
                aria-label={`${dayWords(d, today)}${flows.has(d) ? `, period, ${flows.get(d)}` : guessed(d) ? ", period expected" : fertile(d) ? ", perhaps fertile" : ""}`}
                onClick={() => setPick(pick === d ? null : d)}
              >
                {Number(d.slice(8))}
              </button>
            ) : (
              <i key={i} />
            ),
          )}
        </div>
        <Grow open={!!pick && item.canEdit}>
          {pick && (
            <div className="px-1 pt-3">
              <p className="mb-2 text-sm text-[var(--text-muted)]">Period on {pick === today ? "today" : dayWords(pick, today)}</p>
              <div className="flex flex-wrap gap-2">
                {FLOWS.map((f) => (
                  <Chip key={f.value} active={flows.get(pick) === f.value} onClick={() => one(pick, f.value)}>
                    {f.label}
                  </Chip>
                ))}
                {!flows.has(pick) && <Button onClick={() => began(pick)}>It began this day</Button>}
              </div>
            </div>
          )}
        </Grow>
      </div>
      <p className="he-from mt-3">
        <i className="he-key" data-guess /> Expected <i className="he-key ml-3" data-fertile /> Perhaps fertile. Both are guesses from the ones before, and no protection against pregnancy.
      </p>
    </>
  );
}
