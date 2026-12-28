import type { Home, HomeEntity, HomeShows, RoomPick, RoomShows } from "@/api/home";

import { isDead, isEntrance } from "./kinds";

/**
 * Where the numbers on the page come from. Whoever looks after the home picks
 * the exact device; until then the server says the one it can only be, or
 * none (backend ``home/ours.py``). A pick that's gone or silent stays the
 * pick, and says so: nothing takes its place. Plain functions.
 */

type Has = Pick<Home, "entities" | "shows">;

const NO_ROOM_SHOWS: RoomShows = { temp: null, hum: null, speaker: null, air: null, lights_out: [], chosen: [], several: [] };
const NO_HOME_SHOWS: HomeShows = { temp: null, lights_out: [], doors_out: [], quiet: [], chosen: [], several: [] };
export const showsOf = (home: Has): HomeShows => home.shows?.home ?? NO_HOME_SHOWS;
export const roomShows = (home: Has, area: string): RoomShows => home.shows?.rooms?.[area] ?? NO_ROOM_SHOWS;

export interface Shown {
  id: string;
  /** ``null``: it isn't in the home any more. */
  e: HomeEntity | null;
  /** "21.4°", "52%"; "" when there's nothing to say. */
  says: string;
  /** Gone, or not answering. */
  silent: boolean;
}

/** A number read off a device, as it's said; "" when it isn't one. */
export function gauge(what: "temp" | "hum", e: HomeEntity): string {
  const raw = e.domain === "climate" ? (what === "temp" ? e.x?.cur : e.x?.hum) : e.state === "" ? undefined : Number(e.state);
  if (isDead(e) || typeof raw !== "number" || !Number.isFinite(raw)) return "";
  return what === "temp" ? `${Math.round(raw * 10) / 10}°` : `${Math.round(raw)}%`;
}

function shown(home: Has, id: string | null, what: "temp" | "hum"): Shown | null {
  if (!id) return null;
  const e = home.entities.find((o) => o.id === id) ?? null;
  const says = e ? gauge(what, e) : "";
  return { id, e, says, silent: says === "" };
}
/** A room's temperature or humidity. */
export const shownIn = (home: Has, area: string, what: "temp" | "hum") => shown(home, roomShows(home, area)[what], what);
/** The temperature that stands for the whole home. */
export const insideTemp = (home: Has) => shown(home, showsOf(home).temp, "temp");
/** The speaker or air con a room's card stands for. */
export function markOf(home: Has, area: string, what: "speaker" | "air"): HomeEntity | null {
  const id = roomShows(home, area)[what];
  return (id && home.entities.find((e) => e.id === id)) || null;
}

/** Whether a device can be what this value comes from. */
export function fits(what: RoomPick, e: HomeEntity): boolean {
  if (what === "speaker") return e.domain === "media_player";
  if (what === "air") return e.domain === "climate";
  const cls = what === "temp" ? "temperature" : "humidity";
  return (e.domain === "sensor" && e.cls === cls) || (e.domain === "climate" && typeof (what === "temp" ? e.x?.cur : e.x?.hum) === "number");
}

/** A lamp that its room's lamp, slider and glow count. */
export const counts = (e: HomeEntity) => e.domain === "light" && e.apart !== true;

export const DANGER: Record<string, string> = { smoke: "smoke", gas: "gas", carbon_monoxide: "carbon monoxide", moisture: "water" };
export type Warning = "door" | "danger" | "battery";
/** What the headline speaks up about by itself. */
export function warnsAbout(e: HomeEntity): Warning | null {
  if (e.domain === "lock" || isEntrance(e)) return "door";
  if (e.domain === "binary_sensor" && e.cls && e.cls in DANGER) return "danger";
  return e.cls === "battery" && (e.domain === "sensor" || e.domain === "binary_sensor") ? "battery" : null;
}
/** And what it says when one is left out: the thing it won't say. */
export const QUIET_WORDS: Record<Warning, string> = {
  door: "Promptly won't say when it's left unlocked or open.",
  danger: "Promptly won't say when it goes off.",
  battery: "Promptly won't say when it's running low.",
};
