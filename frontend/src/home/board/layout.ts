import type { Home, HomeEntity } from "@/api/home";

import { byKind, isEntrance, isScene, isTile, isZone, keyOf } from "../kinds";
import { follows } from "../state";
import { isReading } from "../words";
import { wideKind } from "./wide";

/**
 * A person's own layout of a home's page: a list of widgets, in order, each
 * with a size. Plain functions, no drawing.
 *
 * - ``device``: one device (``key``). Small is its tile; bigger has its main
 *   control on it (a light's brightness, an air con's temperature).
 * - ``room``: a room (``area``). Small and medium are its lit card; large
 *   has its devices underneath.
 * - ``scenes``: scene buttons (``items``; none: the home's own).
 * - ``group``: devices picked by hand, with one switch for them all (``items``,
 *   ``title``). "Favourites" is a group.
 * - ``music``: what's playing, or one speaker (``key``) if it was picked.
 * - ``lights``: how many are on, and all of them off.
 * - ``automations``: the home's automations, a tap away.
 * - ``rest``: a card for every room that has no widget of its own, so a room
 *   made later still shows up.
 *
 * Nobody has a saved layout until they customise: until then the page is
 * ``startingLayout``, worked out from what the home has. A layout saved by an
 * older version is drawn as it is; a size its widget no longer has becomes
 * the nearest one it does (``sizeOf``).
 */

export type WidgetType = "device" | "room" | "scenes" | "group" | "music" | "lights" | "automations" | "rest";
export type WidgetSize = "s" | "m" | "l";

export interface Widget {
  id: string;
  type: WidgetType;
  size: WidgetSize;
  title?: string;
  key?: string;
  area?: string;
  items?: string[];
}

export const MAX_WIDGETS = 60;
export const MAX_ITEMS = 40;

const TYPES: WidgetType[] = ["device", "room", "scenes", "group", "music", "lights", "automations", "rest"];

/** The sizes that may be saved for a kind of widget, smallest first. */
export function sizesOf(w: Pick<Widget, "type" | "items">): WidgetSize[] {
  if (w.type === "device" || w.type === "room") return ["s", "m", "l"];
  if (w.type === "scenes") return (w.items?.length ?? 0) === 1 ? ["s", "m", "l"] : ["m", "l"];
  if (w.type === "rest" || w.type === "automations") return ["l"];
  if (w.type === "lights") return ["m"];
  return ["m", "l"];
}

/** The sizes this one can really be: a plug has nothing more to show at twice the width. */
export function sizesIn(home: Pick<Home, "entities">, w: Widget): WidgetSize[] {
  if (w.type === "device") {
    const e = find(home, w.key);
    const kind = e ? wideKind(e) : null;
    return kind === null ? ["s"] : kind === "air" || kind === "sound" ? ["s", "m", "l"] : ["s", "m"];
  }
  if (w.type === "room") return (w.area ?? "") === "" ? ["l"] : ["s", "m", "l"];
  if (w.type === "scenes") return w.items?.length === 1 ? ["s", "l"] : ["l"];
  if (w.type === "music") return ["m", "l"];
  if (w.type === "lights") return ["m"];
  return ["l"];
}

/** The size it is drawn at: its own, or the nearest it can be. */
export function sizeOf(home: Pick<Home, "entities">, w: Widget): WidgetSize {
  const can = sizesIn(home, w);
  return can.includes(w.size) ? w.size : can[can.length - 1];
}

/** Across the whole page: rows of scenes, groups, rooms. */
export function isFull(home: Pick<Home, "entities">, w: Widget): boolean {
  return ["rest", "group", "automations"].includes(w.type) || ((w.type === "room" || w.type === "scenes") && sizeOf(home, w) === "l");
}

export const SIZE_WORDS: Record<WidgetSize, string> = { s: "small", m: "wide", l: "large" };

let seq = 0;
/** A short id, different from every one in ``taken``. */
export function newId(taken: Iterable<string> = []): string {
  const have = new Set(taken);
  for (;;) {
    seq += 1;
    const id = `w${Date.now().toString(36)}${seq.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`.slice(0, 24);
    if (!have.has(id)) return id;
  }
}

/** The rooms that have something in them, in the order set under Rooms; "" (no room yet) last. */
export function roomsOf(home: Pick<Home, "areas" | "entities">): { id: string; name: string; list: HomeEntity[] }[] {
  const known = new Map(home.areas.map((a) => [a.id, a]));
  const groups = new Map<string, HomeEntity[]>();
  for (const e of home.entities) {
    const key = e.area && known.has(e.area) ? e.area : "";
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const out: { id: string; name: string; list: HomeEntity[] }[] = [];
  for (const a of home.areas) if (groups.has(a.id)) out.push({ id: a.id, name: a.name, list: groups.get(a.id)! });
  if (groups.has("")) out.push({ id: "", name: NO_ROOM, list: groups.get("")! });
  return out;
}

export const NO_ROOM = "Not in a room yet";

/**
 * The page before anyone has customised it, and what customising starts
 * from: the home's scenes; its air con if it has just one, its doors (or, with none, its
 * lights) and what's playing in one row; every room; its automations.
 */
export function startingLayout(home: Pick<Home, "areas" | "entities">): Widget[] {
  const out: Widget[] = [];
  const put = (id: string, w: Omit<Widget, "id">) => out.push({ id, ...w });
  const all = (f: (e: HomeEntity) => boolean) => home.entities.filter(f).sort(byKind);
  if (scenesIn(home).length > 0) put("scenes", { type: "scenes", size: "l" });
  const airs = all((e) => e.domain === "climate" && !isZone(e));
  const air = airs[0];
  // (With several, none stands for the home: each is in its room.)
  if (airs.length === 1) put("air", { type: "device", size: "m", key: keyOf(air), title: air.name });
  // The front door first; then a garage door or a gate, if there is one, or another lock.
  const locks = all((e) => e.domain === "lock").sort((a, b) => Number(/front/i.test(b.name)) - Number(/front/i.test(a.name)));
  const gates = all((e) => e.domain !== "lock" && isEntrance(e));
  const doors = [...locks.slice(0, 1), ...gates, ...locks.slice(1)].slice(0, 2);
  doors.forEach((e, i) => put(`door${i}`, { type: "device", size: "s", key: keyOf(e), title: e.name }));
  if (doors.length === 0 && all((e) => e.domain === "light").length > 1) put("lights", { type: "lights", size: "m" });
  if (speakersOf(home).length > 0) put("music", { type: "music", size: "m" });
  put("rest", { type: "rest", size: "l" });
  put("automations", { type: "automations", size: "l" });
  return out;
}

/** The rooms "everything else" shows: those with no room widget of their own. What's in no room is left out if it's on the page already. */
export function restRooms(home: Pick<Home, "areas" | "entities">, widgets: Widget[]) {
  const placed = new Set(widgets.filter((w) => w.type === "room").map((w) => w.area ?? ""));
  const own = new Set(widgets.filter((w) => w.type === "device" && w.key).map((w) => idOf(w.key!)));
  return roomsOf(home)
    .filter((r) => !placed.has(r.id))
    .map((r) => (r.id ? r : { ...r, list: r.list.filter((e) => !own.has(e.id)) }))
    .filter((r) => r.list.length > 0);
}

/**
 * How many columns each widget takes on a page this wide, so a row isn't
 * left half empty: a wide one next to a hole grows into it. Only between two
 * widgets that go right across; and never where something two rows tall
 * makes the packing anyone's guess.
 */
export function spansOf(cells: ("full" | WidgetSize)[], columns: number): number[] {
  const out = cells.map((c) => (c === "full" ? columns : c === "s" ? 1 : 2));
  let run: number[] = [];
  const settle = () => {
    if (!run.some((i) => cells[i] === "l")) {
      const rows: { free: number; wide: number }[] = [];
      for (const i of run) {
        let row = rows.find((r) => r.free >= out[i]);
        if (!row) rows.push((row = { free: columns, wide: -1 }));
        row.free -= out[i];
        if (out[i] === 2) row.wide = i;
      }
      for (const r of rows) if (r.wide >= 0 && r.free > 0 && 2 + r.free <= 4) out[r.wide] += r.free;
    }
    run = [];
  };
  cells.forEach((c, i) => (c === "full" ? settle() : run.push(i)));
  settle();
  return out;
}

/**
 * What came from the server, made safe to draw: unknown kinds dropped, sizes
 * put right, ids made unique. ``null`` (never customised) stays ``null``.
 */
export function tidy(raw: unknown): Widget[] | null {
  if (!Array.isArray(raw)) return null;
  const out: Widget[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const w = r as Record<string, unknown>;
    if (typeof w.id !== "string" || !TYPES.includes(w.type as WidgetType) || seen.has(w.id)) continue;
    const one: Widget = { id: w.id, type: w.type as WidgetType, size: "l" };
    if (typeof w.title === "string") one.title = w.title.slice(0, 60);
    if (typeof w.key === "string") one.key = w.key;
    if (typeof w.area === "string") one.area = w.area;
    if (Array.isArray(w.items)) one.items = w.items.filter((i): i is string => typeof i === "string").slice(0, MAX_ITEMS);
    const sizes = sizesOf(one);
    one.size = sizes.includes(w.size as WidgetSize) ? (w.size as WidgetSize) : sizes[0];
    seen.add(one.id);
    out.push(one);
    if (out.length >= MAX_WIDGETS) break;
  }
  return out;
}

/** ``id`` moved to where ``over`` is. */
export function move(widgets: Widget[], id: string, over: string): Widget[] {
  const from = widgets.findIndex((w) => w.id === id);
  const to = widgets.findIndex((w) => w.id === over);
  if (from < 0 || to < 0 || from === to) return widgets;
  const out = widgets.slice();
  const [w] = out.splice(from, 1);
  out.splice(to, 0, w);
  return out;
}

/** One place earlier (-1) or later (1). */
export function nudge(widgets: Widget[], id: string, dir: 1 | -1): Widget[] {
  const from = widgets.findIndex((w) => w.id === id);
  const to = from + dir;
  if (from < 0 || to < 0 || to >= widgets.length) return widgets;
  return move(widgets, id, widgets[to].id);
}

export const without = (widgets: Widget[], id: string) => widgets.filter((w) => w.id !== id);

/** One size up or down (or, from its corner, round and round). */
export function resized(home: Pick<Home, "entities">, widgets: Widget[], id: string, dir: 1 | -1 | "next" = "next"): Widget[] {
  return widgets.map((w) => {
    if (w.id !== id) return w;
    const all = sizesIn(home, w);
    const at = all.indexOf(sizeOf(home, w));
    return { ...w, size: dir === "next" ? all[(at + 1) % all.length] : all[Math.min(all.length - 1, Math.max(0, at + dir))] };
  });
}

/** A widget put last (before "everything else", so it isn't lost under every room). */
export function added(widgets: Widget[], w: Omit<Widget, "id">): Widget[] {
  if (widgets.length >= MAX_WIDGETS) return widgets;
  const one = { ...w, id: newId(widgets.map((x) => x.id)) };
  const rest = widgets.findIndex((x) => x.type === "rest");
  if (w.type === "rest" || rest < 0) return [...widgets, one];
  return [...widgets.slice(0, rest), one, ...widgets.slice(rest)];
}

export const changed = (widgets: Widget[], id: string, to: Partial<Widget>) =>
  widgets.map((w) => {
    if (w.id !== id) return w;
    const one = { ...w, ...to };
    const sizes = sizesOf(one);
    return sizes.includes(one.size) ? one : { ...one, size: sizes[0] };
  });

export const same = (a: Widget[], b: Widget[]) => JSON.stringify(a) === JSON.stringify(b);

// ---- what a widget points at

const idOf = (key: string) => key.slice(key.indexOf("/") + 1);
/** The same device: by its id, so a page made before Home Assistant was connected afresh finds what's called the same there. */
export const sameThing = (a: string | undefined, b: string | undefined) => a !== undefined && b !== undefined && idOf(a) === idOf(b);
export const find = (home: Pick<Home, "entities">, key: string | undefined) => (key ? home.entities.find((e) => sameThing(keyOf(e), key)) ?? null : null);

/** The widget's devices that are still in the home, in the order picked. */
export function itemsOf(home: Pick<Home, "entities">, w: Widget): HomeEntity[] {
  const by = new Map(home.entities.map((e) => [e.id, e]));
  return (w.items ?? []).map((k) => by.get(idOf(k))).filter((e): e is HomeEntity => !!e);
}

/**
 * Whether what a widget points at is gone from the home. Never while the
 * home has nothing to show at all (Home Assistant is still being read, or
 * was just connected): then nothing can be told apart from "not here yet".
 */
export function gone(home: Pick<Home, "areas" | "entities">, w: Widget): boolean {
  if (home.entities.length === 0) return false;
  if (w.type === "device" || (w.type === "music" && w.key)) return !find(home, w.key);
  if (w.type === "room") return (w.area ?? "") !== "" && !home.areas.some((a) => a.id === w.area);
  if (w.type === "scenes" || w.type === "group") return (w.items?.length ?? 0) > 0 && itemsOf(home, w).length === 0;
  return false;
}

/**
 * A saved page, unless nothing it points at is left: that's another Home
 * Assistant now, and a page of empty frames helps nobody. Then it's as it
 * comes, until they customise it again.
 */
export function stillTheirs(home: Pick<Home, "areas" | "boxes" | "entities">, saved: Widget[] | null): Widget[] | null {
  if (!saved || home.entities.length === 0) return saved;
  // Something from this one that has gone is only that: it says so in its place, and can be taken off.
  const here = saved.flatMap((w) => [w.key ?? "", ...(w.items ?? [])]).some((k) => home.boxes.some((b) => k.startsWith(`${b.id}/`)));
  if (here) return saved;
  const points = saved.filter((w) => w.key || (w.type === "room" && w.area) || (w.items?.length ?? 0) > 0);
  return points.length > 0 && points.every((w) => gone(home, w)) ? null : saved;
}

/** The speakers music can show: not TVs or receivers. */
export const speakersOf = (home: Pick<Home, "entities">) =>
  home.entities.filter((e) => e.domain === "media_player" && e.cls !== "tv" && e.cls !== "receiver").sort((a, b) => a.name.localeCompare(b.name));

/** The speaker a music widget shows: the one picked; else whatever is playing; else the only one there is. */
export function speakerFor(home: Pick<Home, "entities">, w: Pick<Widget, "key">): HomeEntity | null {
  if (w.key) return find(home, w.key);
  const all = speakersOf(home);
  return all.find((e) => e.state === "playing" && !e.grp && !follows(home, e)) ?? all.find((e) => e.state === "playing") ?? (all.length === 1 ? all[0] : null);
}

/** What "add a device" offers: tiles and readings, never a scene or a zone's vent. */
export const pickable = (home: Pick<Home, "entities">) => home.entities.filter((e) => isTile(e, home.entities) || isReading(e));
/** The home's scenes: the ones for the whole home first. */
export const scenesIn = (home: Pick<Home, "entities">) => home.entities.filter(isScene).sort((a, b) => Number(!!a.area) - Number(!!b.area) || a.name.localeCompare(b.name));

/** A widget's name, for its edit bar and for "no longer in this home". */
export function nameOf(home: Pick<Home, "areas" | "entities">, w: Widget): string {
  if (w.type === "device") return find(home, w.key)?.name ?? w.title ?? "A device";
  if (w.type === "room") return (w.area ?? "") === "" ? NO_ROOM : home.areas.find((a) => a.id === w.area)?.name ?? w.title ?? "A room";
  if (w.type === "scenes") return w.title || "Scenes";
  if (w.type === "group") return w.title || "Group";
  if (w.type === "music") return "Music";
  if (w.type === "lights") return "Lights on";
  if (w.type === "automations") return "Automations";
  return "Rooms";
}
