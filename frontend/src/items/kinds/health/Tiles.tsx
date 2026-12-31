import { ChevronLeft, ChevronRight, Moon, Plus } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { Segmented } from "@/components/shared/Segmented";
import { addDays, parseDay } from "@/items/ui/format";

import { NO_QUESTION, questionOf } from "./acts";
import { Chart } from "./Chart";
import type { Item } from "./edit";
import { dayValue, hueOf, lastNight, lineOf, phasesOf, sleepWords, spansOf, tileOf, week, type Night, type Tile } from "./glance";
import { countryFor, lineFor } from "./lines";
import { fmtHours, metricDef } from "./metrics";
import type { Tools } from "./Now";
import { chartOf, explain, rowWords, whereFrom } from "./say";
import { Bars7, Faces7, Line, Nights, Phases, Ranges7, wall } from "./small";
import type { HealthData } from "./types";
import { fromWhere } from "./watch";

export const useLine = (data: HealthData, today: string) => useMemo(() => lineFor(data, countryFor(data), today), [data, today]);

function Label({ data, mid, children }: { data: HealthData; mid: string; children?: React.ReactNode }) {
  const def = metricDef(data, mid);
  const Icon = mid === "sleep" ? Moon : def?.icon;
  return (
    <span className="he-label">
      {Icon && <Icon aria-hidden />}
      {children ?? def?.label}
    </span>
  );
}

/** "6h 12m" with its letters small. */
function Big({ value }: { value: string }) {
  if (!/\d/.test(value)) return <>{value}</>;
  return <>{value.split(/(\d[\d.,/]*)/).map((p, i) => (i % 2 ? p : p.trim() ? <small key={i}>{p}</small> : p))}</>;
}

// ------------------------------------------------------------- the last night

/** The last night, large: how long, from when to when, and what it was made of. */
export function LastNight({ data, night, today }: { data: HealthData; night: Night & { name: string }; today: string }) {
  const parts = phasesOf(night.main);
  const days = useMemo(() => week(data, "sleep", today), [data, today]);
  return (
    <div className="he-night" data-hue="sleep">
      <div className="flex items-end justify-between gap-3">
        <span className="min-w-0">
          <Label data={data} mid="sleep">
            {night.name}
          </Label>
          <b className="he-huge">
            <Big value={fmtHours(night.h)} />
          </b>
        </span>
        {night.main.bed && (
          <span className="he-when">
            <span>Asleep {wall(night.main.bed)}</span>
            <span>Up at {wall(night.main.at)}</span>
          </span>
        )}
      </div>
      <div className="mt-3">{parts.length ? <Phases parts={parts} /> : <Bars7 days={days} letters />}</div>
    </div>
  );
}

// ---------------------------------------------------------------- the tiles

const WIDE = new Set(["steps", "mood", "energy", "exercise", "water"]);

function Picture({ data, mid, today, wide }: { data: HealthData; mid: string; today: string; wide: boolean }) {
  const def = metricDef(data, mid);
  const days = useMemo(() => week(data, mid, today), [data, mid, today]);
  const points = useMemo(() => lineOf(data, mid, today), [data, mid, today]);
  const some = days.some((d) => d.v !== null);
  if (def?.kind === "scale") return some ? <Faces7 days={days} size={wide ? 26 : 18} /> : null;
  if (mid === "steps" || def?.agg === "sum") return some ? <Bars7 days={days} h={wide ? 56 : 36} letters={wide} /> : null;
  if (mid === "bp" || days.some((d) => d.lo !== undefined)) return some ? <Ranges7 days={days} h={44} dot={mid !== "bp"} /> : null;
  return points.length ? <Line points={points} /> : null;
}

function OneTile({ data, mid, t, today, wide, on, onOpen }: { data: HealthData; mid: string; t: Tile; today: string; wide: boolean; on: boolean; onOpen: () => void }) {
  return (
    <button type="button" className="he-tile" data-hue={hueOf(mid)} data-wide={wide || undefined} data-on={on || undefined} aria-pressed={on || undefined} onClick={onOpen}>
      <span className="he-tile-top">
        <Label data={data} mid={mid}>
          {mid === "resting_hr" && !wide ? "Resting heart" : undefined}
        </Label>
        {wide && <span className="he-second">{t.second}</span>}
      </span>
      <b className="he-num">
        <Big value={t.value} />
      </b>
      <span className="he-pic">
        <Picture data={data} mid={mid} today={today} wide={wide} />
      </span>
      {!wide && <span className="he-second">{t.second}</span>}
    </button>
  );
}

/** What they keep an eye on: a tile for each that has something, and a way to begin with the rest. */
export function Tiles({ item, mids, more, today, open, onOpen, tools }: { item: Item; mids: string[]; more: string[]; today: string; open: string | null; onOpen: (m: string) => void; tools: Tools }) {
  const { data } = item;
  const line = useLine(data, today);
  const [all, setAll] = useState(false);
  const { tiles, empty, rest } = useMemo(() => {
    const make = (list: string[]) => list.map((m) => [m, tileOf(data, m, today, line)] as const);
    const main = make(mids);
    return { tiles: main.filter((x): x is [string, Tile] => !!x[1]), empty: main.filter((x) => !x[1]).map(([m]) => m), rest: make(more).filter((x): x is [string, Tile] => !!x[1]) };
  }, [data, mids, more, today, line]);
  const shown = all || (open !== null && rest.some(([m]) => m === open)) ? [...tiles, ...rest] : tiles;
  // A narrow one that would stand alone takes the whole width.
  const wides = new Set<string>();
  let left: string | null = null;
  for (const [m] of shown) {
    if (WIDE.has(m)) wides.add(m);
    else left = left ? null : m;
  }
  if (left) wides.add(left);
  return (
    <>
      {shown.length > 0 && (
        <div className="he-tiles">
          {shown.map(([m, t]) => (
            <OneTile key={m} data={data} mid={m} t={t} today={today} wide={wides.has(m)} on={open === m} onOpen={() => onOpen(m)} />
          ))}
        </div>
      )}
      <div className="he-links">
        {rest.length > 0 && (
          <button type="button" aria-expanded={shown.length > tiles.length} onClick={() => setAll((a) => !a)}>
            {shown.length > tiles.length ? "Less" : `${rest.length} more, now and then`}
          </button>
        )}
        {item.canEdit &&
          empty.map((m) => (
            <button key={m} type="button" onClick={() => tools.log(m)}>
              <Plus aria-hidden />
              {metricDef(data, m)?.label}
            </button>
          ))}
        {item.canEdit && (
          <button type="button" onClick={tools.follow}>
            {empty.length ? "Choose what's here" : (<><Plus aria-hidden />Follow something else</>)}
          </button>
        )}
      </div>
    </>
  );
}

// ------------------------------------------------------------- one, opened

const RANGES = [
  { value: "7", label: "Week" },
  { value: "30", label: "Month" },
  { value: "90", label: "3 months" },
  { value: "365", label: "Year" },
];

/** One of them with its history: over the page on a phone, beside the tiles on a computer. */
export function Opened({ item, mid, today, wide, macros, doctor, tools }: { item: Item; mid: string; today: string; wide: boolean; macros: boolean; doctor: string; tools: Tools }) {
  const { data } = item;
  const line = useLine(data, today);
  const [range, setRange] = useState("30");
  const days = Number(range);
  const w = useMemo(() => rowWords(data, mid, today, line), [data, mid, today, line]);
  const t = useMemo(() => tileOf(data, mid, today, line), [data, mid, today, line]);
  const night = useMemo(() => (mid === "sleep" ? lastNight(data, today) : null), [data, mid, today]);
  const spans = useMemo(() => (mid === "sleep" && days <= 90 ? spansOf(data, days, today) : null), [data, mid, days, today]);
  const dayList = useMemo(() => Array.from({ length: days }, (_, i) => addDays(today, i - days + 1)), [days, today]);
  const chart = useMemo(() => (spans ? null : chartOf(data, mid, days, today, line)), [data, mid, days, today, line, spans]);
  if (!w) return null;
  const has = !!t;
  const typed = !["exercise", "heart"].includes(mid) && !(mid === "water" && macros);
  const words = [mid === "sleep" ? sleepWords(data, today) : "", explain(data, mid, today, line)].filter(Boolean).join(" ") || (has ? "" : "Write the first one down, and it starts here.");
  const where = !has ? "" : night ? fromWhere(data, night.main) : whereFrom(data, mid);
  return (
    <section className="he-opened" data-hue={hueOf(mid)} aria-label={w.name}>
      {night ? (
        <LastNight data={data} night={night} today={today} />
      ) : (
        has && (
          <div className="flex items-end justify-between gap-3">
            <span className="min-w-0">
              <Label data={data} mid={mid} />
              <b className="he-huge">
                <Big value={t.value} />
              </b>
            </span>
            <span className="he-when">{t.second}</span>
          </div>
        )
      )}
      {words && <p className="he-words">{words}</p>}
      {has && (
        <>
          <Segmented label="How far back" value={range} onChange={setRange} options={RANGES} className="mb-5 mt-5 w-full" />
          {spans ? (
            <Nights key={range} spans={spans.spans} top={spans.top} bottom={spans.bottom} days={dayList} h={wide ? 230 : 220} says={(d) => dayValue(data, "sleep", d)} />
          ) : (
            chart && <Chart data={chart} height={wide ? 240 : 210} label={`${w.name}, the last ${days} days`} />
          )}
          {where && <p className="he-from mt-2">{where.replace(/\.?$/, ".")}</p>}
        </>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {item.canEdit && typed && <Button onClick={() => tools.log(mid)}>{mid === "sleep" ? "Add a night" : "Log"}</Button>}
        {has && <Button onClick={() => tools.entries(mid)}>{mid === "sleep" ? "All nights" : "All entries"}</Button>}
        {has && item.canEdit && !NO_QUESTION.has(mid) && <Button onClick={() => tools.question(questionOf(mid, w))}>{doctor ? `Question for ${doctor}` : "Question for a doctor"}</Button>}
        {has && <Button onClick={() => tools.ask(`What changed with my ${w.name.toLowerCase()} lately?`)}>What changed?</Button>}
      </div>
    </section>
  );
}

// ------------------------------------------------------------- the week

/** The week lined up: what one night did to the next day. Press a day for its numbers. */
export function Week({ item, mids, today, tools }: { item: Item; mids: string[]; today: string; tools: Tools }) {
  const { data } = item;
  const [back, setBack] = useState(0);
  const [on, setOn] = useState(6);
  const end = addDays(today, -7 * back);
  const start = addDays(end, -6);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const rows = useMemo(() => mids.map((m) => ({ m, days: week(data, m, end) })).filter((r) => r.days.some((d) => d.v !== null)), [data, mids, end]);
  const spans = useMemo(() => {
    // In the past the scale stays what those days need.
    const s = spansOf(data, 7 * back + 7, today);
    const inside = s?.spans.filter((x) => x.day >= start && x.day <= end) ?? [];
    return inside.length ? { spans: inside, top: Math.min(...inside.map((x) => x.from)), bottom: Math.max(...inside.map((x) => x.to)) } : null;
  }, [data, back, today, start, end]);
  const name = (d: string) => parseDay(d).toLocaleDateString("en-GB", { day: "numeric", month: "long" });
  return (
    <section className="he-week" aria-label="Your week">
      <div className="flex items-center gap-1">
        <h2 className="he-title min-w-0 flex-1 !text-[19px]">{back ? `${name(start)} to ${name(end)}` : "The last 7 days"}</h2>
        <IconButton label="A week earlier" icon={ChevronLeft} onClick={() => setBack((b) => b + 1)} />
        <IconButton label="A week later" icon={ChevronRight} disabled={!back} onClick={() => setBack((b) => Math.max(0, b - 1))} />
      </div>
      <div className="relative">
        <div className="he-column" style={{ left: `${(on / 7) * 100}%` }} aria-hidden />
        <div className="he-7 relative">
          {days.map((d, i) => (
            <button key={d} type="button" className="he-day" aria-pressed={i === on} aria-label={parseDay(d).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })} onClick={() => setOn(i)}>
              {parseDay(d).toLocaleDateString(undefined, { weekday: "short" })}
              <b>{Number(d.slice(8))}</b>
            </button>
          ))}
        </div>
        {rows.map(({ m, days: ds }) => {
          const def = metricDef(data, m);
          return (
            <div key={`${m}${back}`} className="he-weekrow" data-hue={hueOf(m)}>
              <button type="button" onClick={() => tools.open(m)}>
                <Label data={data} mid={m} />
                <b>{dayValue(data, m, days[on]) || <span className="text-[var(--text-muted)]">Nothing</span>}</b>
              </button>
              {m === "sleep" && spans ? (
                <Nights spans={spans.spans} top={spans.top} bottom={spans.bottom} days={days} h={92} scale={false} on={on} />
              ) : def?.kind === "scale" ? (
                <Faces7 days={ds} size={26} on={on} />
              ) : m === "sleep" || m === "steps" || def?.agg === "sum" ? (
                <Bars7 days={ds} on={on} />
              ) : (
                <Ranges7 days={ds} h={52} dot={m !== "bp"} on={on} />
              )}
            </div>
          );
        })}
        {!rows.length && <p className="py-10 text-center text-[15px] text-[var(--text-muted)]">Nothing written down in these days.</p>}
      </div>
    </section>
  );
}
