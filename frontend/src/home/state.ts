import type { Home, HomeEntity } from "@/api/home";

import { byKind, isDead, isEntrance, isLightOn, isScene, isTile, isZone, keyOf, shut, unitOf } from "./kinds";
import { isReading, sinceWords, stateWords } from "./words";

/** How the home is, worked out from its devices: the headline, the facts under it, what needs a look, a room in a line. Plain functions. */

// ------------------------------------------------------------------ whether it can be reached

export type Reach = "well" | "starting" | "away";

/** This server's own box is back within a minute or two of a restart (longer the first time). Past this, it isn't coming. */
const SLOW_MS = 10 * 60_000;

export function reachOf(home: Home, now = Date.now()): Reach {
  if (home.boxes.length === 0 || home.boxes.some((b) => b.ready)) return "well";
  const coming = (b: Home["boxes"][number]) => b.online || (b.builtin && (!b.last_seen_at || now - Date.parse(b.last_seen_at) < SLOW_MS));
  return home.boxes.some(coming) ? "starting" : "away";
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

const DANGER: Record<string, string> = { smoke: "smoke", gas: "gas", carbon_monoxide: "carbon monoxide", moisture: "water" };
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
  for (const e of home.entities) {
    const key = keyOf(e);
    if (!e.online) continue; // its whole box is away: said once, below
    const since = sinceWords(e.at, now);
    if (e.domain === "binary_sensor" && e.cls && e.cls in DANGER && e.state === "on") {
      out.push({ key, entity: e, title: `${e.name} noticed ${DANGER[e.cls]}`, say: since ? upper(since) : "Right now", loud: true, danger: true });
    } else if (e.domain === "lock" && e.state === "jammed") {
      out.push({ key, entity: e, title: `${e.name} is jammed`, say: "It couldn't lock. Check the door is closed, then try again.", fix: { words: "Lock it", action: "lock" }, loud: true });
    } else if (e.domain === "lock" && shut(e) === false && e.state !== "locking") {
      out.push({ key, entity: e, title: `${e.name} is unlocked`, say: `Unlocked ${since || "right now"}`, fix: { words: "Lock it", action: "lock" }, loud: true });
    } else if (isEntrance(e) && shut(e) === false) {
      out.push({ key, entity: e, title: `${e.name} is open`, say: `Open ${since || "right now"}`, fix: e.state === "open" ? { words: "Close it", action: "close" } : undefined, loud: true });
    } else if (e.state === "unavailable" && isTile(e, home.entities) && !e.grp) {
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
  const boxes = home.boxes.filter((b) => !b.online && !b.builtin);
  if (boxes.length > 0 && boxes.length < home.boxes.length) out.push({ key: `box ${boxes[0].id}`, title: `${boxes[0].name} is offline`, say: "Check it has power and is plugged into your router. Its devices come back by themselves.", loud: true });
  const rank = (i: Issue) => (i.danger ? 2 : i.loud ? 1 : 0);
  return out.sort((a, b) => rank(b) - rank(a));
}

export function headline(issues: Issue[]): string {
  if (issues.length === 0) return "All is well";
  if (issues[0].loud || issues.length === 1) return issues[0].title;
  return `${issues.length} things to look at`;
}

// ------------------------------------------------------------------ the facts

export const doorsOf = (home: Pick<Home, "entities">) => home.entities.filter((e) => e.domain === "lock" || isEntrance(e)).sort(byKind);
export const lightsOn = (home: Pick<Home, "entities">) => home.entities.filter((e) => isLightOn(e) && e.online);
/** Playing along with another speaker: the other one is what's asked and shown. */
export const follows = (home: Pick<Home, "entities">, e: HomeEntity) =>
  home.entities.some((o) => o.domain === "media_player" && o.box_id === e.box_id && o.id !== e.id && o.x?.members?.[0] === o.id && o.x.members.includes(e.id));
/** What's playing: speakers playing together are one. */
export const playing = (home: Pick<Home, "entities">) => home.entities.filter((e) => e.domain === "media_player" && e.state === "playing" && !e.grp && !follows(home, e));
/** The air con (or heater) whose temperature stands for the home. */
export const mainAir = (home: Pick<Home, "entities">) => home.entities.find((e) => e.domain === "climate" && !isZone(e) && e.online && typeof e.x?.cur === "number") ?? null;

// ------------------------------------------------------------------ a room

export interface RoomSays {
  words: string;
  music: boolean;
  /** Air is blowing into it, and which kind. */
  air: "cool" | "heat" | null;
  open: boolean;
  silent: boolean;
}

/** Whether an air con is heating: its colour, and a zone's by its unit. */
export const airKind = (state: string): "cool" | "heat" => (state === "heat" ? "heat" : "cool");

export function temperatureIn(list: HomeEntity[]): HomeEntity | null {
  return list.find((e) => e.domain === "sensor" && e.cls === "temperature" && !isDead(e) && Number.isFinite(Number(e.state))) ?? list.find((e) => e.domain === "climate" && typeof e.x?.cur === "number" && !isDead(e)) ?? null;
}
export const humidityIn = (list: HomeEntity[]) => list.find((e) => e.domain === "sensor" && e.cls === "humidity" && !isDead(e)) ?? null;
export const reading = (e: HomeEntity) => (e.domain === "climate" ? `${Math.round((e.x?.cur ?? 0) * 10) / 10}°` : e.cls === "temperature" ? `${Math.round(Number(e.state) * 10) / 10}°` : e.cls === "humidity" ? `${Math.round(Number(e.state))}%` : stateWords(e));

export function roomSays(list: HomeEntity[], all: HomeEntity[]): RoomSays {
  const lights = list.filter((e) => e.domain === "light");
  const on = lights.filter(isLightOn).length;
  const temp = temperatureIn(list);
  const things = new Set(list.filter((e) => !isScene(e)).map((e) => `${e.box_id}/${e.dev ?? e.id}`)).size;
  const words = [on ? `${on} light${on === 1 ? "" : "s"}` : lights.length ? "Lights off" : "", temp ? reading(temp) : ""].filter(Boolean).join(", ");
  const blowing = list.find((e) => {
    if (e.domain !== "climate" || isDead(e) || e.state === "off") return false;
    const unit = unitOf(all, e);
    return isZone(e) ? !!unit && unit.state !== "off" : true;
  });
  return {
    words: words || `${things} ${things === 1 ? "thing" : "things"}`,
    music: list.some((e) => e.domain === "media_player" && e.state === "playing"),
    air: blowing ? airKind((isZone(blowing) ? unitOf(all, blowing) : blowing)?.state ?? "cool") : null,
    open: list.some((e) => (e.domain === "lock" || isEntrance(e)) && shut(e) === false),
    silent: list.some((e) => e.online && e.state === "unavailable" && !isReading(e)),
  };
}

/** How bright a room is: the middle of the lights that are on. 0: all off. */
export function levelOf(lights: HomeEntity[]): number {
  const on = lights.filter(isLightOn);
  return on.length ? Math.max(1, Math.round(on.reduce((n, e) => n + (e.bri ?? 100), 0) / on.length)) : 0;
}
