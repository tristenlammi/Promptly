import type { Home, HomeEntity, HomeWidget, WidgetSize, WidgetType } from "@/api/home";
import { inOrder, type Grid, type Saved, type Screen } from "@/components/board/grid";

import { byKind, isDead, isEntrance, isScene, isTile, isTv, isZone, keyOf } from "../kinds";
import { insideTemp } from "../shows";
import { countedLights, follows } from "../state";
import { isReading } from "../words";

/**
 * A person's own page of a home: a list of cards, each with where it was put
 * on each kind of screen (``at``). Plain functions, no drawing.
 *
 * - ``device``: one device (``key``): a lamp, a temperature with its graph.
 * - ``room``: a room (``area``), and what is in it.
 * - ``scenes``: scene buttons (``items``; none: the home's own).
 * - ``group``: devices picked by hand, with one switch for them all (``items``,
 *   ``title``). "Favourites" is a group.
 * - ``music``: what's playing, or one speaker (``key``) if it was picked.
 * - ``lights``: which are on, and all of them off.
 * - ``doors``: the locks and doors. ``batteries``: how full they are.
 * - ``automations``: the home's automations, a tap away.
 * - ``rest``: a card for every room that has none of its own, so a room made
 *   later still shows up. ``items`` are the ones that were taken off.
 *
 * Nobody has a saved page until they change it: until then it is
 * ``startingLayout``, worked out from what the home has. One saved before
 * there was a grid has no ``at``: its cards lie in the order they were in, at
 * about the size they had, until somebody moves one.
 */

export type { WidgetSize, WidgetType };
export type Widget = HomeWidget;

export const MAX_WIDGETS = 60;
export const MAX_ITEMS = 40;

const TYPES: WidgetType[] = ["device", "room", "scenes", "group", "music", "lights", "doors", "batteries", "automations", "rest"];
const SCREENS: Screen[] = ["wide", "narrow", "phone"];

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

/** What a room or a page has to show: devices and readings, not scenes or what is only for warnings. */
export const thingsIn = (home: Pick<Home, "entities">, list: HomeEntity[]) => list.filter((e) => !e.aux && !isScene(e) && (isReading(e) || isTile(e, home.entities)));
export const isTemperature = (e: HomeEntity) => e.domain === "sensor" && e.cls === "temperature";

/**
 * The page before anyone has changed it: the temperature with its graph, the
 * home's scenes, its air con if it has just one, its doors, how many lights
 * are on, what plays, every room and its automations. Only what there is
 * something to say about, and no lamp twice.
 */
export function startingLayout(home: Pick<Home, "areas" | "entities" | "shows">): Widget[] {
  const out: Widget[] = [];
  const put = (id: string, w: Omit<Widget, "id">) => out.push({ id, ...w });
  const all = (f: (e: HomeEntity) => boolean) => home.entities.filter(f).sort(byKind);
  // The one that stands for the home. With a few and none of them picked, each of them: nothing is guessed.
  const temps = all((e) => isTemperature(e) && !e.aux);
  const inside = insideTemp(home)?.e;
  const warm = inside ? (isTemperature(inside) ? [inside] : []) : temps.length <= 2 ? temps : [];
  warm.forEach((e, i) => put(`temp${i}`, { type: "device", size: "m", key: keyOf(e), title: e.name }));
  if (scenesIn(home).length > 0) put("scenes", { type: "scenes", size: "l" });
  // (With several, none stands for the home: each is in its room.)
  const airs = all((e) => e.domain === "climate" && !isZone(e));
  if (airs.length === 1) put("air", { type: "device", size: "s", key: keyOf(airs[0]), title: airs[0].name });
  const doors = all((e) => e.domain === "lock" || isEntrance(e));
  if (doors.length === 1) put("door0", { type: "device", size: "s", key: keyOf(doors[0]), title: doors[0].name });
  else if (doors.length > 1) put("doors", { type: "doors", size: "s" });
  if (countedLights(home).length > 3) put("lights", { type: "lights", size: "s" });
  if (speakersOf(home).some((e) => !e.asleep)) put("music", { type: "music", size: "s" });
  put("rest", { type: "rest", size: "l" });
  put("automations", { type: "automations", size: "s" });
  return out;
}

// ---- the page, card by card

export interface Card {
  w: Widget;
  /** It is here because of ``rest``: what it stands for, for when it is taken off. */
  ref?: string;
}

/** The same id every time for the same room or device, so nothing is drawn anew once it has a place. */
const idFor = (ref: string) => {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (let i = 0; i < ref.length; i++) {
    a = Math.imul(a ^ ref.charCodeAt(i), 2654435761);
    b = Math.imul(b ^ ref.charCodeAt(i), 1597334677);
  }
  return `r${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
};
const roomRef = (area: string) => `room:${area}`;
/** What isn't in a room gets a card each, as long as there are few. */
const LOOSE = 6;

/** What ``rest`` stands for: every room (or, with one thing in it, that thing) that isn't on the page yet. */
export function restOf(home: Pick<Home, "areas" | "entities">, widgets: Widget[]): Card[] {
  const rest = widgets.find((w) => w.type === "rest");
  if (!rest) return [];
  const off = new Set((rest.items ?? []).map((r) => (r.startsWith("room:") ? r : idOf(r))));
  const placed = new Set(widgets.filter((w) => w.type === "room").map((w) => w.area ?? ""));
  const own = new Set([...off, ...widgets.filter((w) => w.type === "device" && w.key).map((w) => idOf(w.key!))]);
  if (widgets.some((w) => w.type === "doors")) home.entities.forEach((e) => (e.domain === "lock" || isEntrance(e)) && own.add(e.id));
  const rooms = roomsOf(home).filter((r) => !placed.has(r.id) && !off.has(roomRef(r.id)));
  const many = rooms.length > 5;
  const device = (e: HomeEntity, ref: string): Card => ({ w: { id: idFor(ref), type: "device", size: isTemperature(e) && !many ? "m" : "s", key: keyOf(e), title: e.name }, ref });
  return rooms.flatMap((r): Card[] => {
    const things = thingsIn(home, r.list);
    const left = things.filter((e) => !own.has(e.id));
    if (left.length === 0) return [];
    if (!r.id) return left.length <= LOOSE ? left.sort(byKind).map((e) => device(e, keyOf(e))) : [{ w: { id: idFor(roomRef("")), type: "room", size: "l", area: "", title: NO_ROOM }, ref: roomRef("") }];
    if (things.length === 1) return [device(things[0], roomRef(r.id))];
    return [{ w: { id: idFor(roomRef(r.id)), type: "room", size: "s", area: r.id, title: r.name }, ref: roomRef(r.id) }];
  });
}

/** Every card on the page, in order. */
export function cardsOf(home: Pick<Home, "areas" | "entities">, widgets: Widget[]): Card[] {
  return widgets.flatMap((w) => (w.type === "rest" ? restOf(home, widgets) : [{ w }]));
}

/** Where the cards were put, as the board wants it; a screen nobody arranged isn't in it. */
export function savedOf(widgets: Widget[]): Saved | undefined {
  const out: Saved = {};
  for (const s of SCREENS) {
    const has = widgets.filter((w) => w.at?.[s]);
    if (has.length > 0) out[s] = Object.fromEntries(has.map((w) => [w.id, w.at![s]!]));
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The page once its cards lie like this on this kind of screen. What came with ``rest`` becomes a card of its own, so it stays where it was put. */
export function arranged(home: Pick<Home, "areas" | "entities">, widgets: Widget[], screen: Screen, grid: Grid): Widget[] {
  const cards = cardsOf(home, widgets);
  let room = MAX_WIDGETS - widgets.length;
  const kept = cards.filter((c) => !c.ref || (grid[c.w.id] && room-- > 0)).map(({ w }): Widget => {
    const c = grid[w.id];
    return c ? { ...w, at: { ...w.at, [screen]: [c.x, c.y, c.w, c.h] } } : w;
  });
  // In the order one reads them, which is the order for the screens nobody arranged.
  const order = inOrder(grid);
  const rank = (w: Widget) => (order.includes(w.id) ? order.indexOf(w.id) : order.length);
  return [...kept.sort((a, b) => rank(a) - rank(b)), ...widgets.filter((w) => w.type === "rest")];
}

/** Without this card; and it doesn't come back by way of ``rest``. */
export function takenOff(home: Pick<Home, "areas" | "entities">, widgets: Widget[], id: string): Widget[] {
  const card = cardsOf(home, widgets).find((c) => c.w.id === id);
  if (!card) return widgets;
  const { w } = card;
  const ref = card.ref ?? (w.type === "room" ? roomRef(w.area ?? "") : w.type === "device" ? w.key : undefined);
  return widgets
    .filter((x) => x.id !== id)
    .map((x) => (x.type === "rest" && ref && !(x.items ?? []).includes(ref) ? { ...x, items: [...(x.items ?? []), ref].slice(-MAX_ITEMS) } : x));
}

/**
 * What came from the server, made safe to draw: unknown kinds dropped, ids
 * made unique. ``null`` (never changed) stays ``null``.
 */
export function tidy(raw: unknown): Widget[] | null {
  if (!Array.isArray(raw)) return null;
  const out: Widget[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const w = r as Record<string, unknown>;
    if (typeof w.id !== "string" || !TYPES.includes(w.type as WidgetType) || seen.has(w.id)) continue;
    const one: Widget = { id: w.id, type: w.type as WidgetType, size: ["s", "m", "l"].includes(w.size as string) ? (w.size as WidgetSize) : "s" };
    if (typeof w.title === "string") one.title = w.title.slice(0, 60);
    if (typeof w.key === "string") one.key = w.key;
    if (typeof w.area === "string") one.area = w.area;
    if (Array.isArray(w.items)) one.items = w.items.filter((i): i is string => typeof i === "string").slice(0, MAX_ITEMS);
    const at = Object.entries((w.at ?? {}) as Record<string, unknown>).filter(([s, c]) => SCREENS.includes(s as Screen) && Array.isArray(c) && c.length === 4 && c.every((n) => Number.isInteger(n) && n >= 0));
    if (at.length > 0) one.at = Object.fromEntries(at) as Widget["at"];
    seen.add(one.id);
    out.push(one);
    if (out.length >= MAX_WIDGETS) break;
  }
  return out;
}

/** With one more: where there is room for it, or last (before "everything else", so it isn't lost under every room). */
export function added(widgets: Widget[], w: Omit<Widget, "id">): Widget[] {
  if (widgets.length >= MAX_WIDGETS) return widgets;
  const one = { ...w, id: newId(widgets.map((x) => x.id)) };
  const ref = w.type === "room" ? roomRef(w.area ?? "") : w.key;
  const now = widgets.map((x) => (x.type === "rest" && ref && x.items?.includes(ref) ? { ...x, items: x.items.filter((i) => i !== ref) } : x));
  const rest = now.findIndex((x) => x.type === "rest");
  if (w.type === "rest" || rest < 0) return [...now, one];
  return [...now.slice(0, rest), one, ...now.slice(rest)];
}

export const changed = (widgets: Widget[], id: string, to: Partial<Widget>) => widgets.map((w) => (w.id === id ? { ...w, ...to } : w));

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
  home.entities.filter((e) => e.domain === "media_player" && !isTv(e)).sort((a, b) => a.name.localeCompare(b.name));

/** The speaker a music widget shows: the one picked; else whatever is playing; else the only one there is. */
export function speakerFor(home: Pick<Home, "entities">, w: Pick<Widget, "key">): HomeEntity | null {
  if (w.key) return find(home, w.key);
  const all = speakersOf(home);
  return all.find((e) => e.state === "playing" && !e.grp && !follows(home, e)) ?? all.find((e) => e.state === "playing") ?? (all.length === 1 ? all[0] : null);
}

/** What says how full its battery is, emptiest first; one that only says "low" counts as empty. */
export const batteriesIn = (home: Pick<Home, "entities">): { e: HomeEntity; left: number | null }[] =>
  home.entities
    .filter((e) => e.cls === "battery" && (e.domain === "sensor" || e.domain === "binary_sensor") && !isDead(e))
    .map((e) => ({ e, left: e.domain === "sensor" ? (e.state !== "" && Number.isFinite(Number(e.state)) ? Math.round(Number(e.state)) : null) : e.state === "on" ? 5 : null }))
    .filter((b) => b.left !== null || b.e.domain === "binary_sensor")
    .sort((a, b) => (a.left ?? 101) - (b.left ?? 101) || a.e.name.localeCompare(b.e.name));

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
  if (w.type === "lights") return "Lights";
  if (w.type === "doors") return "Doors and locks";
  if (w.type === "batteries") return "Batteries";
  if (w.type === "automations") return "Automations";
  return "Rooms";
}

// ---- what was taken off

/** The rooms and devices that were taken off and don't come back by themselves, by name. */
export function takenOut(home: Pick<Home, "areas" | "entities">, widgets: Widget[]): { ref: string; name: string }[] {
  const rest = widgets.find((w) => w.type === "rest");
  const rooms = new Map(roomsOf(home).map((r) => [roomRef(r.id), r.name]));
  return (rest?.items ?? []).flatMap((ref) => {
    const name = ref.startsWith("room:") ? rooms.get(ref) : find(home, ref)?.name;
    return name ? [{ ref, name }] : [];
  });
}
export const putBack = (widgets: Widget[], ref: string): Widget[] => widgets.map((w) => (w.type === "rest" ? { ...w, items: (w.items ?? []).filter((r) => r !== ref) } : w));
