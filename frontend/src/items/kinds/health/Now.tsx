import { ChevronRight, Dumbbell, GlassWater, Utensils } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { promptText } from "@/components/shared/PromptDialog";
import { Tick } from "@/components/shared/CheckRow";
import { prefersReducedMotion } from "@/components/shared/usePresence";
import { addDays, uid } from "@/items/ui/format";

import { useDetail, type Around } from "./api";
import { ConnectWatch } from "./Connect";
import { tell, type Item } from "./edit";
import { how, type How } from "./how";
import { lastNight } from "./glance";
import { HeartPage } from "./HeartRate";
import { SleepPage } from "./Sleep";
import { LastNight, Opened, Tiles, Week } from "./Tiles";
import { countryFor } from "./lines";
import { doseIndex, FOOD_LABEL, isCurrent, markDose, slotDose, slotsFor, supply, type Slot } from "./meds";
import { cycleForecast, fmtHours, fmtMetric, metricDef } from "./metrics";
import { ago, dayWords } from "./say";
import type { HealthData } from "./types";
import { warnings } from "./warnings";
import { allRows } from "./watch";

export interface Tools {
  /** The Log sheet, open at something ("weight"), or as it is. */
  log: (what?: string) => void;
  entries: (metric: string) => void;
  /** A question for the next visit. */
  question: (text: string) => void;
  /** A part of Records, and one thing in it. */
  go: (pane: string, id?: string) => void;
  ask: (question: string) => void;
  /** The Ask panel, ready for a report to be attached. */
  attach: () => void;
  follow: () => void;
  /** One thing with its history, or "week". */
  open: (metric: string) => void;
}

// ---------------------------------------------------------------- the sentence

function Sentence({ said, onWord }: { said: How; onWord: (metric: string) => void }) {
  return (
    <h2 className="he-say" data-tone={said.tone}>
      {said.parts.map((p, i) =>
        p.m ? (
          <button key={i} type="button" onClick={() => onWord(p.m as string)}>
            {p.t}
          </button>
        ) : (
          <span key={i}>{p.t}</span>
        ),
      )}
    </h2>
  );
}

// ------------------------------------------------------------------- medicines

const part = (time: string) => {
  const h = Number(time.slice(0, 2));
  return h >= 4 && h < 12 ? "This morning" : h >= 12 && h < 17 ? "This afternoon" : h >= 17 && h < 21 ? "This evening" : "Tonight";
};
const listOf = (names: string[]) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const keyOf = (s: Slot) => `${s.med.id} ${s.day} ${s.time}`;

function Doses({ item, now, tools }: { item: Item; now: string; tools: Tools }) {
  const { data } = item;
  const day = now.slice(0, 10);
  // Ticked just now: it stays a moment, so that the tick is seen.
  const [going, setGoing] = useState<Slot[]>([]);
  const slots = useMemo(() => slotsFor(data, day, new Date(now).getTime(), doseIndex(data.doses)), [data, day, now]);
  if (!slots.length) return null;
  const open = slots.filter((s) => s.state === "due" || s.state === "missed");
  const rows = [...open, ...going.filter((g) => !open.some((o) => keyOf(o) === keyOf(g)))].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : a.med.name.localeCompare(b.med.name)));
  const taken = [...new Set(slots.filter((s) => s.state === "taken" || s.state === "late").map((s) => s.med.name))];
  const later = slots.filter((s) => s.state === "upcoming");
  const next = later.filter((s) => s.time === later[0].time).map((s) => s.med.name);

  const mark = (list: Slot[], status: "taken" | "skipped") => {
    const todo = list.map((s) => ({ s, id: uid("d") }));
    item.update((d) => {
      for (const { s, id } of todo) markDose(d, s.med.id, s.day, s.time, status, now, id);
    });
    if (status === "taken") {
      setGoing((g) => [...g, ...list]);
      window.setTimeout(() => setGoing((g) => g.filter((x) => !list.includes(x))), prefersReducedMotion() ? 400 : 1050);
    }
    tell(list.length > 1 ? `${list.length} taken` : status === "taken" ? `${list[0].med.name} taken` : `${list[0].med.name} skipped today`, () => {
      setGoing((g) => g.filter((x) => !list.includes(x)));
      item.update((d) => {
        for (const { s } of todo) markDose(d, s.med.id, s.day, s.time, null, now);
      });
    });
  };

  const said = [
    taken.length ? `${taken.length > 3 ? `${taken.length} medicines` : listOf(taken)} taken.` : "",
    later.length ? `${next.length > 2 ? `${next.length} more` : listOf(next)} ${part(later[0].time) === "Tonight" ? "tonight" : part(later[0].time).toLowerCase()} at ${later[0].time}.` : "",
  ].filter(Boolean);
  const twice = (s: Slot) => rows.some((o) => o !== s && o.med.id === s.med.id && part(o.time) === part(s.time));

  return (
    <div className="ui-list mt-5" role="group" aria-label="Medicines today">
      {rows.map((s) => {
        const done = !open.includes(s);
        const about = [`${part(s.time)}${twice(s) ? ` at ${s.time}` : ""}`, slotDose(s.med, day, s.time), FOOD_LABEL[s.med.with_food].toLowerCase()].filter(Boolean).join(", ");
        return (
          <div key={keyOf(s)} className="he-dose" data-done={done || undefined}>
            <div>
              <div className="he-row">
                <span className="he-t">
                  <b>{s.med.name}</b>
                  <span>{about}</span>
                </span>
                {item.canEdit && (
                  <>
                    <button type="button" className="he-skip" disabled={done} aria-label={`Skip ${s.med.name}`} onClick={() => mark([s], "skipped")}>
                      Skip
                    </button>
                    <button type="button" role="checkbox" aria-checked={done} aria-label={`${s.med.name} taken`} disabled={done} className="he-take" onClick={() => mark([s], "taken")}>
                      <Tick done={done} size={30} />
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })}
      <button type="button" className="he-row he-go" onClick={() => tools.go("medicines")}>
        <span className="he-t">
          {!open.length && !later.length ? <b>All done for today</b> : null}
          <span>{said.join(" ") || (open.length ? "Your medicines" : "Skipped today.")}</span>
        </span>
        <ChevronRight className="he-chev" aria-hidden />
      </button>
      {open.length > 2 && item.canEdit && (
        <button type="button" className="he-row he-all" onClick={() => mark(open, "taken")}>
          All {open.length} taken
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------- coming up

function ComingUp({ item, now, tools }: { item: Item; now: string; tools: Tools }) {
  const { data } = item;
  const today = now.slice(0, 10);
  const next = data.appointments.find((a) => !a.done && a.at.slice(0, 10) >= today);
  // Been there, and nothing written down about it yet.
  const been = [...data.appointments].reverse().find((a) => !a.done && !a.notes && a.at.slice(0, 10) < today && a.at.slice(0, 10) >= addDays(today, -10));
  const low = data.medications
    .filter((m) => isCurrent(m))
    .map((m) => ({ m, s: supply(m) }))
    .filter((x) => x.s?.daysLeft != null && x.s.daysLeft <= data.settings.refill_days)
    .sort((a, b) => (a.s?.daysLeft ?? 0) - (b.s?.daysLeft ?? 0));
  // Only the newest of each: an older one's "next" is that newer one.
  const newest = new Map(data.vaccinations.map((v) => [v.name.trim().toLowerCase(), v]));
  const vax = [...newest.values()].filter((v) => v.next_due && v.next_due <= addDays(today, 31)).sort((a, b) => ((a.next_due as string) < (b.next_due as string) ? -1 : 1));
  const cycle = data.settings.cycle_tracking ? cycleForecast(data.periods, today) : null;
  if (!next && !been && !low.length && !vax.length && !cycle) return null;

  const refill = async (id: string, name: string, unit: string) => {
    const v = await promptText({ title: `More ${name}`, label: `How many ${unit} did you get?`, confirmLabel: "Save", validate: (x) => (/^\d+([.,]\d+)?$/.test(x.trim()) && Number(x.replace(",", ".")) > 0 ? null : "A number, please") });
    if (v === null) return;
    const n = Number(v.replace(",", "."));
    const add = (by: number) =>
      item.update((d) => {
        const m = d.medications.find((x) => x.id === id);
        if (m && m.remaining !== null) m.remaining = Math.max(0, m.remaining + by);
      });
    add(n);
    tell(`${n} more ${name}`, () => add(-n));
  };

  return (
    <section>
      <h3 className="he-h">Coming up</h3>
      <div className="ui-list">
        {been && (
          <button type="button" className="he-row he-go" onClick={() => tools.go("visits", been.id)}>
            <span className="he-t">
              <b>{been.who || been.title}, {ago(been.at.slice(0, 10), today).toLowerCase()}</b>
              <span>Write down what was said</span>
            </span>
            <ChevronRight className="he-chev" aria-hidden />
          </button>
        )}
        {next && (
          <button type="button" className="he-row he-go" onClick={() => tools.go("visits", next.id)}>
            <span className="he-t">
              <b>
                {next.who || next.title}, {next.at.slice(0, 10) === today ? `today at ${next.at.slice(11, 16)}` : next.at.slice(0, 10) === addDays(today, 1) ? `tomorrow at ${next.at.slice(11, 16)}` : dayWords(next.at.slice(0, 10), today)}
              </b>
              <span>
                {[next.who && next.title, next.questions.length ? `${next.questions.length} question${next.questions.length === 1 ? "" : "s"}` : next.at.slice(0, 10) === today ? "Get ready for it" : ""].filter(Boolean).join(", ") || "Add a question for it"}
              </span>
            </span>
            <ChevronRight className="he-chev" aria-hidden />
          </button>
        )}
        {low.map(({ m, s }) => (
          <div key={m.id} className="he-row">
            <span className="he-t">
              <b>
                {m.name} {(s?.daysLeft ?? 0) < 1 ? "runs out today" : `runs out ${dayWords(s?.runsOut ?? today, today)}`}
              </b>
              <span>
                {m.remaining} {unitOf(m.form, m.remaining ?? 0)} left
              </span>
            </span>
            {item.canEdit && <Button onClick={() => void refill(m.id, m.name, unitOf(m.form, 2))}>Got more</Button>}
          </div>
        ))}
        {vax.map((v) => (
          <button key={v.id} type="button" className="he-row he-go" onClick={() => tools.go("vaccinations", v.id)}>
            <span className="he-t">
              <b>
                {v.name} {(v.next_due as string) < today ? "was due" : "is due"} {v.next_due === today ? "today" : dayWords(v.next_due as string, today)}
              </b>
              <span>The last was {dayWords(v.day, today)}</span>
            </span>
            <ChevronRight className="he-chev" aria-hidden />
          </button>
        ))}
        {cycle && (
          <button type="button" className="he-row he-go" onClick={() => tools.go("cycle")}>
            <span className="he-t">
              <b>{cycle.inPeriod ? `Period, day ${cycle.cycleDay}` : `Cycle day ${cycle.cycleDay}`}</b>
              <span>
                {cycle.daysUntilNext > 0 ? `The next in about ${cycle.daysUntilNext} day${cycle.daysUntilNext === 1 ? "" : "s"}` : cycle.daysUntilNext === 0 ? "The next one is expected today" : `Expected ${-cycle.daysUntilNext} day${cycle.daysUntilNext === -1 ? "" : "s"} ago`}
              </span>
            </span>
            <ChevronRight className="he-chev" aria-hidden />
          </button>
        )}
      </div>
    </section>
  );
}

const UNIT: Record<string, [string, string]> = { tablet: ["tablet", "tablets"], capsule: ["capsule", "capsules"], patch: ["patch", "patches"], injection: ["injection", "injections"], drops: ["drop", "drops"], inhaler: ["puff", "puffs"] };
export const unitOf = (form: string, n: number) => (UNIT[form] ?? ["dose", "doses"])[n === 1 ? 0 : 1];

const APP_ICON: Record<string, typeof Dumbbell> = { workout: Dumbbell, meals: Utensils };

function Others({ data, around, wide }: { data: HealthData; around: Around | undefined; wide: boolean }) {
  const w = around?.water;
  const def = metricDef(data, "water");
  const water = w && def && (w.ml > 0 || data.settings.today_tiles.includes("water")) ? (w.goal ? `${fmtMetric(def, w.ml, data.settings)} of ${fmtMetric(def, w.goal, data.settings)} water today` : `${fmtMetric(def, w.ml, data.settings)} of water today`) : "";
  if (!around || (!around.lines.length && !water)) return null;
  const rows = [...around.lines.map((l) => ({ ...l, Icon: APP_ICON[l.kind] ?? Dumbbell })), ...(water ? [{ kind: "water", text: water, url: "/apps/meals", Icon: GlassWater }] : [])];
  return (
    <section data-wide={wide || undefined}>
      <h3 className="he-h">From your other apps</h3>
      <div className="flex flex-col">
        {rows.map((l) => (
          <Link key={l.kind} to={l.url} className="he-also">
            <l.Icon aria-hidden />
            {l.text}
          </Link>
        ))}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------ now

/** What stands on the page: the first five they follow, then what else there is. */
export function followed(data: HealthData, today: string, macros: boolean): { main: string[]; rest: string[] } {
  const tiles = data.settings.today_tiles.filter((m) => metricDef(data, m) && !(m === "water" && macros));
  const rows = allRows(data);
  const since = addDays(today, -400);
  const others = Object.keys(rows).filter((m) => !tiles.includes(m) && metricDef(data, m) && !(m === "water" && macros) && rows[m][rows[m].length - 1].at.slice(0, 10) >= since);
  return { main: tiles.slice(0, 5), rest: [...tiles.slice(5), ...others] };
}

/**
 * The last night, then today: what they slept, what to take, and a tile for
 * each thing they keep an eye on. ``look`` is the one that's open ("week" is
 * all of them on one week): a page of its own on a phone, the left side on a
 * computer.
 */
export function Now({ item, own, now, wide, around, tools, look }: { item: Item; own: boolean; now: string; wide: boolean; around: Around | undefined; tools: Tools; look: string | null }) {
  const { data } = item;
  const today = now.slice(0, 10);
  const said = useMemo(() => how(data, now, countryFor(data)), [data, now]);
  const warn = useMemo(() => warnings(data, now), [data, now]);
  const macros = !!around?.macros;
  const { main, rest } = useMemo(() => followed(data, today, macros), [data, today, macros]);
  const night = useMemo(() => (main.includes("sleep") ? lastNight(data, today) : null), [data, main, today]);
  // What a watch measured through today, and through that night.
  const detail = useDetail(Object.keys(data.watch ?? {}).length ? today : null, own, item.revision);
  const slept = useDetail(night ? night.day : null, own, item.revision)?.night;
  const everything = useMemo(() => [...main, ...rest].filter((m) => allRows(data)[m]?.length), [data, main, rest]);
  const next = data.appointments.find((a) => !a.done && a.at.slice(0, 10) >= today);
  const doctor = next ? next.who || "your visit" : "";

  // On a computer something is always open: the last night, else the first that has anything.
  const rows = allRows(data);
  const open = look ?? (wide ? (night ? "sleep" : ([...main, ...rest].find((m) => rows[m]?.length) ?? null)) : null);
  const opened =
    open === "week" ? (
      <Week item={item} mids={everything} today={today} tools={tools} />
    ) : open === "sleep" ? (
      <SleepPage item={item} today={today} own={own} wide={wide} doctor={doctor} tools={tools} />
    ) : open === "heart" && rows.heart?.length ? (
      <HeartPage item={item} today={today} own={own} wide={wide} tools={tools} />
    ) : open ? (
      <Opened key={open} item={item} mid={open} today={today} wide={wide} macros={macros} doctor={doctor} detail={detail} tools={tools} />
    ) : null;
  if (!wide && opened) return <div className="he-side-in">{opened}</div>;

  const alerts = warn.map((w) => (
    <div key={w.key} role="alert" className="mt-3">
      <Callout tone="danger">
        <p className="text-[15px] font-semibold">{w.title}</p>
        {w.text && <p className="mt-1 text-[15px] leading-relaxed text-[var(--text)]">{w.text}</p>}
      </Callout>
    </div>
  ));
  // Without enough to go by there's nothing to say about it, so nothing is said.
  // On a phone the night has its own sentence; the other one then only comes with something to know.
  const sentence = said.tone !== "little" && !(!wide && slept?.say && said.tone === "calm") && <Sentence said={said} onWord={tools.open} />;
  const nothing = ![...main, ...rest].some((m) => rows[m]?.length);
  const today_ = (
    <>
      <Doses item={item} now={now} tools={tools} />
      <div className="he-top">
        <h2 className="he-h">Today</h2>
        {!nothing && (
          <button type="button" aria-pressed={open === "week" || undefined} onClick={() => tools.open("week")}>
            Your week
            <ChevronRight aria-hidden />
          </button>
        )}
      </div>
      {nothing && <p className="mb-2 text-[15px] text-[var(--text-muted)]">Nothing written down yet. Begin with one of these.</p>}
      <Tiles item={item} mids={main.filter((m) => wide || m !== "sleep" || !night)} more={rest} today={today} open={wide ? open : null} detail={detail} onOpen={tools.open} tools={tools} />
      {own && item.canEdit && nothing && !data.sources?.length && <ConnectWatch />}
      <ComingUp item={item} now={now} tools={tools} />
      <Others data={data} around={around} wide={wide} />
    </>
  );

  if (wide)
    return (
      <div className="he-now">
        <div className="min-w-0">
          {alerts}
          {opened ?? sentence}
        </div>
        <div className="min-w-0">
          {opened && sentence}
          {today_}
        </div>
      </div>
    );
  return (
    <div className="he-now">
      {alerts}
      {night && (
        <button type="button" className="he-night-open" aria-label={`${night.name}: ${fmtHours(night.h)}. Open sleep`} onClick={() => tools.open("sleep")}>
          <LastNight data={data} night={night} today={today} detail={slept} />
        </button>
      )}
      {sentence}
      {today_}
    </div>
  );
}
