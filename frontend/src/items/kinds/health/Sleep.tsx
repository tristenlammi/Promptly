import { ChevronLeft, ChevronRight, HeartPulse } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { Segmented } from "@/components/shared/Segmented";
import { addDays } from "@/items/ui/format";

import { questionOf } from "./acts";
import { useDetail, type NightDetail, type Stage } from "./api";
import { Chart } from "./Chart";
import type { Item } from "./edit";
import { dayValue, minutes, nightDays, nightOf, sleepWords, spansOf } from "./glance";
import { fmtHours, fmtParts, metricDef } from "./metrics";
import type { Tools } from "./Now";
import { chartOf, explain, rowWords } from "./say";
import { Nights, Phases, wall } from "./small";
import { Big, RANGES, useLine } from "./Tiles";
import { phasesOf } from "./glance";
import { clock, minuteOf, nightMarks, STAGE_NAME } from "./through";
import { Beats, Hypnogram, Small, Usual } from "./Drawn";
import { fromWhere } from "./watch";

const ROWS: Stage[] = ["deep", "rem", "light", "awake"];

/** How long in each phase, next to what's usual for them. */
function Stages({ n }: { n: NightDetail }) {
  const ph = n.phases;
  if (!ph) return null;
  const use = n.usual?.deep != null ? n.usual : null;
  const most = Math.max(1, ...ROWS.flatMap((k) => [ph[k], use?.[k] ?? 0])) * 1.05;
  return (
    <div className="mt-4">
      <dl>
        {ROWS.map((k) => (
          <div key={k} className="he-stage">
            <dt>
              <i data-p={k} aria-hidden />
              {STAGE_NAME[k]}
            </dt>
            <dd className="he-stage-bar" aria-hidden>
              <i data-p={k} style={{ width: `${(ph[k] / most) * 100}%` }} />
              {use && <b style={{ left: `${((use[k] ?? 0) / most) * 100}%` }} />}
            </dd>
            <dd>
              {minutes(ph[k])}
              {use && <span className="sr-only">, usually {minutes(use[k] ?? 0)}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {use && (
        <p className="he-usual-key" aria-hidden>
          <i />
          What's usual for you
        </p>
      )}
    </div>
  );
}

const WHERE = { low: "Lower than your usual", high: "Higher than your usual", usual: "In your usual range" };
const SKIN = { low: "Cooler than your usual", high: "Warmer than your usual", usual: "Close to your usual" };

/** What was measured while they slept. */
function While({ n, item, tools }: { n: NightDetail; item: Item; tools: Tools }) {
  const { data } = item;
  const [at, setAt] = useState<number | null>(null);
  const start = n.start ? minuteOf(n.start) : null;
  const band = n.usual?.bed;
  // Hours from midnight, an evening below nought: as the server counts them.
  const bed = start === null ? null : start / 60 - (start >= 720 ? 24 : 0);
  const off = band && bed !== null ? Math.round((bed - (band.low + band.high) / 2) * 60) : 0;
  const around = band && bed !== null && bed >= band.low && bed <= band.high;
  const some = n.heart || n.beside.length > 0 || (band && bed !== null);
  if (!some) return null;
  return (
    <section>
      <h3 className="he-h">While you slept</h3>
      <div className="he-cards">
        {n.heart && start !== null && (
          <div className="he-small-card" data-hue="heart" data-wide>
            <span className="he-tile-top">
              <span className="he-label">
                <HeartPulse aria-hidden />
                Heart rate
              </span>
              <span className="he-second">{at !== null ? `${n.heart.values[at]} at ${clock(start + at)}` : `Lowest ${n.heart.low} at ${clock(start + n.heart.at)}`}</span>
            </span>
            <div className="mt-4">
              <Beats values={n.heart.values} of={n.heart.values.length} h={70} dot={n.heart.at} on={at} onAt={setAt} marks={nightMarks(start, n.heart.values.length)} label={`Heart rate while asleep, ${n.heart.avg} on average`} />
            </div>
          </div>
        )}
        {n.beside.map((b) => {
          const def = metricDef(data, b.metric);
          if (!def) return null;
          const p = fmtParts(def, b.value, data.settings);
          const range = b.usual && b.metric !== "skin" ? `Usually ${fmtParts(def, b.usual.low, data.settings).value} to ${fmtParts(def, b.usual.high, data.settings).value}` : "";
          return (
            <Small key={b.metric} name={b.name} hue={b.metric === "hrv" ? "heart" : "sleep"} note={b.where ? range || SKIN[b.where] : undefined} extra={b.usual && <Usual value={b.value} band={b.usual} />} onClick={() => tools.open(b.metric)}>
              {p.value} <small>{p.unit}</small>
              {b.where && range && <span className="sr-only">. {WHERE[b.where]}</span>}
            </Small>
          );
        })}
        {band && bed !== null && n.start && (
          <Small name="Went to bed" hue="sleep" extra={<Usual value={bed} band={band} />} note={around || Math.abs(off) < 10 ? "Around your usual time" : `${minutes(Math.abs(Math.round(off / 5) * 5))} ${off < 0 ? "earlier" : "later"} than usual`}>
            {wall(n.start)}
          </Small>
        )}
      </div>
    </section>
  );
}

/** Sleep: one night as it went, what was measured in it, and the nights before. */
export function SleepPage({ item, today, own, wide, doctor, tools }: { item: Item; today: string; own: boolean; wide: boolean; doctor: string; tools: Tools }) {
  const { data } = item;
  const days = useMemo(() => nightDays(data, today), [data, today]);
  const [picked, setPicked] = useState<string | null>(null);
  const at = picked && days.includes(picked) ? days.indexOf(picked) : days.length - 1;
  const day = days[at] ?? null;
  const night = useMemo(() => (day ? nightOf(data, day, today) : null), [data, day, today]);
  const n = useDetail(day, own, item.revision)?.night ?? null;
  const line = useLine(data, today);
  const [range, setRange] = useState("30");
  const back = Number(range);
  const spans = useMemo(() => (back <= 90 ? spansOf(data, back, today) : null), [data, back, today]);
  const list = useMemo(() => Array.from({ length: back }, (_, i) => addDays(today, i - back + 1)), [back, today]);
  const chart = useMemo(() => (spans ? null : chartOf(data, "sleep", back, today, line)), [data, back, today, line, spans]);
  const w = useMemo(() => rowWords(data, "sleep", today, line), [data, today, line]);
  const words = [sleepWords(data, today), explain(data, "sleep", today, line)].filter(Boolean).join(" ");
  const parts = night ? phasesOf(night.main) : [];
  const from = night ? fromWhere(data, night.main) : "";

  return (
    <section className="he-opened" data-hue="sleep" aria-label="Sleep">
      {night && (
        <>
          <div className="he-step">
            <IconButton label="The night before" icon={ChevronLeft} disabled={at <= 0} onClick={() => setPicked(days[at - 1])} />
            <b aria-live="polite">{night.name}</b>
            <IconButton label="The night after" icon={ChevronRight} disabled={at >= days.length - 1} onClick={() => setPicked(days[at + 1])} />
          </div>
          <div key={day} className="he-in">
            <div className="flex items-end justify-between gap-3">
              <b className="he-huge">
                <Big value={fmtHours(n?.h ?? night.h)} />
              </b>
              {night.main.bed && (
                <span className="he-when">
                  <span>Asleep {wall(night.main.bed)}</span>
                  <span>Up at {wall(night.main.at)}</span>
                </span>
              )}
            </div>
            {n?.through && n.start ? (
              <div className="mt-5">
                <Hypnogram through={n.through} start={minuteOf(n.start)} lane={wide ? 42 : 38} names label={`The phases of the night: ${ROWS.map((k) => `${STAGE_NAME[k]} ${minutes(n.phases?.[k] ?? 0)}`).join(", ")}`} />
              </div>
            ) : (
              parts.length > 0 && !n?.phases && (
                <div className="mt-4">
                  <Phases parts={parts} />
                </div>
              )
            )}
            {n && <p className="he-words">{[n.say, n.more].filter(Boolean).join(" ")}</p>}
            {n && <Stages n={n} />}
            {n && <While n={n} item={item} tools={tools} />}
          </div>
        </>
      )}
      {night && <h3 className="he-h">Your nights</h3>}
      {words && <p className={night ? "he-words !mt-0 !text-[15px] !font-normal" : "he-words"}>{words}</p>}
      {night && (
        <>
          <Segmented label="How far back" value={range} onChange={setRange} options={RANGES} className="mb-5 mt-4 w-full" />
          {spans ? (
            <Nights key={range} spans={spans.spans} top={spans.top} bottom={spans.bottom} days={list} h={wide ? 230 : 220} on={day ? list.indexOf(day) : undefined} says={(d) => dayValue(data, "sleep", d)} onPick={setPicked} />
          ) : (
            chart && <Chart data={chart} height={wide ? 240 : 210} label={`Sleep, the last ${back} days`} />
          )}
          {from && <p className="he-from mt-2">{from}.</p>}
        </>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {item.canEdit && <Button onClick={() => tools.log("sleep")}>Add a night</Button>}
        {night && <Button onClick={() => tools.entries("sleep")}>All nights</Button>}
        {night && w && item.canEdit && <Button onClick={() => tools.question(questionOf("sleep", w))}>{doctor ? `Question for ${doctor}` : "Question for a doctor"}</Button>}
        {night && <Button onClick={() => tools.ask("What changed with my sleep lately?")}>What changed?</Button>}
      </div>
    </section>
  );
}
