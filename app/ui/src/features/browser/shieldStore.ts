import type { PpShieldCall, PpShieldPage, PpShieldSettings } from "@/lib/shell";
import { web } from "./store";

/** Asks the shell about ads and trackers (`web/shield`). `undefined`: it was refused, and a toast said why. */
export const shield = (call: PpShieldCall, id?: number) => web("shield", { call, ...(id === undefined ? {} : { id }) }) as Promise<PpShieldSettings | undefined>;

export const stoppedOn = (id: number) => web("shield", { call: { do: "page" }, id }) as Promise<PpShieldPage | undefined>;

export const COOKIES = "annoyances-cookies";

/** How much is stopped on a site, by the shell's numbers. */
export const LEVELS = [
  { level: 1, label: "Light", hint: "Ads and trackers don't load, and nothing else on the page is touched. For a page that looks wrong." },
  { level: 2, label: "Normal", hint: "Ads and trackers don't load, and the places they leave are tidied up." },
  { level: 3, label: "Strong", hint: "Also hides whatever looks like an ad. Now and then that hides too much." },
] as const;
