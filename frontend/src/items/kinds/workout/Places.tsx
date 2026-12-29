import { Plus } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Dialog } from "@/components/shared/Dialog";
import { Field, TextInput } from "@/components/shared/Field";
import type { ItemHandle } from "@/items/useItem";
import { uid } from "@/items/ui";

import { EQUIP_PRESETS } from "./catalog";
import type { Ctx } from "./ctx";
import { goToPlace, MAX_PLACES, placeNow, placesOf } from "./fit";
import { fmtW, fromUnit, toUnit } from "./science";
import type { Equip, Place, Settings, WorkoutData } from "./types";

const KIT_NAME: Record<string, string> = { gym: "Everything a gym has", home: "Rack, bar and dumbbells", db: "Dumbbells and a bench", bw: "Hardly anything" };

/** What there is to train with: one tap for the usual, or thing by thing. */
export function KitEditor({ s, set, ctx }: { s: Settings; set: (fn: (st: Settings) => void) => void; ctx: Ctx }) {
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const preset = EQUIP_PRESETS.find((p) => same(p.equipment, s.equipment))?.id;
  const all = Object.entries(ctx.lib.catalog.equipment).filter(([k]) => !["full_gym", "bodyweight"].includes(k));
  const has = (k: string) => s.equipment.includes("full_gym") || s.equipment.includes(k as Equip);
  return (
    <div className="flex flex-col gap-5">
      <div className="wk-kits" role="group" aria-label="What is there">
        {EQUIP_PRESETS.map((p) => (
          <button key={p.id} type="button" aria-pressed={preset === p.id} onClick={() => set((st) => void (st.equipment = [...p.equipment]))}>
            {KIT_NAME[p.id]}
          </button>
        ))}
      </div>
      {!s.equipment.includes("full_gym") && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Thing by thing">
          {all.map(([k, label]) => (
            <Chip key={k} active={has(k)} onClick={() => set((st) => void (st.equipment = st.equipment.includes(k as Equip) ? st.equipment.filter((x) => x !== k) : [...st.equipment, k as Equip]))}>
              {label}
            </Chip>
          ))}
        </div>
      )}
      {has("dumbbell") && !s.equipment.includes("full_gym") && (
        <Numbers key={`d${s.place}${s.units}`} label={`Your dumbbells, ${s.units} each`} hint="Empty: all sizes" value={s.dumbbells_kg} s={s} onSet={(v) => set((st) => void (st.dumbbells_kg = v.sort((a, b) => a - b)))} />
      )}
      {has("barbell") && (
        <div className="grid grid-cols-[1fr_2fr] gap-3">
          <One key={`b${s.place}${s.units}`} label={`Bar, ${s.units}`} value={s.bar_kg} s={s} onSet={(kg) => set((st) => void (st.bar_kg = Math.min(60, kg)))} />
          <Numbers key={`p${s.place}${s.units}`} label={`Plates, ${s.units}`} value={s.plates.map((p) => p.kg)} s={s} onSet={(v) => v.length && set((st) => void (st.plates = v.sort((a, b) => b - a).map((kg) => ({ kg, pairs: st.plates.find((p) => Math.abs(p.kg - kg) < 0.01)?.pairs ?? 10 }))))} />
        </div>
      )}
      {(has("machine") || has("cable")) && <One key={`m${s.place}${s.units}`} label={`Machines go up by, ${s.units}`} value={s.machine_step_kg} s={s} onSet={(kg) => kg > 0 && set((st) => void (st.machine_step_kg = Math.min(50, Math.max(0.1, kg))))} />}
    </div>
  );
}

const numbers = (text: string) => text.split(/[;\s]+|,(?=\s)|,(?!\d)/).map((x) => parseFloat(x.replace(",", "."))).filter((n) => Number.isFinite(n) && n > 0 && n <= 300);

function Numbers({ label, hint, value, s, onSet }: { label: string; hint?: string; value: number[]; s: Settings; onSet: (kg: number[]) => void }) {
  const [text, setText] = useState(() => value.map((x) => fmtW(x, s, false)).join("  "));
  return (
    <Field label={label} hint={hint}>
      <TextInput inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} onBlur={() => onSet([...new Set(numbers(text).map((n) => +fromUnit(n, s).toFixed(4)))])} />
    </Field>
  );
}

export function One({ label, value, s, onSet }: { label: string; value: number | null; s: Settings; onSet: (kg: number) => void }) {
  const [text, setText] = useState(() => (value == null ? "" : String(+(toUnit(value, s) ?? 0).toFixed(2))));
  return (
    <Field label={label}>
      <TextInput
        inputMode="decimal"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const n = parseFloat(text.replace(",", "."));
          if (Number.isFinite(n) && n >= 0) onSet(+fromUnit(n, s).toFixed(4));
        }}
      />
    </Field>
  );
}

/** Where you train, each with what is there. */
export function PlacesSheet({ open, onClose, item, ctx }: { open: boolean; onClose: () => void; item: ItemHandle<WorkoutData>; ctx: Ctx }) {
  const s = item.data.settings;
  const places = placesOf(s);
  const here = placeNow(s);
  const set = (fn: (st: Settings) => void) => item.update((d) => fn(d.settings));
  const add = () => {
    const id = uid("p");
    const name = ["Gym", "Home", "Away"].find((n) => !places.some((p) => p.name.toLowerCase() === n.toLowerCase())) ?? "Another place";
    set((st) => {
      st.places = placesOf(st);
      if (st.places.some((p) => p.id === id)) return;
      const kit = EQUIP_PRESETS.find((p) => p.id === (name === "Gym" ? "gym" : name === "Home" ? "db" : "bw"))!;
      const { places: _p, ...rest } = st;
      const made: Place = { ...structuredClone(placeKit(rest as Settings)), id, name, equipment: [...kit.equipment], dumbbells_kg: [], dumbbell_max_kg: null, kettlebells_kg: [] };
      st.places.push(made);
      goToPlace(st, id);
    });
  };
  const drop = async () => {
    if (!(await confirm({ title: `Take ${here.name} out?`, message: "Your workouts there stay.", confirmLabel: "Take out", danger: true }))) return;
    const to = places.find((p) => p.id !== here.id);
    if (!to) return;
    set((st) => {
      goToPlace(st, to.id);
      st.places = placesOf(st).filter((p) => p.id !== here.id);
    });
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Where you train"
      description="Exercises that can't be done there are swapped for ones that can."
      footer={
        <Button variant="primary" size="lg" block onClick={onClose}>
          Done
        </Button>
      }
    >
      <div tabIndex={-1} data-autofocus className="flex flex-col gap-5 outline-none">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Place">
          {places.map((p) => (
            <Chip key={p.id} active={p.id === here.id} onClick={() => set((st) => goToPlace(st, p.id))}>
              {p.name}
            </Chip>
          ))}
          {places.length < MAX_PLACES && (
            <Chip icon={<Plus className="h-4 w-4" />} onClick={add}>
              Another place
            </Chip>
          )}
        </div>
        <Field label="Name">
          <TextInput
            key={here.id}
            defaultValue={here.name}
            maxLength={40}
            onBlur={(e) => {
              const name = e.target.value.trim();
              if (name && name !== here.name)
                set((st) => {
                  st.places = placesOf(st);
                  const p = st.places.find((x) => x.id === here.id);
                  if (p) p.name = name;
                });
            }}
          />
        </Field>
        <KitEditor s={s} set={set} ctx={ctx} />
        {places.length > 1 && (
          <Button variant="ghost" className="self-start" onClick={() => void drop()}>
            Take {here.name} out
          </Button>
        )}
      </div>
    </Dialog>
  );
}

const placeKit = (s: Settings) => {
  const { equipment, dumbbells_kg, dumbbell_step_kg, dumbbell_max_kg, kettlebells_kg, machine_step_kg, bar_kg, ez_bar_kg, trap_bar_kg, plates } = s;
  return { equipment, dumbbells_kg, dumbbell_step_kg, dumbbell_max_kg, kettlebells_kg, machine_step_kg, bar_kg, ez_bar_kg, trap_bar_kg, plates };
};
