import { useEffect, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Field, Select, TextInput } from "@/components/shared/Field";

import { inEach } from "./say";
import { achievable, fromUnit, isCardio, setType, toUnit } from "./science";
import type { Exercise, SetLog, SetType, Settings } from "./types";

const TYPES: Record<SetType, string> = { working: "A normal set", warmup: "Warm-up", drop: "Drop set, lighter right after", failure: "Until nothing went any more" };

type Key = "kg" | "reps" | "minutes" | "seconds" | "km" | "meters";
const LABEL: Record<Exclude<Key, "kg">, string> = { reps: "Reps", minutes: "Minutes", seconds: "Seconds", km: "Kilometres", meters: "Metres" };

function keysOf(ex: Exercise, s: Settings): Key[] {
  const loaded = !!achievable(ex, s);
  if (ex.log === "duration") return isCardio(ex) ? ["minutes"] : loaded ? ["kg", "seconds"] : ["seconds"];
  if (ex.log === "distance") return loaded ? ["kg", "meters"] : ["km", "minutes"];
  return ["kg", "reps"];
}
const get = (x: SetLog, k: Key, s: Settings): number | null => {
  if (k === "kg") return toUnit(x.kg, s);
  if (k === "minutes") return x.seconds == null ? null : +(x.seconds / 60).toFixed(1);
  if (k === "km") return x.meters == null ? null : +(x.meters / 1000).toFixed(2);
  return x[k] ?? null;
};
const put = (k: Key, n: number | null, s: Settings): Partial<SetLog> => {
  if (k === "kg") return { kg: n === null ? null : Math.min(1500, fromUnit(n, s)) };
  if (k === "minutes") return { seconds: n === null ? null : Math.min(86_400, Math.round(n * 60)) };
  if (k === "km") return { meters: n === null ? null : n * 1000 };
  return { [k]: n === null ? null : Math.min(k === "reps" ? 1000 : 86_400, Math.round(n)) };
};

/** One set that is done: put it right, do it again, or take it out. */
export function SetSheet({ set, n, ex, s, onClose, onChange, onDrop, past }: { set: SetLog | null; n: number; ex: Exercise; s: Settings; onClose: () => void; onChange: (v: Partial<SetLog>) => void; onDrop: (again: boolean) => void; past?: boolean }) {
  const keys = keysOf(ex, s);
  const [text, setText] = useState<Partial<Record<Key, string>>>({});
  const [type, setTypeTo] = useState<SetType>("working");
  useEffect(() => {
    if (!set) return;
    setText(Object.fromEntries(keysOf(ex, s).map((k) => [k, String(get(set, k, s) ?? "")])));
    setTypeTo(setType(set));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set]);
  const save = () => {
    const v: Partial<SetLog> = type === setType(set ?? { id: "" }) ? {} : { type };
    for (const k of keys) {
      const t = (text[k] ?? "").replace(",", ".").trim();
      const now = t === "" ? null : parseFloat(t);
      if (now !== null && (!Number.isFinite(now) || now < 0)) continue;
      if (set && now !== get(set, k, s)) Object.assign(v, put(k, now, s));
    }
    if (Object.keys(v).length) onChange(v);
    onClose();
  };
  const unit = ex.log === "assisted" ? `${s.units} of help` : ex.log === "bodyweight_reps" ? `${s.units} extra` : inEach(ex) ? `${s.units} in each hand` : s.units;
  return (
    <Dialog
      open={!!set}
      onClose={onClose}
      title={n > 0 ? `Set ${n}` : "Set"}
      size="sm"
      footer={
        <Button variant="primary" size="lg" block onClick={save}>
          Save
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3">
          {keys.map((k) => (
            <Field key={k} label={k === "kg" ? unit : LABEL[k]}>
              <TextInput inputMode="decimal" value={text[k] ?? ""} onFocus={(e) => e.target.select()} onChange={(e) => setText((t) => ({ ...t, [k]: e.target.value }))} onKeyDown={(e) => e.key === "Enter" && save()} className="text-center !text-xl font-semibold tabular-nums" />
            </Field>
          ))}
        </div>
        <Field label="What it was">
          <Select value={type} onChange={(e) => setTypeTo(e.target.value as SetType)}>
            {(Object.keys(TYPES) as SetType[]).map((t) => (
              <option key={t} value={t}>
                {TYPES[t]}
              </option>
            ))}
          </Select>
        </Field>
        <div className="flex flex-wrap gap-2">
          {!past && <Button onClick={() => onDrop(true)}>Not done yet</Button>}
          <Button variant="ghost" onClick={() => onDrop(false)}>
            Take it out
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
