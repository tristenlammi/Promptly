import { ArrowDown, ArrowUp, Bell, Plus, Salad, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import type { ItemHandle } from "@/items/useItem";
import {
  Card,
  Chip,
  Field,
  IconButton,
  ItemButton,
  Section,
  Segmented,
  Select,
  Sheet,
  TextInput,
  Toggle,
  fmtNum,
  uid,
} from "@/items/ui";

import { NumberInput } from "./components";
import {
  DIET_TAGS,
  MACRO_COLOR,
  MAX_VISIBLE_SLOTS,
  meals,
  visibleSlots,
  WEEKDAYS,
  WEEKDAY_LABEL,
  fmtEnergy,
  kcalFromMacros,
  macroSplit,
  toKcal,
  energy,
  } from "./lib";
import { newDays, useOlder } from "./older";
import type { MealSlot, MealsData, } from "./types";

/** One tap behind the three choices: every number, by hand. */
export function ExactTargets({ item }: { item: ItemHandle<MealsData> }) {
  const data = meals(item.data);
  const t = data.targets;
  const s = data.settings;
  const b = t.basis ?? {};
  const split = macroSplit(t);
  const macroKcal = kcalFromMacros(t.protein, t.carbs, t.fat);
  const off = t.kcal ? Math.abs(macroKcal - t.kcal) / t.kcal > 0.05 : false;
  const setT = (patch: Partial<MealsData["targets"]>, custom = true) => {
    const extra = custom ? { mode: "custom" as const, updated: new Date().toISOString() } : {};
    item.update((d) => {
      Object.assign(d.targets, patch, extra);
    });
  };
  const hasWeekday = Object.keys(t.weekday ?? {}).length > 0;
  const [weekdayOpen, setWeekdayOpen] = useState(hasWeekday);

  return (
    <div className="flex flex-col gap-5">
          <Section
            title="Every day"
            hint={t.mode === "auto" ? "Worked out for you" : "Set by hand"}
          >
            <Card className="flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-3">
                <Field label={s.energy_unit === "kJ" ? "Kilojoules" : "Calories"}>
                  <NumberInput ariaLabel="Energy target" value={Math.round(energy(t.kcal, s))} onChange={(v) => v && setT({ kcal: Math.round(toKcal(v, s)) })} />
                </Field>
                <Field label="Protein (g)">
                  <NumberInput ariaLabel="Protein target" value={t.protein} onChange={(v) => v !== null && setT({ protein: Math.max(0, Math.round(v)) })} />
                </Field>
                <Field label="Carbs (g)">
                  <NumberInput ariaLabel="Carbs target" value={t.carbs} onChange={(v) => v !== null && setT({ carbs: Math.max(0, Math.round(v)) })} />
                </Field>
                <Field label="Fat (g)">
                  <NumberInput ariaLabel="Fat target" value={t.fat} onChange={(v) => v !== null && setT({ fat: Math.max(0, Math.round(v)) })} />
                </Field>
              </div>
              <div className="flex h-3 w-full overflow-hidden rounded-full" aria-hidden>
                <span style={{ width: `${split.protein * 100}%`, background: MACRO_COLOR.protein }} />
                <span style={{ width: `${split.carbs * 100}%`, background: MACRO_COLOR.carbs }} />
                <span style={{ width: `${split.fat * 100}%`, background: MACRO_COLOR.fat }} />
              </div>
              <p className="text-xs tabular-nums text-[var(--text-muted)]">
                Protein {Math.round(split.protein * 100)}% · carbs {Math.round(split.carbs * 100)}% · fat {Math.round(split.fat * 100)}%
                {data.profile.weight_kg ? ` · ${fmtNum(t.protein / data.profile.weight_kg, 1)} g protein per kg` : ""}
              </p>
              {off && item.canEdit && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text)]">
                  <span className="flex-1">The macros add up to {fmtEnergy(macroKcal, s, true)}, not {fmtEnergy(t.kcal, s, true)}.</span>
                  <ItemButton size="sm" onClick={() => setT({ carbs: Math.max(0, Math.round((t.kcal - t.protein * 4 - t.fat * 9) / 4)) })}>
                    Adjust carbs
                  </ItemButton>
                  <ItemButton size="sm" variant="ghost" onClick={() => setT({ kcal: Math.round(macroKcal) })}>
                    Use {fmtEnergy(macroKcal, s)}
                  </ItemButton>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <Field label="Fibre (g)">
                  <NumberInput ariaLabel="Fibre target" value={t.fibre} onChange={(v) => v !== null && setT({ fibre: Math.max(0, v) }, false)} />
                </Field>
                <Field label="Water (ml)">
                  <NumberInput ariaLabel="Water target" value={t.water_ml} onChange={(v) => v !== null && setT({ water_ml: Math.max(0, Math.round(v)) }, false)} />
                </Field>
                <Field label="Sodium limit (mg)">
                  <NumberInput ariaLabel="Sodium limit" value={t.sodium} onChange={(v) => v !== null && setT({ sodium: Math.max(0, v) }, false)} />
                </Field>
                <Field label="Sugar limit (g, optional)">
                  <NumberInput ariaLabel="Sugar limit" allowEmpty value={t.sugar} onChange={(v) => setT({ sugar: v && v > 0 ? v : null }, false)} />
                </Field>
              </div>
              {b.tdee && (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-xl bg-[var(--surface-2)] px-3 py-2 text-xs">
                  {b.bmr && (
                    <>
                      <dt className="text-[var(--text-muted)]">Your body at rest</dt>
                      <dd className="text-right tabular-nums">{fmtEnergy(Number(b.bmr), s, true)}</dd>
                    </>
                  )}
                  <dt className="text-[var(--text-muted)]">What you use a day{b.tdee_source === "adaptive" ? ", from your own weight and food" : ""}</dt>
                  <dd className="text-right tabular-nums">{fmtEnergy(Number(b.tdee), s, true)}</dd>
                  <dt className="text-[var(--text-muted)]">For your goal</dt>
                  <dd className="text-right tabular-nums">{Number(b.delta) > 0 ? "+" : ""}{fmtEnergy(Number(b.delta), s, true)}</dd>
                </dl>
              )}
            </Card>
          </Section>

          <Section
            title="Different targets on some days"
            hint="More on training days, for instance"
            action={<Toggle checked={weekdayOpen} onChange={(v) => { setWeekdayOpen(v); if (!v) setT({ weekday: {} }); }} label="Per-weekday targets" />}
          >
            {weekdayOpen && (
              <Card className="flex flex-col gap-2">
                {WEEKDAYS.map((wd) => {
                  const o = t.weekday?.[wd] ?? {};
                  return (
                    <div key={wd} className="grid grid-cols-[48px_1fr_1fr] items-center gap-2">
                      <span className="text-sm font-medium text-[var(--text)]">{WEEKDAY_LABEL[wd]}</span>
                      <NumberInput
                        ariaLabel={`${WEEKDAY_LABEL[wd]} energy`}
                        allowEmpty
                        placeholder={fmtEnergy(t.kcal, s)}
                        suffix={s.energy_unit}
                        value={o.kcal ? Math.round(energy(o.kcal, s)) : null}
                        onChange={(v) =>
                          item.update((d) => {
                            const cur = { ...(d.targets.weekday[wd] ?? {}) };
                            cur.kcal = v ? Math.round(toKcal(v, s)) : null;
                            if (!cur.kcal && !cur.carbs && !cur.protein && !cur.fat) delete d.targets.weekday[wd];
                            else d.targets.weekday[wd] = cur;
                          })
                        }
                      />
                      <NumberInput
                        ariaLabel={`${WEEKDAY_LABEL[wd]} carbs`}
                        allowEmpty
                        placeholder={`${fmtNum(t.carbs)}`}
                        suffix="g C"
                        value={o.carbs ?? null}
                        onChange={(v) =>
                          item.update((d) => {
                            const cur = { ...(d.targets.weekday[wd] ?? {}) };
                            cur.carbs = v ? Math.round(v) : null;
                            if (!cur.kcal && !cur.carbs && !cur.protein && !cur.fat) delete d.targets.weekday[wd];
                            else d.targets.weekday[wd] = cur;
                          })
                        }
                      />
                    </div>
                  );
                })}
                <p className="text-xs text-[var(--text-muted)]">Blank uses the daily target.</p>
              </Card>
            )}
          </Section>
    </div>
  );
}

export function MealsAndReminders({ item }: { item: ItemHandle<MealsData> }) {
  const data = meals(item.data);
  const s = data.settings;
  const shown = visibleSlots(s);
  const [removing, setRemoving] = useState<MealSlot | null>(null);
  const update = (fn: (d: MealsData) => void) => item.update(fn);
  // Every change finds the meal by its id (never by position: the list may
  // have changed elsewhere since this screen drew it).
  const editSlot = (id: string, fn: (x: MealSlot) => void) =>
    update((d) => {
      const x = d.settings.meal_slots.find((m) => m.id === id);
      if (x) fn(x);
    });
  const older = useOlder(item);
  const used = useMemo(() => {
    const m = new Map(Object.entries(older?.slots ?? {}));
    for (const day of newDays(item)) for (const e of day.entries ?? []) m.set(e.slot, (m.get(e.slot) ?? 0) + 1);
    for (const ml of data.meals) if (ml.slot) m.set(ml.slot, (m.get(ml.slot) ?? 0) + 1);
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.data, item.apart, data.meals, older]);
  const removeSlot = (id: string) => {
    // Not known yet: hidden, so nothing written down loses its place.
    const keep = !older || (used.get(id) ?? 0) > 0;
    update((d) => {
      if (d.settings.meal_slots.filter((x) => !x.hidden).length <= 1) return;
      if (keep) {
        // History stays exactly where it is; the meal is only hidden (past
        // days still show it).
        const x = d.settings.meal_slots.find((m) => m.id === id);
        if (x) Object.assign(x, { hidden: true, remind_at: null });
      } else d.settings.meal_slots = d.settings.meal_slots.filter((x) => x.id !== id);
    });
  };
  const move = (id: string, by: number) =>
    update((d) => {
      const arr = d.settings.meal_slots;
      const vis = arr.filter((x) => !x.hidden);
      const i = vis.findIndex((x) => x.id === id);
      const other = vis[i + by];
      if (i < 0 || !other) return;
      const a = arr.findIndex((x) => x.id === id);
      const b = arr.findIndex((x) => x.id === other.id);
      [arr[a], arr[b]] = [arr[b], arr[a]];
    });
  const restore = (id: string) => editSlot(id, (x) => void (x.hidden = false));
  const addSlot = () => {
    const slot: MealSlot = { id: uid("slot"), name: "Something else", remind_at: null, hidden: false };
    update((d) => {
      if (d.settings.meal_slots.filter((x) => !x.hidden).length < MAX_VISIBLE_SLOTS) d.settings.meal_slots.push(slot);
    });
  };
  const hidden = s.meal_slots.filter((x) => x.hidden);
  return (
    <Section title="The parts of your day" hint="Rename, move or add them, each with a reminder if you like">
      <Card className="flex flex-col gap-3">
        {shown.map((sl, i) => (
          <div key={sl.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-[var(--border)] pb-3 last:border-0 last:pb-0">
            <SlotName value={sl.name} disabled={!item.canEdit} onCommit={(name) => editSlot(sl.id, (x) => void (x.name = name))} />
            <TextInput
              type="time"
              aria-label={`Reminder time for ${sl.name}`}
              disabled={!item.canEdit}
              value={sl.remind_at ?? ""}
              onChange={(e) => {
                const at = e.target.value || null;
                editSlot(sl.id, (x) => void (x.remind_at = at));
              }}
              className="w-[118px] shrink-0"
            />
            <div className="ml-auto flex shrink-0 items-center">
            <IconButton label={`Move ${sl.name} up`} icon={ArrowUp} disabled={i === 0 || !item.canEdit} onClick={() => move(sl.id, -1)} />
            <IconButton label={`Move ${sl.name} down`} icon={ArrowDown} disabled={i === shown.length - 1 || !item.canEdit} onClick={() => move(sl.id, 1)} />
            <IconButton label={`Remove ${sl.name}`} icon={Trash2} disabled={shown.length <= 1 || !item.canEdit} onClick={() => setRemoving(sl)} />
            </div>
          </div>
        ))}
        {item.canEdit && shown.length < MAX_VISIBLE_SLOTS && (
          <ItemButton size="sm" icon={<Plus className="h-4 w-4" />} className="self-start" onClick={addSlot}>
            Add one
          </ItemButton>
        )}
        {hidden.length > 0 && (
          <div className="flex flex-col gap-1 border-t border-[var(--border)] pt-3">
            <p className="text-xs text-[var(--text-muted)]">Taken off. Old days still show them.</p>
            <div className="flex flex-wrap gap-2">
              {hidden.map((x) => (
                <Chip key={x.id} onClick={item.canEdit && shown.length < MAX_VISIBLE_SLOTS ? () => restore(x.id) : undefined}>
                  {x.name}
                  {item.canEdit && shown.length < MAX_VISIBLE_SLOTS ? ", bring back" : ""}
                </Chip>
              ))}
            </div>
          </div>
        )}
        <div className="flex items-center justify-between gap-3 border-t border-[var(--border)] pt-3">
          <span className="flex items-center gap-2 text-sm text-[var(--text)]">
            <Bell className="h-4 w-4 text-[var(--text-muted)]" /> Remind me
          </span>
          <Toggle checked={s.reminders} onChange={(v) => update((d) => void (d.settings.reminders = v))} label="Remind me" />
        </div>
        {s.reminders && (
          <>
            {!shown.some((x) => x.remind_at) && <p className="text-xs text-[var(--text-muted)]">Pick a time above. You're only reminded when nothing is written down yet.</p>}
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-[var(--text)]">In the evening: anything still missing?</span>
              <TextInput
                type="time"
                aria-label="Evening nudge time"
                value={s.close_day_at ?? ""}
                onChange={(e) => {
                  const at = e.target.value || null;
                  update((d) => void (d.settings.close_day_at = at));
                }}
                className="w-[118px]"
              />
            </div>
          </>
        )}
      </Card>
      <Sheet
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={removing ? `Take ${removing.name} off?` : ""}
        size="sm"
        footer={
          <>
            <ItemButton variant="ghost" onClick={() => setRemoving(null)}>
              Cancel
            </ItemButton>
            <ItemButton
              variant="danger"
              block
              onClick={() => {
                if (removing) removeSlot(removing.id);
                setRemoving(null);
              }}
            >
              Take it off
            </ItemButton>
          </>
        }
      >
        {removing && (
          <p className="text-sm text-[var(--text)]">
            {(used.get(removing.id) ?? 0) > 0
              ? `${removing.name} has ${used.get(removing.id)} logged item${used.get(removing.id) === 1 ? "" : "s"}. They stay as they are on their days. You can bring it back later.`
              : `${removing.name} has nothing in it.`}
          </p>
        )}
      </Sheet>
    </Section>
  );
}

function SlotName({ value, onCommit, disabled }: { value: string; onCommit: (v: string) => void; disabled?: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <TextInput
      aria-label="Meal name"
      value={v}
      disabled={disabled}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        const n = v.trim().slice(0, 40);
        if (n && n !== value) onCommit(n);
        else setV(value);
      }}
      className="min-w-[150px] flex-1"
    />
  );
}

export function Preferences({ item }: { item: ItemHandle<MealsData> }) {
  const s = meals(item.data).settings;
  const p = meals(item.data).profile;
  const update = (fn: (d: MealsData) => void) => item.update(fn);
  const [allergies, setAllergies] = useState(p.allergies);
  const [dislikes, setDislikes] = useState(p.dislikes);
  useEffect(() => setAllergies(p.allergies), [p.allergies]);
  useEffect(() => setDislikes(p.dislikes), [p.dislikes]);
  const tags = useMemo(() => new Set(p.diet_tags), [p.diet_tags]);
  return (
    <>
      <Section title="Diet" hint="Ask keeps to these when it suggests something">
        <Card className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            {DIET_TAGS.map((t) => (
              <Chip
                key={t}
                active={tags.has(t.toLowerCase())}
                onClick={() => {
                  if (!item.canEdit) return;
                  const k = t.toLowerCase();
                  const on = !tags.has(k); // decided from what you saw, not re-toggled on replay
                  update((d) => {
                    if (on && !d.profile.diet_tags.includes(k)) d.profile.diet_tags.push(k);
                    if (!on) d.profile.diet_tags = d.profile.diet_tags.filter((x) => x !== k);
                  });
                }}
              >
                {t}
              </Chip>
            ))}
          </div>
          <Field label="What you can't have">
            <TextInput value={allergies} disabled={!item.canEdit} onChange={(e) => setAllergies(e.target.value)} onBlur={() => allergies !== p.allergies && update((d) => void (d.profile.allergies = allergies.slice(0, 300)))} placeholder="Peanuts, lactose" />
          </Field>
          <Field label="Foods you don't like">
            <TextInput value={dislikes} disabled={!item.canEdit} onChange={(e) => setDislikes(e.target.value)} onBlur={() => dislikes !== p.dislikes && update((d) => void (d.profile.dislikes = dislikes.slice(0, 300)))} placeholder="Mushrooms, olives" />
          </Field>
        </Card>
      </Section>
      <Section title="Units">
        <Card className="flex flex-col gap-3">
          <Row label="Energy">
            <Segmented size="sm" value={s.energy_unit} onChange={(v) => update((d) => void (d.settings.energy_unit = v))} options={[{ value: "kcal", label: "Calories" }, { value: "kJ", label: "Kilojoules" }]} />
          </Row>
          <Row label="Body weight">
            <Segmented size="sm" value={s.weight_unit} onChange={(v) => update((d) => void (d.settings.weight_unit = v))} options={[{ value: "kg", label: "kg" }, { value: "lb", label: "lb" }]} />
          </Row>
          <Row label="Water">
            <Segmented size="sm" value={s.water_unit} onChange={(v) => update((d) => void (d.settings.water_unit = v))} options={[{ value: "ml", label: "ml" }, { value: "floz", label: "fl oz" }]} />
          </Row>
          <Row label="Water button adds">
            <Select value={String(s.water_step_ml)} onChange={(e) => update((d) => void (d.settings.water_step_ml = Number(e.target.value)))} className="w-auto" aria-label="Water step">
              {[150, 200, 250, 330, 500, 750].map((n) => (
                <option key={n} value={n}>
                  {n} ml
                </option>
              ))}
            </Select>
          </Row>
          <Row label="Show vitamins and minerals">
            <Toggle checked={s.show_micros} onChange={(v) => update((d) => void (d.settings.show_micros = v))} label="Show vitamins and minerals" />
          </Row>
        </Card>
      </Section>
      <p className="flex items-start gap-2 px-1 text-xs text-[var(--text-muted)]">
        <Salad className="mt-px h-3.5 w-3.5 shrink-0" />
        This is general guidance. If you're expecting, ill, or food feels like a struggle, a doctor or dietitian can help far better than an app.
      </p>
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-[44px] items-center justify-between gap-3">
      <span className="text-sm text-[var(--text)]">{label}</span>
      {children}
    </div>
  );
}
