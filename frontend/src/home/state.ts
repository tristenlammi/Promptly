import type { Home, HomeEntity } from "@/api/home";

import { byKind, isDead, isEntrance, isLightOn, isScene, isTile, isZone, keyOf, shut, unitOf } from "./kinds";
import { counts, DANGER, markOf, roomShows, shownIn, showsOf } from "./shows";
import { isReading, sinceWords, stateWords } from "./words";

/** How the home is, worked out from its devices: the headline, the facts under it, what needs a look, a room in a line. Plain functions. */

// ------------------------------------------------------------------ whether it can be reached

export type Reach = "well" | "starting" | "away";

/** "Starting": on its way, and nothing has gone wrong yet. */
export function reachOf(home: Pick<Home, "boxes">): Reach {
  const box = home.boxes[0];
  return !box || box.online ? "well" : box.trouble ? "away" : "starting";
}

// ------------------------------------------------------------------ what needs a look

export interface Issue {
  key: string;
  entity?: HomeEntity;
  title: string;
  say: string;
  /** What puts it right, one tap away. */
  fix?: { words: string; action: "lock" | "close" };
  /** Someone could walk in, or something is burning or leaking: it is the headline. */
  loud: boolean;
  /** Burning or leaking: ahead of a door. */
  danger?: boolean;
}

const LOW = 15;
/** Something silent for longer than this (a bulb that was thrown out) stops being news. */
const OLD_S = 24 * 3600;

const quiet = (at?: number, now?: number) => {
  const since = sinceWords(at, now);
  return since === "just now" ? "It stopped answering just now" : `Not heard from ${since || "for a while"}`;
};
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function issuesOf(home: Home): Issue[] {
  const { now } = home;
  const out: Issue[] = [];
  const silent: HomeEntity[] = [];
  // Only ever what somebody took out on purpose: a new door or alarm warns by itself.
  const quieted = new Set(showsOf(home).quiet);
  for (const e of home.entities) {
    const key = keyOf(e);
    if (!e.online || quieted.has(e.id)) continue; // (all of it is away: the page says that once)
    const since = sinceWords(e.at, now);
    if (e.domain === "binary_sensor" && e.cls && e.cls in DANGER && e.state === "on") {
      out.push({ key, entity: e, title: `${e.name} noticed ${DANGER[e.cls]}`, say: since ? upper(since) : "Right now", loud: true, danger: true });
    } else if (e.domain === "lock" && e.state === "jammed") {
      out.push({ key, entity: e, title: `${e.name} is jammed`, say: "It couldn't lock. Check the door is closed, then try again.", fix: { words: "Lock it", action: "lock" }, loud: true });
    } else if (e.domain === "lock" && shut(e) === false && e.state !== "locking") {
      out.push({ key, entity: e, title: `${e.name} is unlocked`, say: `Unlocked ${since || "right now"}`, fix: { words: "Lock it", action: "lock" }, loud: true });
    } else if (isEntrance(e) && shut(e) === false) {
      out.push({ key, entity: e, title: `${e.name} is open`, say: `Open ${since || "right now"}`, fix: e.state === "open" ? { words: "Close it", action: "close" } : undefined, loud: true });
    } else if (e.state === "unavailable" && !e.aux && isTile(e, home.entities) && !e.grp) {
      if (e.at && now && now - e.at < OLD_S) silent.push(e);
    } else if ((e.cls === "battery" && e.domain === "sensor" && Number(e.state) < LOW) || (e.cls === "battery" && e.domain === "binary_sensor" && e.state === "on")) {
      const whose = e.name.replace(/\s*battery( level)?$/i, "") || e.name;
      out.push({ key, entity: e, title: `${whose}: battery is low`, say: e.domain === "sensor" ? `${Math.round(Number(e.state))}% left` : "It says it needs a new one soon", loud: false });
    }
  }
  if (silent.length > 0) {
    const one = silent[0];
    out.push(
      silent.length === 1
        ? { key: keyOf(one), entity: one, title: `${one.name} isn't answering`, say: `${quiet(one.at, now)}. Check it has power at the switch.`, loud: false }
        : { key: "silent", title: `${silent.length} devices aren't answering`, say: `${silent.slice(0, 3).map((e) => e.name).join(", ")}${silent.length > 3 ? ` and ${silent.length - 3} more` : ""}. Check they have power at the switch.`, loud: false },
    );
  }
  const rank = (i: Issue) => (i.danger ? 2 : i.loud ? 1 : 0);
  return out.sort((a, b) => rank(b) - rank(a));
}

export function headline(issues: Issue[]): string {
  if (issues.length === 0) return "All is well";
  if (issues[0].loud || issues.length === 1) return issues[0].title;
  return `${issues.length} things to look at`;
}

// ------------------------------------------------------------------ the facts

/** The locks and doors that "Locked" stands for. */
export function doorsOf(home: Pick<Home, "entities" | "shows">): HomeEntity[] {
  const out = new Set(showsOf(home).doors_out);
  return home.entities.filter((e) => (e.domain === "lock" || isEntrance(e)) && !out.has(e.id)).sort(byKind);
}
/** How they are, in a word; ``null`` when none of them says. A door that's wired as a switch never does. */
export function lockedUp(doors: HomeEntity[]): { words: string; open: boolean } | null {
  const known = doors.filter((e) => e.online && shut(e) !== null);
  if (known.length === 0) return null;
  const open = known.filter((e) => shut(e) === false);
  if (open.length > 0) return { words: open[0].domain === "lock" ? "Not locked" : "Open", open: true };
  return { words: known.some((e) => e.domain === "lock") ? "Locked" : "Closed", open: false };
}
/** The lights the count is of. */
export function countedLights(home: Pick<Home, "entities" | "shows">): HomeEntity[] {
  const out = new Set(showsOf(home).lights_out);
  return home.entities.filter((e) => counts(e) && !out.has(e.id));
}
export const lightsOn = (home: Pick<Home, "entities" | "shows">) => countedLights(home).filter((e) => isLightOn(e) && e.online);
/** Playing along with another speaker: the other one is what's asked and shown. */
export const follows = (home: Pick<Home, "entities">, e: HomeEntity) =>
  home.entities.some((o) => o.domain === "media_player" && o.box_id === e.box_id && o.id !== e.id && o.x?.members?.[0] === o.id && o.x.members.includes(e.id));
/** What's playing: speakers playing together are one. */
export const playing = (home: Pick<Home, "entities">) => home.entities.filter((e) => e.domain === "media_player" && e.state === "playing" && !e.grp && !follows(home, e));
// ------------------------------------------------------------------ a room

export const SILENT = "Sensor isn't answering";

export interface RoomSays {
  words: string;
  /** A sensor it was told to show has gone quiet: said instead of its number. */
  missing: string;
  music: boolean;
  /** Air is blowing into it, and which kind. */
  air: "cool" | "heat" | null;
  open: boolean;
  silent: boolean;
}

/** Whether an air con is heating: its colour, and a zone's by its unit. */
export const airKind = (state: string): "cool" | "heat" => (state === "heat" ? "heat" : "cool");

export const reading = (e: HomeEntity) => (e.domain === "climate" ? `${Math.round((e.x?.cur ?? 0) * 10) / 10}°` : e.cls === "temperature" ? `${Math.round(Number(e.state) * 10) / 10}°` : e.cls === "humidity" ? `${Math.round(Number(e.state))}%` : stateWords(e));

/** A room in a line, from what its card was told to show. ``list``: what's in it. */
export function roomSays(home: Pick<Home, "entities" | "shows">, area: string, list: HomeEntity[]): RoomSays {
  const lights = list.filter(counts);
  const on = lights.filter(isLightOn).length;
  const from = roomShows(home, area);
  const quieted = new Set(showsOf(home).quiet);
  const temp = shownIn(home, area, "temp");
  // (Humidity is on the room's own page; on its card once somebody picked it.)
  const hum = from.chosen.includes("hum") ? shownIn(home, area, "hum") : null;
  const numbers = [temp, hum].filter((s) => s !== null);
  const things = new Set(list.filter((e) => !isScene(e) && !e.aux).map((e) => `${e.box_id}/${e.dev ?? e.id}`)).size;
  const words = [on ? `${on} light${on === 1 ? "" : "s"}` : lights.length ? "Lights off" : "", ...numbers.map((s) => s.says)].filter(Boolean).join(", ");
  const air = markOf(home, area, "air");
  const unit = air && (isZone(air) ? unitOf(home.entities, air) : air);
  const blowing = air && unit && !isDead(air) && air.state !== "off" && unit.state !== "off" ? unit : null;
  return {
    words: words || (numbers.length > 0 ? "" : `${things} ${things === 1 ? "thing" : "things"}`),
    missing: numbers.some((s) => s.silent) ? SILENT : "",
    music: markOf(home, area, "speaker")?.state === "playing",
    air: blowing ? airKind(blowing.state) : null,
    open: list.some((e) => (e.domain === "lock" || isEntrance(e)) && shut(e) === false && !quieted.has(e.id)),
    silent: list.some((e) => e.online && !e.aux && e.state === "unavailable" && !isReading(e)),
  };
}

/** How bright a room is: the middle of the lights that are on. 0: all off. */
export function levelOf(lights: HomeEntity[]): number {
  const on = lights.filter(isLightOn);
  return on.length ? Math.max(1, Math.round(on.reduce((n, e) => n + (e.bri ?? 100), 0) / on.length)) : 0;
}
