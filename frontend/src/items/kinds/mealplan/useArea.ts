import { useMemo } from "react";

import { useAuthStore } from "@/store/authStore";

import { areaFor, inSystem, type Area, type AreaSystem } from "./area";
import type { MealPlanData } from "./types";

/** How a recipe is shown: the reader's measures, the other system, or as
 *  its author wrote it. */
export type Measures = AreaSystem | "written";

export const MEASURES: { value: Measures; label: string }[] = [
  { value: "written", label: "As written" },
  { value: "metric", label: "Metric" },
  { value: "imperial", label: "US" },
];

/**
 * The measures of the person reading, not of the file: its owner's choice
 * is the app's own setting (shared with their account); anyone else it's
 * shared with gets their account's, or their country's.
 */
export function useArea(data: MealPlanData, isOwner: boolean): Area {
  const settings = useAuthStore((s) => s.user?.settings) as { units?: string; location?: string; timezone?: string } | undefined;
  const own = data.preferences.units;
  const { units, location, timezone } = settings ?? {};
  return useMemo(() => {
    const said = units === "metric" || units === "imperial" ? units : null;
    const zone = timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    return areaFor({ units: isOwner ? own : said, location, timezone: zone });
  }, [own, isOwner, units, location, timezone]);
}

/** The measures to start with: what the account says, else what's usual
 *  where the person is. */
export function useUsualUnits(fallback: AreaSystem): AreaSystem {
  const settings = useAuthStore((s) => s.user?.settings) as { units?: string; location?: string; timezone?: string } | undefined;
  if (settings?.units === "metric" || settings?.units === "imperial") return fallback;
  return areaFor({ location: settings?.location, timezone: settings?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone }).system;
}

/** The area to convert to for the chosen view (null = as written). */
export function areaIn(area: Area, m: Measures): Area | null {
  return m === "written" ? null : m === area.system ? area : inSystem(area, m);
}
