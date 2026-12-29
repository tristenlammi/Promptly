import type { HealthData } from "./types";

/** The parts of Records, and the addresses that lead to them. */
export type Pane = "results" | "visits" | "medicines" | "felt" | "vaccinations" | "cycle" | "about" | "everything" | "settings";

const OLD: Record<string, Pane> = {
  results: "results", labs: "results", visits: "visits", appointments: "visits", medicines: "medicines", meds: "medicines", felt: "felt", symptoms: "felt",
  vaccinations: "vaccinations", vaccines: "vaccinations", cycle: "cycle", about: "about", profile: "about", everything: "everything", history: "everything", settings: "settings",
};

/** ``?tab=`` as a part of Records; null for Now, or for Records' own list. */
export function paneOf(tab: string | null, data: HealthData): Pane | null {
  const p = tab ? (OLD[tab] ?? null) : null;
  return p === "cycle" && !data.settings.cycle_tracking ? null : p;
}
