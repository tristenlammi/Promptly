import { useEffect, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { Dialog } from "@/components/shared/Dialog";
import { Field, Select, TextInput } from "@/components/shared/Field";
import { ToggleRow } from "@/components/shared/Toggle";

import type { Library } from "./catalog";
import type { CustomExercise, LogType } from "./types";

const COUNTS: { value: LogType; label: string }[] = [
  { value: "weight_reps", label: "Weight and repetitions" },
  { value: "bodyweight_reps", label: "Repetitions with your own weight" },
  { value: "duration", label: "Time" },
  { value: "distance", label: "Distance" },
  { value: "assisted", label: "Repetitions with help from a machine" },
];
const KIT: [CustomExercise["equipment"], string][] = [
  ["dumbbell", "Dumbbells"], ["barbell", "Barbell"], ["machine", "A machine"], ["cable", "A cable"], ["kettlebell", "A kettlebell"], ["band", "A band"], ["bodyweight", "Nothing"],
  ["smith", "Smith machine"], ["ez_bar", "EZ bar"], ["trap_bar", "Trap bar"], ["pullup_bar", "Pull-up bar"], ["dip_station", "Dip bars"], ["rings", "Rings"], ["cardio", "A cardio machine"], ["sled", "A sled"],
];
/** The movement that goes with a muscle: for warm-ups, rests and "Taken?". */
const PATTERN: Record<string, string> = {
  chest: "push_h", front_delts: "push_v", side_delts: "raise", rear_delts: "fly", triceps: "extension", biceps: "curl", forearms: "curl", lats: "pull_v", upper_back: "pull_h", traps: "shrug",
  lower_back: "hinge", abs: "core", obliques: "core", glutes: "hip", quads: "squat", hamstrings: "knee_flex", adductors: "hip", abductors: "hip", calves: "calf",
};
const BIG = new Set(["squat", "hinge", "lunge", "push_h", "push_v", "pull_h", "pull_v", "carry", "olympic"]);

/** An exercise that isn't in the list yet. */
export function OwnExercise({ open, name: typed, lib, onClose, onSave }: { open: boolean; name: string; lib: Library; onClose: () => void; onSave: (c: CustomExercise) => void }) {
  const [name, setName] = useState(typed);
  const [primary, setPrimary] = useState<string[]>([]);
  const [equipment, setEquipment] = useState<CustomExercise["equipment"]>("dumbbell");
  const [log, setLog] = useState<LogType>("weight_reps");
  const [heavy, setHeavy] = useState<boolean | null>(null);
  useEffect(() => {
    if (!open) return;
    setName(typed);
    setPrimary([]);
    setHeavy(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const pattern = equipment === "cardio" ? "cardio" : PATTERN[primary[0]] ?? "core";
  const compound = heavy ?? BIG.has(pattern);
  const there = lib.list.some((e) => [e.name, e.short].some((n) => n?.toLowerCase() === name.trim().toLowerCase()));
  const save = () => {
    const base = `c_${name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "exercise"}`;
    let id = base;
    for (let n = 2; lib.byId[id]; n++) id = `${base}_${n}`;
    onSave({ id, name: name.trim(), primary: equipment === "cardio" ? [] : primary, secondary: [], equipment, pattern, log, compound, notes: "", archived: false });
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Your own exercise"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!name.trim() || there || (!primary.length && equipment !== "cardio")} onClick={save}>
            Add it
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Name" error={there ? "There is one with that name already." : undefined}>
          <TextInput value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Sandbag carry" />
        </Field>
        <Field label="What you need for it">
          <Select value={equipment} onChange={(e) => setEquipment(e.target.value as CustomExercise["equipment"])}>
            {KIT.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        {equipment !== "cardio" && (
          <div>
            <p className="ui-small mb-2 font-medium">What it trains, the main one first</p>
            <div className="flex flex-wrap gap-2">
              {Object.entries(lib.catalog.muscles).map(([m, info]) => (
                <Chip key={m} active={primary.includes(m)} onClick={() => setPrimary((p) => (p.includes(m) ? p.filter((x) => x !== m) : [...p, m].slice(0, 6)))}>
                  {info.label}
                </Chip>
              ))}
            </div>
          </div>
        )}
        <Field label="What you count">
          <Select value={log} onChange={(e) => setLog(e.target.value as LogType)}>
            {COUNTS.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </Select>
        </Field>
        {equipment !== "cardio" && <ToggleRow title="A big lift" detail="Longer rests, and warm-ups first" checked={compound} onChange={setHeavy} />}
      </div>
    </Dialog>
  );
}
