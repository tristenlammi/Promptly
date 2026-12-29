import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { Dialog } from "@/components/shared/Dialog";
import { Field, Select, TextArea, TextInput } from "@/components/shared/Field";
import { Segmented } from "@/components/shared/Segmented";
import { ToggleRow } from "@/components/shared/Toggle";
import type { ItemHandle } from "@/items/useItem";
import { addDays } from "@/items/ui";

import type { Ctx } from "./ctx";
import { GOALS } from "./catalog";
import { placeNow } from "./fit";
import { Few } from "./parts";
import { One } from "./Places";
import { weekday } from "./say";
import { LB } from "./science";
import type { Settings, Unit, WorkoutData } from "./types";

const KG_PLATES = [25, 20, 15, 10, 5, 2.5, 1.25];
const LB_PLATES = [45, 35, 25, 10, 5, 2.5];

/** A mutator: kg or lb, with the usual bar, plates and steps of the other. */
export function applyUnits(d: WorkoutData, units: Unit): void {
  const st = d.settings;
  if (st.units === units) return;
  const lb = units === "lb";
  const near = (a: number, b: number, by: number) => Math.abs(a - b) < by;
  const usual = (cur: number, kg: number, pounds: number, by: number) => (near(cur, lb ? kg : pounds * LB, by) ? (lb ? +(pounds * LB).toFixed(4) : kg) : cur);
  const plates = st.plates.map((p) => Math.round((lb ? p.kg : p.kg / LB) * 100) / 100).join();
  if (plates === (lb ? KG_PLATES : LB_PLATES).join()) st.plates = (lb ? LB_PLATES.map((p) => +(p * LB).toFixed(4)) : KG_PLATES).map((kg) => ({ kg, pairs: 10 }));
  st.units = units;
  st.bar_kg = usual(st.bar_kg, 20, 45, 0.05);
  st.machine_step_kg = usual(st.machine_step_kg, 5, 10, 0.05);
  st.weight_step_kg = usual(st.weight_step_kg ?? 2.5, 2.5, 5, 0.01);
  st.dumbbell_step_kg = usual(st.dumbbell_step_kg, 2, 5, 0.05);
  st.ez_bar_kg = usual(st.ez_bar_kg ?? 10, 10, 25, 0.05);
  st.trap_bar_kg = usual(st.trap_bar_kg ?? 25, 25, 55, 0.05);
}

/** What a training day can be for; the coach plans each day to match. */
const FOCUS = ["Whole body", "Upper body", "Lower body", "Push", "Pull", "Legs", "Chest and back", "Shoulders and arms", "Glutes", "Belly", "Run or class"];

/** Which days, and if they like what for. */
export function DaysPicker({ s, set, focus }: { s: Settings; set: (fn: (st: Settings) => void) => void; focus?: boolean }) {
  const flip = (i: number) =>
    set((st) => {
      const on = st.training_days.includes(i);
      st.training_days = (on ? st.training_days.filter((x) => x !== i) : [...st.training_days, i]).sort((a, b) => a - b);
      if (on && st.day_focus) {
        const { [String(i)]: _gone, ...rest } = st.day_focus;
        st.day_focus = rest;
      }
      if (st.training_days.length) st.days_per_week = st.training_days.length;
    });
  const [each, setEach] = useState(Object.keys(s.day_focus ?? {}).length > 0);
  const start = s.week_start === "sun" ? 6 : 0;
  const order = Array.from({ length: 7 }, (_, i) => (i + start) % 7);
  const name = (i: number, how: "long" | "short") => weekday(addDays("2026-01-05", i), how);
  return (
    <div>
      <div className="wk-weekdays" role="group" aria-label="Your days">
        {order.map((i) => (
          <button key={i} type="button" aria-pressed={s.training_days.includes(i)} aria-label={name(i, "long")} onClick={() => flip(i)}>
            {name(i, "short").slice(0, 2)}
          </button>
        ))}
      </div>
      {focus && !each && s.training_days.length > 0 && (
        <Button variant="ghost" className="-ml-3 mt-1" onClick={() => setEach(true)}>
          Say what each day is for
        </Button>
      )}
      {focus && each && s.training_days.length > 0 && (
        <ul className="wk-focus">
          {order
            .filter((i) => s.training_days.includes(i))
            .map((i) => {
              const now = s.day_focus?.[String(i)] ?? "";
              return (
                <li key={i}>
                  <span>{name(i, "long")}</span>
                  <Select
                    aria-label={`${name(i, "long")}: what for`}
                    value={now}
                    onChange={(e) =>
                      set((st) => {
                        const next = { ...(st.day_focus ?? {}) };
                        if (e.target.value) next[String(i)] = e.target.value;
                        else delete next[String(i)];
                        st.day_focus = next;
                      })
                    }
                  >
                    <option value="">Whatever fits best</option>
                    {[...FOCUS, ...(now && !FOCUS.includes(now) ? [now] : [])].map((f) => (
                      <option key={f}>{f}</option>
                    ))}
                  </Select>
                </li>
              );
            })}
        </ul>
      )}
    </div>
  );
}

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="flex flex-col gap-4">
    <h3 className="wk-h">{title}</h3>
    {children}
  </section>
);

export const EXPERIENCE = [
  { value: "beginner" as const, label: "Under a year" },
  { value: "intermediate" as const, label: "A few years" },
  { value: "advanced" as const, label: "Many years" },
];

export function SettingsSheet({ open, onClose, item, ctx, onPlaces }: { open: boolean; onClose: () => void; item: ItemHandle<WorkoutData>; ctx: Ctx; onPlaces: () => void }) {
  const s = item.data.settings;
  const set = (fn: (st: Settings) => void) => item.update((d) => fn(d.settings));
  const [more, setMore] = useState(false);
  const native = typeof window !== "undefined" && "PromptlyNative" in window;
  const buzz = s.vibrate || s.sound;
  return (
    <Dialog open={open} onClose={onClose} title="Settings" size="lg">
      <fieldset disabled={!item.canEdit} tabIndex={-1} data-autofocus className="flex min-w-0 flex-col gap-9 outline-none">
        <Part title="Your week">
          <DaysPicker s={s} set={set} focus />
          {!s.training_days.length && <Few label="Times a week" value={s.days_per_week} max={7} onChange={(v) => v && set((st) => void (st.days_per_week = v))} />}
          <Few label="Minutes each time" value={s.session_minutes} min={15} max={240} step={5} onChange={(v) => v && set((st) => void (st.session_minutes = v))} />
          <Field label="What it's for">
            <Select value={s.goal} onChange={(e) => set((st) => void (st.goal = e.target.value as Settings["goal"]))}>
              {GOALS.map((g) => (
                <option key={g.value} value={g.value}>
                  {g.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Something to look after" hint="The coach works around it. For pain that stays, see somebody.">
            <TextArea rows={2} defaultValue={s.injuries} maxLength={1000} placeholder="Left shoulder: nothing heavy over my head" onBlur={(e) => e.target.value !== s.injuries && set((st) => void (st.injuries = e.target.value))} />
          </Field>
        </Part>
        <Part title="Where you train">
          <button type="button" className="wk-link" onClick={onPlaces}>
            <span className="flex-1">
              <b>{placeNow(s).name}</b>
              <span>What is there, and other places</span>
            </span>
            <ChevronRight className="h-4 w-4" aria-hidden />
          </button>
        </Part>
        <Part title="In the gym">
          <div className="-mx-3">
            <ToggleRow title="Rest clock" detail="Starts by itself after each set" checked={s.rest_timer !== false} onChange={(v) => set((st) => void (st.rest_timer = v))} />
            {s.rest_timer !== false && (
              <ToggleRow
                title="A buzz and a short sound when it's over"
                detail={native ? "Also with the screen off. It follows your phone's silent setting." : "While Promptly is open on the screen. With the phone locked it needs the Android app; an iPhone doesn't let web apps buzz."}
                checked={buzz}
                onChange={(v) => set((st) => void Object.assign(st, { vibrate: v, sound: v }))}
              />
            )}
            <ToggleRow title="Warm-ups" detail="A few light sets before the first big exercise" checked={s.warmups} onChange={(v) => set((st) => void (st.warmups = v))} />
            <ToggleRow title="Exercise tips" detail="Two short tips on how to do each exercise, written by AI" checked={!!s.show_tips} onChange={(v) => set((st) => void (st.show_tips = v))} />
          </div>
          {s.rest_timer !== false && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Few label="Rest after a big exercise, seconds" value={s.rest_compound_s} min={15} max={900} step={15} onChange={(v) => v && set((st) => void (st.rest_compound_s = v))} />
              <Few label="Rest after a small one, seconds" value={s.rest_isolation_s} min={15} max={900} step={15} onChange={(v) => v && set((st) => void (st.rest_isolation_s = v))} />
            </div>
          )}
        </Part>
        <Part title="You">
          <Segmented label="Weights in" value={s.units} onChange={(u) => item.update((d) => applyUnits(d, u))} options={[{ value: "kg", label: "Kilos" }, { value: "lb", label: "Pounds" }]} className="self-start" />
          <div className="grid gap-4 sm:grid-cols-2">
            <One key={`bw${s.units}${s.bodyweight_kg}`} label={`Your weight, ${s.units}`} value={s.bodyweight_kg} s={s} onSet={(kg) => set((st) => void (st.bodyweight_kg = kg ? Math.min(400, Math.max(20, kg)) : null))} />
            <Field label="Sex, for a first guess at weights">
              <Select value={s.sex} onChange={(e) => set((st) => void (st.sex = e.target.value as Settings["sex"]))}>
                <option value="">Rather not say</option>
                <option value="female">Female</option>
                <option value="male">Male</option>
              </Select>
            </Field>
          </div>
          <Field label="How long you've trained">
            <Segmented label="How long you've trained" value={s.experience} onChange={(v) => set((st) => void (st.experience = v))} options={EXPERIENCE} className="w-full" />
          </Field>
        </Part>
        <Part title="Reminders">
          <div className="-mx-3">
            <ToggleRow title="Remind me on training days" checked={s.reminders} onChange={(v) => set((st) => void (st.reminders = v))} />
          </div>
          {s.reminders && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="At">
                <TextInput type="time" value={s.reminder_time} onChange={(e) => /^\d{2}:\d{2}$/.test(e.target.value) && set((st) => void (st.reminder_time = e.target.value))} />
              </Field>
              <Few label="Minutes before, when it has a time" value={s.remind_before_min} min={0} max={720} step={15} onChange={(v) => set((st) => void (st.remind_before_min = v ?? 0))} />
            </div>
          )}
        </Part>
        <div>
          <Button variant="ghost" className="-ml-3" aria-expanded={more} onClick={() => setMore(!more)}>
            {more ? "Less" : "More"}
          </Button>
          {more && (
            <div className="mt-3 flex flex-col gap-5">
              <One key={`st${s.units}`} label={`− and + change the weight by, ${s.units}`} value={s.weight_step_kg ?? 2.5} s={s} onSet={(kg) => kg > 0 && set((st) => void (st.weight_step_kg = Math.min(50, kg)))} />
              <Field label="The week starts on">
                <Segmented label="The week starts on" value={s.week_start} onChange={(v) => set((st) => void (st.week_start = v))} options={[{ value: "mon", label: "Monday" }, { value: "sun", label: "Sunday" }]} className="self-start" />
              </Field>
              <Field label="How the estimated 1RM is worked out">
                <Segmented label="Formula" value={s.e1rm_formula} onChange={(v) => set((st) => void (st.e1rm_formula = v))} options={[{ value: "epley", label: "Epley" }, { value: "brzycki", label: "Brzycki" }]} className="self-start" />
              </Field>
              {s.avoid_exercises.length > 0 && (
                <Field label="Exercises you don't do">
                  <div className="flex flex-wrap gap-2">
                    {s.avoid_exercises.map((id) => (
                      <Chip key={id} active onClick={() => set((st) => void (st.avoid_exercises = st.avoid_exercises.filter((x) => x !== id)))}>
                        {ctx.lib.get(id).short ?? ctx.lib.get(id).name}
                      </Chip>
                    ))}
                  </div>
                </Field>
              )}
            </div>
          )}
        </div>
        <p className="ui-small">This is general advice, not a doctor's. Stop when something hurts sharply, and ask a doctor first if you have a heart condition, are pregnant, or have just had an operation.</p>
      </fieldset>
    </Dialog>
  );
}
