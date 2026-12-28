import type { HomeEntity } from "@/api/home";

/** The colour a lamp gives, for its tile and for its pool of light. */

const KELVIN: [number, string][] = [[2200, "#FFAE57"], [2700, "#FFC26B"], [3000, "#FFD086"], [3500, "#FFDDA6"], [4000, "#FFE8C4"], [5000, "#F7EFE2"], [6500, "#D5E4FF"]];
const hex = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");
const part = (c: string, at: number) => parseInt(c.slice(at, at + 2), 16);

export function kelvin(k: number): string {
  let i = 0;
  while (i < KELVIN.length - 2 && k > KELVIN[i + 1][0]) i++;
  const [a, b] = [KELVIN[i], KELVIN[i + 1]];
  const f = Math.min(1, Math.max(0, (k - a[0]) / (b[0] - a[0])));
  return "#" + [1, 3, 5].map((n) => hex(part(a[1], n) + (part(b[1], n) - part(a[1], n)) * f)).join("");
}

/** A lamp's own colour as light looks: a little paler than the pure colour it was asked for. */
const soft = (rgb: readonly number[]) => "#" + rgb.map((c) => hex(c + (255 - c) * 0.28)).join("");

/** A light in a white mode also reports a colour: its warmth is the truth. */
export function colourOf(e: HomeEntity): string {
  if (typeof e.x?.k === "number") return kelvin(e.x.k);
  return e.x?.rgb ? soft(e.x.rgb) : kelvin(2700);
}

/** Green, blue or violet: it keeps its own colour at night instead of turning amber. */
export const isTint = (e: HomeEntity) => typeof e.x?.k !== "number" && !!e.x?.rgb && e.x.rgb[0] + (255 - e.x.rgb[0]) * 0.28 < 208;

/** White or a colour, the few that are one tap away. */
export const WARMTHS: [string, number][] = [["Candle", 2200], ["Warm", 2700], ["Neutral", 3500], ["Cool", 4500], ["Daylight", 6500]];
export const COLOURS: [string, [number, number, number]][] = [
  ["Red", [255, 60, 50]], ["Orange", [255, 140, 30]], ["Yellow", [255, 220, 60]], ["Green", [70, 220, 110]], ["Blue", [60, 130, 255]], ["Purple", [170, 90, 255]], ["Pink", [255, 105, 180]],
];
export const swatch = soft;
