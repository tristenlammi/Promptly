import { useState } from "react";

import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { Chip } from "@/components/shared/Chip";
import { Field, TextInput } from "@/components/shared/Field";
import { Segmented } from "@/components/shared/Segmented";
import { addDays, uid } from "@/items/ui/format";

import { blankReading, insertReading, parseNum, round, tell, type Item } from "./edit";
import { Faces } from "./Faces";
import { Grow } from "./Grow";
import { bpCategory, displayDecimals, displayStep, fmtHours, fmtNumber, fromDisplay, GLUCOSE_CONTEXTS, glucoseBand, metricDef, spo2Band, toDisplay, unitLabel, type MetricDef } from "./metrics";
import { night } from "./parse";
import { Ruler } from "./Ruler";
import { ago, valueOf } from "./say";
import type { GlucoseContext, Reading } from "./types";
import { rowsOf, takeOut } from "./watch";
import { momentAt, nowISO, todayISO } from "./zone";

/** Where a ruler lies before anything was written down (as it's kept). */
const STARTS: Record<string, number> = { weight: 70, body_fat: 25, waist: 85, hip: 100, chest: 100, arm: 32, thigh: 55, resting_hr: 65, glucose: 5.5, temperature: 36.8, spo2: 98 };
/** Slid with a thumb; the rest is typed. */
const RULED = new Set(Object.keys(STARTS));

const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** A day and a time, in the person's own time zone. */
export function When({ value, onChange, future }: { value: string; onChange: (iso: string) => void; future?: boolean }) {
  const set = (day: string, time: string) => day.length === 10 && time.length >= 5 && onChange(momentAt(day, time.slice(0, 5)));
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label="Day">
        <TextInput type="date" value={value.slice(0, 10)} max={future ? undefined : todayISO()} onChange={(e) => set(e.target.value, value.slice(11, 16))} />
      </Field>
      <Field label="Time">
        <TextInput type="time" value={value.slice(11, 16)} onChange={(e) => set(value.slice(0, 10), e.target.value)} />
      </Field>
    </div>
  );
}

/**
 * Write one thing down, or change what was written: a ruler for what a scale
 * or a tape says, two numbers for blood pressure, two times for a night, a
 * face for a mood. When it was and a note are one tap away, and in sight when
 * something is being changed.
 */
export function Entry({ item, metric, editing, onDone }: { item: Item; metric: string; editing?: Reading; onDone: () => void }) {
  const { data } = item;
  const s = data.settings;
  const def = metricDef(data, metric) as MetricDef;
  const rows = rowsOf(data, metric);
  const last = editing ?? rows[rows.length - 1];
  const dp = displayDecimals(def, s);
  const shown = (v: number) => String(round(toDisplay(v, def.dim, s), dp));

  const ruled = RULED.has(metric);
  const start = last?.value ?? STARTS[metric];
  const [more, setMore] = useState(!!editing);
  const [at, setAt] = useState<string | null>(editing?.at ?? null); // null: now, whenever that is
  const [note, setNote] = useState(editing?.note ?? "");
  const [text, setText] = useState(editing?.value != null ? shown(editing.value) : ruled && start !== undefined ? shown(start) : "");
  // Nothing written down before: where the ruler happens to lie isn't an answer.
  const [touched, setTouched] = useState(!ruled || !!last);
  const [sys, setSys] = useState(editing?.sys ? String(editing.sys) : "");
  const [dia, setDia] = useState(editing?.dia ? String(editing.dia) : "");
  const [pulse, setPulse] = useState(editing?.pulse ? String(editing.pulse) : "");
  const [arm, setArm] = useState<"left" | "right" | "none">(editing ? (editing.arm ?? "none") : (last?.arm ?? "none"));
  const [position, setPosition] = useState<"sitting" | "standing" | "lying">((editing ? editing.position : last?.position) ?? "sitting");
  const [context, setContext] = useState<GlucoseContext | null>(editing?.context ?? null);
  const [bed, setBed] = useState(last?.bed?.slice(11, 16) ?? "23:00");
  const [wake, setWake] = useState(last && (editing || last.bed) ? last.at.slice(11, 16) : "07:00");
  const [wakeDay, setWakeDay] = useState<string | null>(editing?.at.slice(0, 10) ?? null); // null: the last night that is over
  const [quality, setQuality] = useState<number | null>(editing?.quality ?? null);
  // A night written down as hours only stays that way until they give times.
  const [timed, setTimed] = useState(!editing || !!editing.bed);

  const unit = unitLabel(def, s);
  const n = parseNum(text);
  const kept = n === null ? null : round(fromDisplay(n, def.dim, s), 4);
  const [hi, lo, beat] = [Number(sys), Number(dia), pulse ? Number(pulse) : null];
  const tonight = night(todayISO(), mins(bed), mins(wake));
  const woke = wakeDay ?? (new Date(tonight.at).getTime() > Date.now() + 60_000 ? addDays(todayISO(), -1) : todayISO());
  const slept = night(woke, mins(bed), mins(wake));
  const crisis = def.kind === "bp" && hi && lo ? bpCategory(hi, lo)?.id === "crisis" : false;

  let wrong = "";
  let ok = false;
  if (def.kind === "bp") {
    ok = hi >= 40 && hi <= 320 && lo >= 20 && lo <= 220 && hi > lo && (beat === null || (beat >= 20 && beat <= 260));
    if (sys.length >= 2 && dia.length >= 2 && hi <= lo) wrong = "The upper number is the higher one.";
  } else if (def.kind === "sleep") {
    ok = !timed || (slept.hours > 0 && slept.hours <= 24 && new Date(slept.at).getTime() <= Date.now() + 60_000);
    if (!ok) wrong = "That's still to come. Check the times.";
  } else if (def.kind !== "scale") {
    ok = touched && kept !== null && kept >= def.lo && kept <= def.hi;
    if (kept !== null && text && !ok && touched) wrong = `${text} can't be right for ${def.label.toLowerCase()}.`;
  }
  if (at && new Date(at).getTime() > Date.now() + 60_000) [ok, wrong] = [false, "That's still to come."];

  const save = (face?: number) => {
    const r: Omit<Reading, "id"> = { ...blankReading(metric, at ?? nowISO()), note: note.trim() };
    if (def.kind === "bp") Object.assign(r, { sys: hi, dia: lo, pulse: beat, arm: arm === "none" ? null : arm, position });
    else if (def.kind === "sleep") Object.assign(r, timed ? { at: slept.at, bed: slept.bed, value: round(slept.hours, 2), quality } : { at: editing?.at, value: editing?.value ?? null, quality });
    else r.value = def.kind === "scale" ? (face ?? null) : kept;
    if (metric === "glucose") r.context = context;
    const id = editing && !editing.id.includes(":") ? editing.id : uid("r");
    const was = editing ? structuredClone(item.data) : null;
    item.update((d) => {
      // Something a watch sent becomes theirs once they change it.
      if (editing) {
        const mine = d.readings.some((x) => x.id === editing.id);
        if (mine) d.readings = d.readings.filter((x) => x.id !== editing.id);
        else takeOut(d, editing.id);
      }
      insertReading(d, { ...r, id });
    });
    onDone();
    const words = valueOf(data, def, { ...r, id } as Reading);
    const day = r.at.slice(0, 10);
    tell(`${def.kind === "sleep" ? "Sleep" : def.label}, ${words}${day === todayISO() ? "" : `, ${ago(day, todayISO()).toLowerCase()}`}`, () =>
      item.update((d) => {
        d.readings = d.readings.filter((x) => x.id !== id);
        if (!editing || !was) return;
        const back = was.readings.find((x) => x.id === editing.id);
        if (back) insertReading(d, structuredClone(back));
        else {
          const from = was.watch?.[editing.at.slice(0, 10)];
          if (from) d.watch = { ...(d.watch ?? {}), [editing.at.slice(0, 10)]: structuredClone(from) };
          d.gone = (d.gone ?? []).filter((x) => x !== editing.id);
        }
      }),
    );
  };

  const name = def.label.toLowerCase();
  const step = displayStep(def, s);
  const hint = metric === "spo2" && kept !== null && touched ? spo2Band(kept) : metric === "glucose" && kept !== null && touched ? glucoseBand(kept, context, s.glucose_unit) : null;

  return (
    <form
      className="flex flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) save();
      }}
    >
      {def.kind === "bp" && (
        <>
          <div className="he-bp">
            <input
              data-autofocus
              inputMode="numeric"
              maxLength={3}
              aria-label="Upper number"
              placeholder={last && !editing ? String(last.sys ?? 120) : "120"}
              value={sys}
              onChange={(e) => {
                const v = e.target.value.replace(/\D/g, "");
                setSys(v);
                // Three digits, or two that can't become three: on to the lower one.
                if (v.length === 3 || (v.length === 2 && Number(v) > 32)) (e.target.form?.elements.namedItem("dia") as HTMLInputElement | null)?.focus();
              }}
            />
            <i aria-hidden>/</i>
            <input name="dia" inputMode="numeric" maxLength={3} aria-label="Lower number" placeholder={last && !editing ? String(last.dia ?? 80) : "80"} value={dia} onChange={(e) => setDia(e.target.value.replace(/\D/g, ""))} />
          </div>
          {!wrong && !crisis && !editing && <p className="he-hint">Sit for five minutes first. Two readings beat one.</p>}
          {crisis && (
            <Callout tone="danger" className="mt-3">
              <p className="font-semibold">This is in the hypertensive-crisis range</p>
              <p className="mt-1 text-[var(--text)]">{bpCategory(hi, lo)?.advice}</p>
            </Callout>
          )}
        </>
      )}

      {def.kind === "sleep" &&
        (timed ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Asleep">
                <TextInput type="time" value={bed} onChange={(e) => e.target.value && setBed(e.target.value)} />
              </Field>
              <Field label="Awake">
                <TextInput type="time" value={wake} onChange={(e) => e.target.value && setWake(e.target.value)} />
              </Field>
            </div>
            <p className="he-big !text-[32px]" aria-live="polite">
              {fmtHours(slept.hours)}
            </p>
            {woke !== todayISO() && <p className="he-hint !mt-0">{ago(woke, todayISO())}</p>}
          </>
        ) : (
          <p className="he-big !text-[32px]">
            {editing?.value != null ? fmtHours(editing.value) : "No times"}
            <Button variant="ghost" className="mx-auto mt-1 !flex" onClick={() => setTimed(true)}>
              Give the times
            </Button>
          </p>
        ))}

      {def.kind === "scale" && <Faces label={def.label} value={editing?.value ?? null} onChange={(v) => save(v)} />}

      {(def.kind === "number" || def.kind === "water") && (
        <>
          <label className="he-big" data-faint={!touched || undefined}>
            <span className="sr-only">
              {def.label} in {unit || "numbers"}
            </span>
            <input
              inputMode="decimal"
              data-autofocus={ruled ? undefined : ""}
              value={text}
              placeholder="0"
              maxLength={8}
              style={{ width: `${Math.max(1.4, text.replace(/[.,]/g, "").length * 0.62 + (/[.,]/.test(text) ? 0.32 : 0) + 0.12)}em` }}
              onFocus={(e) => e.target.select()}
              onChange={(e) => {
                setText(e.target.value.replace(/[^\d.,-]/g, ""));
                setTouched(true);
              }}
            />
            {unit && unit.toLowerCase() !== name && <small>{unit}</small>}
          </label>
          {ruled && (
            <Ruler
              label={def.label}
              value={n !== null && kept !== null && kept >= def.lo && kept <= def.hi ? n : round(toDisplay(start ?? def.lo, def.dim, s), dp)}
              min={round(toDisplay(def.lo, def.dim, s), dp)}
              max={round(toDisplay(def.hi, def.dim, s), dp)}
              step={step}
              big={def.dim === "length" && s.length_unit === "in" ? 4 : 10}
              says={(v) => `${fmtNumber(v, 2)} ${unit}`}
              onChange={(v) => {
                setText(String(v));
                setTouched(true);
              }}
            />
          )}
          {hint?.advice && (
            <p className="he-hint" aria-live="polite">
              {hint.advice}
            </p>
          )}
          {metric === "glucose" && (
            <div className="mt-3 flex flex-wrap justify-center gap-2" role="group" aria-label="When was it taken?">
              {GLUCOSE_CONTEXTS.map((c) => (
                <Chip key={c.value} active={context === c.value} onClick={() => setContext(context === c.value ? null : (c.value as GlucoseContext))}>
                  {c.label}
                </Chip>
              ))}
            </div>
          )}
        </>
      )}

      {wrong && (
        <p role="alert" className="he-hint !text-[var(--danger-ink)]">
          {wrong}
        </p>
      )}

      <Grow open={more}>
        <div className="flex flex-col gap-3 px-0.5 pb-1 pt-3">
          {def.kind === "bp" && (
            <>
              <Field label="Pulse">
                <TextInput inputMode="numeric" maxLength={3} value={pulse} placeholder="64" onChange={(e) => setPulse(e.target.value.replace(/\D/g, ""))} />
              </Field>
              <Segmented label="Arm" value={arm} onChange={setArm} className="w-full" options={[{ value: "none", label: "Either arm" }, { value: "left", label: "Left" }, { value: "right", label: "Right" }]} />
              <Segmented label="Position" value={position} onChange={setPosition} className="w-full" options={[{ value: "sitting", label: "Sitting" }, { value: "standing", label: "Standing" }, { value: "lying", label: "Lying" }]} />
            </>
          )}
          {def.kind === "sleep" ? (
            <>
              <Faces label="How did you sleep?" value={quality} onChange={(v) => setQuality(v === quality ? null : v)} words={["Badly", "Poorly", "Okay", "Well", "Very well"]} />
              {timed && (
                <Field label="Woke up on">
                  <TextInput type="date" value={woke} max={todayISO()} onChange={(e) => e.target.value.length === 10 && setWakeDay(e.target.value)} />
                </Field>
              )}
            </>
          ) : (
            <When value={at ?? nowISO()} onChange={setAt} />
          )}
          <Field label="Note">
            <TextInput value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={def.kind === "bp" ? "After coffee, in a hurry" : ""} />
          </Field>
        </div>
      </Grow>

      {def.kind !== "scale" ? (
        <Button type="submit" variant="primary" block className="mt-4" disabled={!ok}>
          {editing ? "Save" : `Log ${name}`}
        </Button>
      ) : (
        editing && (
          <Button variant="primary" block className="mt-4" onClick={() => save(editing.value ?? undefined)}>
            Save
          </Button>
        )
      )}
      {!more && (
        <button type="button" className="he-quiet" onClick={() => setMore(true)}>
          {def.kind === "bp" ? "Pulse, another time, a note" : def.kind === "sleep" ? "How it was, another day, a note" : "Another time, or a note"}
        </button>
      )}
    </form>
  );
}
