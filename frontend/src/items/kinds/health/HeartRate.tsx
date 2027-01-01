import { ChevronLeft, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { Segmented } from "@/components/shared/Segmented";
import { addDays } from "@/items/ui/format";

import { useDetail, type HeartDay } from "./api";
import { Chart } from "./Chart";
import type { Item } from "./edit";
import { minutes, week, weekdayWords } from "./glance";
import type { Tools } from "./Now";
import { chartOf, whereFrom } from "./say";
import { Ranges7 } from "./small";
import { useLine } from "./Tiles";
import { aMove, clock, DAY, heartDays, stretches } from "./through";
import { Beats, Small } from "./Drawn";

const BACK = [
  { value: "1", label: "Day" },
  { value: "7", label: "Week" },
  { value: "30", label: "Month" },
  { value: "365", label: "Year" },
];
const ZONE = { resting: "Resting", light: "Light", moderate: "Moderate", hard: "Hard" };

function Zones({ zones }: { zones: NonNullable<HeartDay["zones"]> }) {
  const some = zones.filter((z) => z.minutes > 0);
  return (
    <section>
      <h3 className="he-h">Time in each zone</h3>
      <div className="he-small-card">
        <div className="he-zones" aria-hidden>
          {some.map((z) => (
            <i key={z.id} data-z={z.id} style={{ flexGrow: z.minutes }} />
          ))}
        </div>
        <dl className="he-legend">
          {zones.map((z) => (
            <div key={z.id} title={z.high ? (z.low ? `${z.low} to ${z.high}` : `Up to ${z.high}`) : `From ${z.low}`}>
              <dt>
                <i data-z={z.id} aria-hidden />
                {ZONE[z.id]}
              </dt>
              <dd>{minutes(z.minutes)}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

/** Heart rate: a day by the minute, and how the days before compare. */
export function HeartPage({ item, today, own, wide, tools }: { item: Item; today: string; own: boolean; wide: boolean; tools: Tools }) {
  const { data } = item;
  const days = useMemo(() => heartDays(data, today), [data, today]);
  const [range, setRange] = useState("1");
  const [picked, setPicked] = useState<string | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const i = picked && days.includes(picked) ? days.indexOf(picked) : days.length - 1;
  const day = days[i] ?? today;
  const got = useDetail(day, own, item.revision);
  const bands = useMemo(() => stretches(data, day), [data, day]);
  const seven = useMemo(() => {
    const rest = week(data, "resting_hr", day);
    return week(data, "heart", day).map((d, n) => (d.v === null ? d : { ...d, v: rest[n].v ?? d.v }));
  }, [data, day]);
  const line = useLine(data, today);
  const chart = useMemo(() => (range === "1" ? null : chartOf(data, "heart", Number(range), today, line)), [data, range, today, line]);

  const beats = got?.heart ?? null;
  const h = got?.heart_day ?? null;
  const own_ = data.watch?.[day];
  const [low, high, rest] = [h?.low ?? own_?.heart?.low, h?.high ?? own_?.heart?.high, h?.resting ?? own_?.resting_hr?.v];
  const last = at ?? (day === today ? (h?.last?.at ?? null) : null);
  const inside = last === null ? undefined : [...bands].reverse().find((b) => last >= b.from && last <= b.to);
  const big = last !== null && beats ? beats[last] : (own_?.heart?.v ?? rest);
  const name = day === today ? "Today" : day === addDays(today, -1) ? "Yesterday" : weekdayWords(day, today);
  const step = (to: number) => {
    setPicked(days[to]);
    setAt(null);
  };

  return (
    <section className="he-opened" data-hue="heart" aria-label="Heart rate">
      <Segmented label="How far back" value={range} onChange={setRange} options={BACK} className="w-full" />
      {range === "1" ? (
        <>
          <div className="he-step">
            <IconButton label="The day before" icon={ChevronLeft} disabled={i <= 0} onClick={() => step(i - 1)} />
            <b aria-live="polite">{name}</b>
            <IconButton label="The day after" icon={ChevronRight} disabled={i >= days.length - 1} onClick={() => step(i + 1)} />
          </div>
          {big != null && (
            <div className="flex items-end justify-between gap-3">
              <b className="he-huge">
                {Math.round(big)} <small>bpm</small>
              </b>
              <span className="he-when">
                <span>{last !== null && beats ? `At ${clock(last)}` : own_?.heart ? "On average" : "At rest"}</span>
                {inside && last !== null && <span>{inside.hue === "sleep" ? "Asleep" : `During ${aMove(inside.what)}`}</span>}
              </span>
            </div>
          )}
          {beats && (
            <div key={day} className="he-in mt-5">
              <Beats values={beats} of={DAY} h={wide ? 240 : 212} bands={bands} ticks dot={day === today ? h?.last?.at : null} on={at} onAt={setAt} label={`Heart rate, ${name.toLowerCase()}, from ${low} to ${high}`} />
              {bands.length > 0 && (
                <div className="he-bandkey">
                  {bands.some((b) => b.hue === "sleep") && (
                    <span>
                      <i data-band="sleep" aria-hidden />
                      Asleep
                    </span>
                  )}
                  {bands
                    .filter((b) => b.hue === "move")
                    .slice(0, 4)
                    .map((b) => (
                      <span key={b.from}>
                        <i data-band="move" aria-hidden />
                        {b.what}, {Math.round(b.to - b.from)} min
                      </span>
                    ))}
                </div>
              )}
            </div>
          )}
          {h?.say && <p className="he-words">{h.say}</p>}
          {got && !beats && own_?.heart && day >= addDays(today, -6) && <p className="he-from mt-4">Only this day's own numbers are here. For every minute of it, your phone needs the newest Promptly.</p>}
          <div className="he-cards mt-4" data-three>
            {rest != null && (
              <Small name="Resting" note={h?.usual_resting ? `Usually ${Math.round(h.usual_resting)}` : undefined} onClick={() => tools.open("resting_hr")}>
                {Math.round(rest)}
              </Small>
            )}
            {low != null && (
              <Small name="Lowest" note={h?.low_at !== undefined ? `At ${clock(h.low_at)}` : undefined}>
                {Math.round(low)}
              </Small>
            )}
            {high != null && (
              <Small name="Highest" note={h?.high_at !== undefined ? `At ${clock(h.high_at)}` : undefined}>
                {Math.round(high)}
              </Small>
            )}
          </div>
          {h?.zones && <Zones zones={h.zones} />}
          {beats && h && !h.zones && item.canEdit && (
            <div className="he-links">
              <button type="button" onClick={() => tools.go("about")}>
                Add your date of birth, and it shows the time in each zone
              </button>
            </div>
          )}
          {seven.filter((d) => d.v !== null).length > 1 && (
            <section>
              <h3 className="he-h">{day === today ? "The last 7 days" : "The 7 days to then"}</h3>
              <Ranges7 days={seven} h={96} letters />
            </section>
          )}
        </>
      ) : (
        chart && (
          <div className="mt-5">
            <Chart data={chart} height={wide ? 250 : 220} label={`Heart rate, the last ${range} days`} />
            <p className="he-from mt-2">From the lowest to the highest {chart.weekly ? "of each week, on average" : "of each day"}.</p>
          </div>
        )
      )}
      <p className="he-from mt-4">{whereFrom(data, "heart") || whereFrom(data, "resting_hr")}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={() => tools.entries("heart")}>All days</Button>
        <Button onClick={() => tools.open("resting_hr")}>Resting heart rate</Button>
        <Button onClick={() => tools.ask("What changed with my heart rate lately?")}>What changed?</Button>
      </div>
    </section>
  );
}
