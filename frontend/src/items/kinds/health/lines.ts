import { userZone } from "./zone";
import { ageYears } from "./metrics";
import type { HealthData } from "./types";
import { useAuthStore } from "@/store/authStore";

/*
 * Which blood pressure is "over the line" for this person: mirrors
 * backend/app/items/kinds/health/lines.py, where each number's source and how
 * it was confirmed are written down. A doctor's own target always wins, and a
 * line is only ever held against an average, never against one reading.
 */

export interface Line {
  sys: number;
  dia: number;
  where: string;
  source: string;
  year: number;
}

export const LINES: Record<"" | "AU" | "GB" | "EU" | "US" | "CA", Line> = {
  AU: { sys: 135, dia: 85, where: "Australia", source: "National Heart Foundation of Australia, Guideline for the diagnosis and management of hypertension in adults", year: 2016 },
  GB: { sys: 135, dia: 85, where: "the UK", source: "NICE guideline NG136, Hypertension in adults", year: 2019 },
  EU: { sys: 135, dia: 85, where: "Europe", source: "European Society of Cardiology, Guidelines for the management of elevated blood pressure and hypertension", year: 2024 },
  US: { sys: 130, dia: 80, where: "the US", source: "American Heart Association and American College of Cardiology, High Blood Pressure Guideline", year: 2025 },
  CA: { sys: 130, dia: 80, where: "Canada", source: "Hypertension Canada, Primary care guideline", year: 2025 },
  "": { sys: 135, dia: 85, where: "", source: "International Society of Hypertension, Global Hypertension Practice Guidelines", year: 2020 },
};
const GB_FROM_80: Line = { ...LINES.GB, sys: 145, dia: 85, where: "the UK after 80" };

export type Country = keyof typeof LINES;

const WORDS: [Country, string[]][] = [
  ["AU", ["australia", "new south wales"]],
  ["GB", ["united kingdom", "great britain", "england", "scotland", "wales", "northern ireland", "uk", "u.k."]],
  ["US", ["united states", "usa", "u.s.a.", "u.s.", "us", "america"]],
  ["CA", ["canada"]],
  [
    "EU",
    (
      "austria,belgium,bulgaria,croatia,cyprus,czechia,czech republic,denmark,estonia,finland,france,germany,greece,hungary,iceland,ireland,italy,latvia,lithuania,luxembourg," +
      "malta,netherlands,the netherlands,norway,poland,portugal,romania,slovakia,slovenia,spain,sweden,switzerland,deutschland,österreich,schweiz,nederland,españa,italia"
    ).split(","),
  ],
];
const US_ZONES = "New_York,Chicago,Denver,Los_Angeles,Phoenix,Anchorage,Detroit,Boise,Juneau,Sitka,Nome,Adak,Menominee".split(",");
const CA_ZONES = "Toronto,Vancouver,Winnipeg,Edmonton,Halifax,St_Johns,Regina,Moncton,Whitehorse,Yellowknife,Iqaluit,Glace_Bay".split(",");
const NOT_EU = "Moscow,Istanbul,Kaliningrad,Samara,Volgograd,Saratov,Ulyanovsk,Astrakhan,Kirov,Minsk,Kiev,Kyiv,Simferopol,Chisinau".split(",");
const GB_ZONES = "London,Belfast,Jersey,Guernsey,Isle_of_Man".split(",");

/** What they wrote as where they live ("Perth, Australia"), else their time zone, else "". */
export function countryOf(location: string | null | undefined, zone: string | null | undefined): Country {
  const words = (location ?? "")
    .replace(/[()]/g, ",")
    .split(",")
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);
  for (const w of [...words].reverse()) for (const [key, names] of WORDS) if (names.includes(w)) return key;
  const last = words[words.length - 1];
  if (last) for (const [key, names] of WORDS) if (names.some((n) => n.length > 4 && last.endsWith(` ${n}`))) return key;
  const z = zone ?? "";
  const area = z.split("/")[0];
  const city = z.includes("/") ? z.slice(z.lastIndexOf("/") + 1) : "";
  if (area === "Australia") return "AU";
  if (area === "Europe") return GB_ZONES.includes(city) ? "GB" : NOT_EU.includes(city) ? "" : "EU";
  if (area === "US" || (area === "America" && (US_ZONES.includes(city) || /\/(Indiana|Kentucky|North_Dakota)\//.test(z))) || z === "Pacific/Honolulu") return "US";
  if (area === "Canada" || (area === "America" && CA_ZONES.includes(city))) return "CA";
  return "";
}

/** The country this person's line comes from: their choice, else where they live. */
export function countryFor(data: HealthData): Country {
  const own = data.settings.country;
  if (own) return own === "other" ? "" : own;
  let location = "";
  try {
    location = (useAuthStore.getState().user?.settings as { location?: string } | undefined)?.location ?? "";
  } catch {
    // no store (tests)
  }
  return countryOf(location, userZone() || Intl.DateTimeFormat().resolvedOptions().timeZone);
}

export interface OwnLine {
  sys: number;
  dia: number;
  /** "the usual line in Australia" */
  words: string;
  source: string;
  year: number | null;
  own: boolean;
}

export function lineFor(data: HealthData, country: Country, today: string): OwnLine {
  const t = data.settings.bp_target;
  if (t) {
    const who = t.who.trim();
    return { sys: t.sys, dia: t.dia, words: `the line ${who || "your doctor"} gave you`, source: who || "Your doctor", year: null, own: true };
  }
  const ln = country === "GB" && (ageYears(data.profile.birth_date, today) ?? 0) >= 80 ? GB_FROM_80 : LINES[country];
  return { sys: ln.sys, dia: ln.dia, words: ln.where ? `the usual line in ${ln.where}` : "the usual line", source: ln.source, year: ln.year, own: false };
}
