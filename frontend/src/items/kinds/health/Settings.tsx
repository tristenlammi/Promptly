import { Plus, Watch } from "lucide-react";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/shared/Button";
import { Field, Select, TextInput } from "@/components/shared/Field";
import { List, ListRow } from "@/components/shared/ListRow";
import { Segmented } from "@/components/shared/Segmented";
import { Toggle, ToggleRow } from "@/components/shared/Toggle";
import { toast } from "@/store/toastStore";

import { ConnectWatch } from "./Connect";
import { AROUND, healthApi, type Around } from "./api";
import { round, tell, type Item } from "./edit";
import { FormDialog, NumberInput, useFresh } from "./forms";
import { countryFor, lineFor, LINES } from "./lines";
import { allMetrics, dailySeries, ewma, fmtMetric, fromDisplay, metricDef, toDisplay, unitLabel, type MetricDef } from "./metrics";
import { dayWords } from "./say";
import type { CustomMetric, Goal, Settings as S } from "./types";
import { rowsOf, sourceName } from "./watch";
import { nowISO, todayISO } from "./zone";

const COUNTRIES: [S["country"], string][] = [
  ["", "Where you live"],
  ["AU", "Australia"],
  ["CA", "Canada"],
  ["EU", "Europe"],
  ["GB", "The UK"],
  ["US", "The US"],
  ["other", "Somewhere else"],
];

export function Settings({ item, own, around }: { item: Item; own: boolean; around: Around | undefined }) {
  const { data } = item;
  const s = data.settings;
  const ro = !item.canEdit;
  const today = todayISO();
  const [goal, setGoal] = useState<Goal | "new" | null>(null);
  const [mine, setMine] = useState<CustomMetric | "new" | null>(null);
  const [target, setTarget] = useState(false);
  const set = (patch: Partial<S>) => !ro && item.update((d) => void Object.assign(d.settings, patch));
  const line = lineFor(data, countryFor(data), today);
  const usual = LINES[countryFor(data)];

  // Water and its goal are in Macros, once there is one.
  const goals = data.goals.filter((g) => !(g.metric === "water" && around?.macros));
  const units: { key: "weight_unit" | "length_unit" | "glucose_unit" | "temp_unit" | "water_unit"; label: string; options: { value: string; label: string }[] }[] = [
    { key: "weight_unit", label: "Weight", options: [{ value: "kg", label: "kg" }, { value: "lb", label: "lb" }] },
    { key: "length_unit", label: "Length", options: [{ value: "cm", label: "cm" }, { value: "in", label: "in" }] },
    { key: "glucose_unit", label: "Blood glucose", options: [{ value: "mmol", label: "mmol/L" }, { value: "mgdl", label: "mg/dL" }] },
    { key: "temp_unit", label: "Temperature", options: [{ value: "c", label: "°C" }, { value: "f", label: "°F" }] },
    { key: "water_unit", label: "Water", options: [{ value: "ml", label: "ml" }, { value: "oz", label: "oz" }] },
  ];

  return (
    <>
      <h2 className="he-title">Settings</h2>

      <h3 className="he-h !mt-4">Reminders</h3>
      <div className="ui-list">
        <ToggleRow title="Medicines" detail="At the time, unless you ticked it already" checked={s.med_reminders} disabled={ro} onChange={(med_reminders) => set({ med_reminders })} />
        <ToggleRow title="When a medicine runs out" detail={`About ${s.refill_days} days before`} checked={s.refill_reminders} disabled={ro} onChange={(refill_reminders) => set({ refill_reminders })} />
        <ToggleRow title="Visits" detail="The evening before, and two hours before" checked={s.appointment_reminders} disabled={ro} onChange={(appointment_reminders) => set({ appointment_reminders })} />
        <ToggleRow title="Vaccinations" detail="A month before one is due" checked={s.vaccination_reminders} disabled={ro} onChange={(vaccination_reminders) => set({ vaccination_reminders })} />
        <div className="ui-row" data-two="">
          <span className="min-w-0 flex-1">
            <span className="ui-row-title block">Weigh yourself</span>
            <span className="ui-row-second block">Every day, unless you already have</span>
          </span>
          {s.weigh_in_time && <TextInput type="time" aria-label="When to weigh yourself" className="!w-[7.2rem]" disabled={ro} value={s.weigh_in_time} onChange={(e) => e.target.value && set({ weigh_in_time: e.target.value })} />}
          <Toggle label="Weigh yourself" checked={!!s.weigh_in_time} disabled={ro} onChange={(v) => set({ weigh_in_time: v ? "07:00" : null })} />
        </div>
        <ToggleRow title="Keep names off notifications" detail="No medicine, doctor or vaccine on a locked phone" checked={s.discreet_reminders} disabled={ro} onChange={(discreet_reminders) => set({ discreet_reminders })} />
      </div>

      <h3 className="he-h">Blood pressure</h3>
      <div className="ui-list">
        <div className="he-row !px-3">
          <span className="he-t">
            <b>
              Under {line.sys}/{line.dia}
            </b>
            <span>{line.own ? line.words.charAt(0).toUpperCase() + line.words.slice(1) : `${line.words.charAt(0).toUpperCase()}${line.words.slice(1)}, measured at home. ${line.source}, ${line.year}.`}</span>
          </span>
        </div>
        {!s.bp_target && (
          <div className="ui-row">
            <span className="ui-row-title min-w-0 flex-1">The line of</span>
            <Select aria-label="Which country's line" className="!w-auto" disabled={ro} value={s.country} onChange={(e) => set({ country: e.target.value as S["country"] })}>
              {COUNTRIES.map(([v, label]) => (
                <option key={v} value={v}>
                  {v === "" && usual.where && !s.country ? `${label} (${usual.where})` : label}
                </option>
              ))}
            </Select>
          </div>
        )}
        <ToggleRow title="My doctor gave me another one" detail={s.bp_target ? "It counts instead of the usual line" : undefined} checked={!!s.bp_target} disabled={ro} onChange={(v) => (v ? setTarget(true) : (tell("Back to the usual line", ((was) => () => set({ bp_target: was }))(s.bp_target)), set({ bp_target: null })))} />
      </div>

      <h3 className="he-h">Goals</h3>
      {goals.length > 0 ? (
        <List>
          {goals.map((g) => {
            const m = metricDef(data, g.metric);
            if (!m) return null;
            const text = g.target !== null ? `${fmtMetric(m, g.target, s)}${g.direction === "daily" ? " a day" : ""}${g.target_date ? ` by ${dayWords(g.target_date, today)}` : ""}` : `${fmtMetric(m, g.low, s)} to ${fmtMetric(m, g.high, s)}`;
            return <ListRow key={g.metric} title={m.label} trailing={text} onClick={ro ? undefined : () => setGoal(g)} />;
          })}
        </List>
      ) : (
        <p className="text-[15px] text-[var(--text-muted)]">None, and that's fine. Set one if it helps you.</p>
      )}
      {!ro && (
        <Button className="mt-4" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setGoal("new")}>
          Set a goal
        </Button>
      )}

      <h3 className="he-h">Your own things to follow</h3>
      {data.custom_metrics.length > 0 ? (
        <List>
          {data.custom_metrics.map((c) => (
            <ListRow key={c.id} title={c.name} trailing={c.unit} onClick={ro ? undefined : () => setMine(c)} />
          ))}
        </List>
      ) : (
        <p className="text-[15px] text-[var(--text-muted)]">Coffee, peak flow, a sore knee: anything with a number.</p>
      )}
      {!ro && (
        <Button className="mt-4" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setMine("new")}>
          Add one
        </Button>
      )}
      <div className="ui-list mt-6">
        <ToggleRow title="Follow your cycle" detail="Your period, and when the next is due" checked={s.cycle_tracking} disabled={ro} onChange={(cycle_tracking) => set({ cycle_tracking })} />
      </div>

      {own && <Watches item={item} around={around} />}

      <h3 className="he-h">Units</h3>
      <div className="ui-list">
        {units.map((u) => (
          <div key={u.key} className="ui-row">
            <span className="ui-row-title min-w-0 flex-1">{u.label}</span>
            <Segmented label={u.label} value={s[u.key] as string} options={u.options} onChange={(v) => set({ [u.key]: v } as Partial<S>)} />
          </div>
        ))}
      </div>
      <p className="he-from mt-6">Health keeps what you write down and holds it against published lines. It isn't a doctor. For anything urgent, call your local emergency number.</p>

      <TargetForm item={item} open={target} onClose={() => setTarget(false)} />
      <GoalForm item={item} goal={goal} macros={!!around?.macros} onClose={() => setGoal(null)} />
      <OwnForm item={item} metric={mine} onClose={() => setMine(null)} />
    </>
  );
}

/** Watches and phones that send readings: when each was last heard, and a way to stop one. */
function Watches({ item, around }: { item: Item; around: Around | undefined }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const sources = item.data.sources ?? [];
  const heard = (iso: string | undefined) => {
    if (!iso) return "Nothing yet";
    const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
    return min < 2 ? "Just now" : min < 60 ? `${min} minutes ago` : min < 24 * 60 ? `${Math.round(min / 60)} hour${Math.round(min / 60) === 1 ? "" : "s"} ago` : dayWords(iso.slice(0, 10), todayISO());
  };
  const turn = async (id: string, name: string, on: boolean) => {
    setBusy(true);
    try {
      await (on ? healthApi.again(id) : healthApi.stop(id));
      await Promise.all([item.refresh(), qc.invalidateQueries({ queryKey: AROUND })]);
      toast.success(on ? `${name} can send again` : `${name} stopped, and what it sent is gone`, on ? undefined : { action: { label: "Turn on again", onClick: () => void turn(id, name, true) } });
    } catch {
      toast.error("That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h3 className="he-h">Watch and phone</h3>
      {sources.length > 0 ? (
        <div className="ui-list">
          {sources.map((x) => (
            <ToggleRow key={x.id} leading={<Watch className="h-5 w-5" aria-hidden />} title={sourceName(x.name)} detail={x.off ? "Stopped" : `Last heard: ${heard(around?.heard[x.id]).toLowerCase()}`} checked={!x.off} disabled={busy || !item.canEdit} onChange={(v) => void turn(x.id, sourceName(x.name), v)} />
          ))}
        </div>
      ) : (
        <p className="text-[15px] text-[var(--text-muted)]">Nothing is connected yet. A watch or phone that sends sleep, steps or heart rate shows up here.</p>
      )}
      {item.canEdit && <ConnectWatch label={sources.length > 0 ? "What this phone sends" : undefined} hint={!sources.length} />}
    </>
  );
}

function TargetForm({ item, open, onClose }: { item: Item; open: boolean; onClose: () => void }) {
  const { n } = useFresh(open, null);
  return n ? <TargetFields key={n} item={item} open={open} onClose={onClose} /> : null;
}
function TargetFields({ item, open, onClose }: { item: Item; open: boolean; onClose: () => void }) {
  const next = item.data.appointments.find((a) => !a.done && a.at >= nowISO());
  const [sys, setSys] = useState<number | null>(null);
  const [dia, setDia] = useState<number | null>(null);
  const [who, setWho] = useState(item.data.profile.care_team[0]?.name ?? next?.who ?? "");
  const ok = sys !== null && dia !== null && sys >= 90 && sys <= 200 && dia >= 50 && dia <= 130 && sys > dia;
  return (
    <FormDialog open={open} onClose={onClose} title="What did your doctor say?" description="Your average is held against this one from now on." ready={ok} onSave={() => (item.update((d) => void (d.settings.bp_target = { sys: Math.round(sys as number), dia: Math.round(dia as number), who: who.trim() })), tell(`Under ${sys}/${dia}`, () => item.update((d) => void (d.settings.bp_target = null))))}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Stay under, upper">
          <NumberInput value={sys} placeholder="130" onChange={setSys} />
        </Field>
        <Field label="Lower">
          <NumberInput value={dia} placeholder="80" onChange={setDia} />
        </Field>
      </div>
      <Field label="Who said so">
        <TextInput value={who} maxLength={120} placeholder="Dr Lee" onChange={(e) => setWho(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

function GoalForm({ item, goal, macros, onClose }: { item: Item; goal: Goal | "new" | null; macros: boolean; onClose: () => void }) {
  const { n, held } = useFresh(!!goal, goal);
  return n ? <GoalFields key={n} item={item} open={!!goal} editing={held === "new" ? null : held} macros={macros} onClose={onClose} /> : null;
}
function GoalFields({ item, open, editing, macros, onClose }: { item: Item; open: boolean; editing: Goal | null; macros: boolean; onClose: () => void }) {
  const { data } = item;
  const s = data.settings;
  const choices = allMetrics(data).filter((m) => m.kind !== "bp" && !(m.id === "water" && macros));
  const [metric, setMetric] = useState(editing?.metric ?? data.settings.today_tiles.find((t) => choices.some((c) => c.id === t)) ?? "weight");
  const def = metricDef(data, metric) as MetricDef;
  const daily = def.agg === "sum" || def.id === "steps" || def.id === "sleep";
  const [mode, setMode] = useState<"target" | "range">(editing && editing.target === null ? "range" : "target");
  const out = (v: number | null | undefined) => (v == null ? null : round(toDisplay(v, def.dim, s), 2));
  const [target, setTarget] = useState(out(editing?.target));
  const [low, setLow] = useState(out(editing?.low));
  const [high, setHigh] = useState(out(editing?.high));
  const [by, setBy] = useState(editing?.target_date ?? "");
  const unit = def.id === "sleep" ? "hours" : unitLabel(def, s);
  const range = mode === "range" && !daily;
  const back = (v: number | null) => (v === null ? null : round(fromDisplay(v, def.dim, s), 3));
  const inside = (v: number | null) => v !== null && (back(v) as number) >= def.lo && (back(v) as number) <= def.hi;
  const ok = range ? inside(low) && inside(high) && (low as number) <= (high as number) : inside(target);

  const put = (g: Goal | null, without: string[]) => item.update((d) => void (d.goals = [...d.goals.filter((x) => !without.includes(x.metric)), ...(g ? [structuredClone(g)] : [])]));
  const save = () => {
    const days = dailySeries(rowsOf(data, def.id), def.id, def.agg);
    const smooth = def.smooth && days.length ? ewma(days, s.smoothing) : days;
    const now = smooth.length ? smooth[smooth.length - 1].v : null;
    const t = range ? null : back(target);
    const same = editing?.metric === def.id;
    const g: Goal = {
      metric: def.id,
      target: t,
      low: range ? back(low) : null,
      high: range ? back(high) : null,
      direction: range ? "range" : daily ? "daily" : now !== null && t !== null ? (t < now ? "down" : "up") : def.higherIsBetter === false ? "down" : "up",
      target_date: (!range && !daily && by) || null,
      start_value: same && editing?.start_value != null ? editing.start_value : now,
      start_day: (same && editing?.start_day) || todayISO(),
    };
    const was = data.goals.filter((x) => x.metric === g.metric || x.metric === editing?.metric);
    put(g, [g.metric, editing?.metric ?? ""]);
    tell("Goal saved", () => {
      put(null, [g.metric]);
      for (const w of was) put(w, [w.metric]);
    });
  };
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={editing ? `Goal for ${def.label.toLowerCase()}` : "Set a goal"}
      ready={ok}
      onSave={save}
      onRemove={
        editing
          ? () => {
              put(null, [editing.metric]);
              tell("Goal removed", () => put(editing, [editing.metric]));
            }
          : undefined
      }
    >
      {!editing && (
        <Field label="For">
          <Select value={metric} onChange={(e) => (setMetric(e.target.value), setTarget(null), setLow(null), setHigh(null))}>
            {choices.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {!daily && <Segmented label="What kind" value={mode} onChange={setMode} className="w-full" options={[{ value: "target", label: "Get to a number" }, { value: "range", label: "Stay between two" }]} />}
      {range ? (
        <div className="grid grid-cols-2 gap-3">
          <Field label={`From${unit ? `, in ${unit}` : ""}`}>
            <NumberInput value={low} onChange={setLow} />
          </Field>
          <Field label="To">
            <NumberInput value={high} onChange={setHigh} />
          </Field>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <Field label={`${daily ? (def.id === "sleep" ? "Each night" : "Each day") : "Get to"}${unit ? `, in ${unit}` : ""}`}>
            <NumberInput value={target} onChange={setTarget} />
          </Field>
          {!daily && (
            <Field label="By">
              <TextInput type="date" value={by} min={todayISO()} onChange={(e) => setBy(e.target.value)} />
            </Field>
          )}
        </div>
      )}
    </FormDialog>
  );
}

function OwnForm({ item, metric, onClose }: { item: Item; metric: CustomMetric | "new" | null; onClose: () => void }) {
  const { n, held } = useFresh(!!metric, metric);
  return n ? <OwnFields key={n} item={item} open={!!metric} editing={held === "new" ? null : held} onClose={onClose} /> : null;
}
function OwnFields({ item, open, editing, onClose }: { item: Item; open: boolean; editing: CustomMetric | null; onClose: () => void }) {
  const { data } = item;
  const [c, setC] = useState<CustomMetric>(() => editing ?? { id: "", name: "", unit: "", aggregate: "avg", decimals: 1, higher_is_better: null });
  const set = (patch: Partial<CustomMetric>) => setC((x) => ({ ...x, ...patch }));
  const twice = data.custom_metrics.some((x) => x.id !== c.id && x.name.trim().toLowerCase() === c.name.trim().toLowerCase());
  const save = () => {
    const row = { ...c, name: c.name.trim(), unit: c.unit.trim() };
    if (editing) {
      const put = (r: CustomMetric) => item.update((d) => void (d.custom_metrics = d.custom_metrics.map((x) => (x.id === r.id ? { ...r } : x))));
      put(row);
      tell("Saved", () => put(editing));
      return;
    }
    const base = `x_${row.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 30) || "own"}`;
    let id = base;
    for (let i = 2; data.custom_metrics.some((x) => x.id === id); i++) id = `${base}${i}`;
    item.update((d) => {
      if (d.custom_metrics.some((x) => x.id === id)) return;
      d.custom_metrics.push({ ...row, id });
      if (d.settings.today_tiles.length < 24) d.settings.today_tiles.push(id);
    });
    tell(`${row.name} added`, () => item.update((d) => ((d.custom_metrics = d.custom_metrics.filter((x) => x.id !== id)), void (d.settings.today_tiles = d.settings.today_tiles.filter((x) => x !== id)))));
  };
  const remove = () => {
    if (!editing) return;
    const id = editing.id;
    const was = structuredClone({ readings: data.readings.filter((r) => r.metric === id), goals: data.goals.filter((g) => g.metric === id), tile: data.settings.today_tiles.indexOf(id) });
    item.update((d) => {
      d.custom_metrics = d.custom_metrics.filter((x) => x.id !== id);
      d.readings = d.readings.filter((r) => r.metric !== id);
      d.goals = d.goals.filter((g) => g.metric !== id);
      d.settings.today_tiles = d.settings.today_tiles.filter((t) => t !== id);
    });
    tell(`${editing.name} and its ${was.readings.length} entries removed`, () =>
      item.update((d) => {
        if (d.custom_metrics.some((x) => x.id === id)) return;
        d.custom_metrics.push({ ...editing });
        d.readings = [...d.readings, ...structuredClone(was.readings)].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
        d.goals.push(...structuredClone(was.goals));
        if (was.tile >= 0) d.settings.today_tiles.splice(was.tile, 0, id);
      }),
    );
  };
  return (
    <FormDialog open={open} onClose={onClose} title={editing ? editing.name : "Something of your own"} ready={!!c.name.trim() && !twice} onSave={save} onRemove={editing ? remove : undefined}>
      <div className="grid grid-cols-[2fr_1fr] gap-3">
        <Field label="Name" error={twice ? "You have that one already." : undefined}>
          <TextInput value={c.name} maxLength={60} placeholder="Coffee" onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="Unit">
          <TextInput value={c.unit} maxLength={20} placeholder="cups" onChange={(e) => set({ unit: e.target.value })} />
        </Field>
      </div>
      <Field label="More than once a day">
        <Select value={c.aggregate} onChange={(e) => set({ aggregate: e.target.value as CustomMetric["aggregate"] })}>
          <option value="sum">Add them up</option>
          <option value="avg">Take the average</option>
          <option value="last">The last one counts</option>
          <option value="max">The highest counts</option>
          <option value="min">The lowest counts</option>
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Better when it goes">
          <Select value={c.higher_is_better === null ? "" : c.higher_is_better ? "up" : "down"} onChange={(e) => set({ higher_is_better: e.target.value === "" ? null : e.target.value === "up" })}>
            <option value="">Neither</option>
            <option value="up">Up</option>
            <option value="down">Down</option>
          </Select>
        </Field>
        <Field label="Digits after the point">
          <Select value={String(c.decimals)} onChange={(e) => set({ decimals: Number(e.target.value) })}>
            {[0, 1, 2, 3].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </Select>
        </Field>
      </div>
    </FormDialog>
  );
}
