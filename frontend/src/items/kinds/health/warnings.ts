import { redFlags, urgent } from "./how";
import { bpCategory, fmtMetric, glucoseBand, metricDef, spo2Band } from "./metrics";
import type { HealthData } from "./types";

/* What stands above the sentence when it has to: real warnings, in the words
 * they always had. When there is one, the sentence points to it (./how.ts). */

export interface Warning {
  key: string;
  title: string;
  text: string;
}

export function warnings(data: HealthData, now: string): Warning[] {
  const s = data.settings;
  const last = (metric: string) => data.readings.reduce<HealthData["readings"][number] | null>((a, r) => (r.metric === metric && (!a || r.at >= a.at) ? r : a), null);
  return urgent(data, now).flatMap((key): Warning[] => {
    if (key.startsWith("symptom:")) {
      const x = data.symptoms.find((y) => y.at.slice(0, 10) === now.slice(0, 10) && redFlags(`${y.name} ${y.note} ${y.tags.join(" ")}`));
      return [
        {
          key,
          title: `${x?.name ?? "This"} may be an emergency sign`,
          text: "Call emergency services, or go to the nearest emergency department now. Don't wait to see if it passes. For thoughts of suicide or self-harm, contact a crisis line or emergency services immediately.",
        },
      ];
    }
    const r = last(key);
    const def = metricDef(data, key);
    if (!r || !def) return [];
    if (key === "bp") return [{ key, title: `Blood pressure ${r.sys}/${r.dia} is in the crisis range`, text: bpCategory(r.sys, r.dia)?.advice ?? "" }];
    const shown = fmtMetric(def, r.value, s);
    if (key === "glucose") {
      const b = glucoseBand(r.value as number, r.context, s.glucose_unit);
      return [{ key, title: `Glucose ${shown} is ${b.id === "very_high" ? "very high" : "low"}`, text: b.advice ?? "" }];
    }
    if (key === "spo2") {
      const b = spo2Band(r.value as number);
      return [{ key, title: `Blood oxygen ${shown} is ${b.label.toLowerCase()}`, text: b.advice ?? "" }];
    }
    return [{ key, title: `Temperature ${shown} is ${(r.value as number) < 35 ? "low (hypothermia range)" : "a high fever"}`, text: "Seek medical advice." }];
  });
}
