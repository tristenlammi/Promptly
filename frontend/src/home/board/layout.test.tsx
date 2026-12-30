import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Home, HomeEntity } from "@/api/home";

import { DoProvider } from "../act";
import { HomeCard, groupSwitches, sizeFor } from "./cards";
import {
  added,
  arranged,
  cardsOf,
  gone,
  itemsOf,
  MAX_ITEMS,
  MAX_WIDGETS,
  nameOf,
  newId,
  pickable,
  putBack,
  restOf,
  savedOf,
  speakerFor,
  startingLayout,
  stillTheirs,
  tidy,
  takenOff,
  takenOut,
  type Widget,
} from "./layout";
import { limitsOf, startOf } from "./sizes";

const entity = (over: Partial<HomeEntity>): HomeEntity => ({ id: "light.a", box_id: "b1", domain: "light", name: "A", state: "on", online: true, can_switch: true, careful: false, ...over });

const LAMP = entity({ id: "light.lamp", name: "Lamp", state: "on", bri: 40, area: "lounge", x: { modes: ["brightness"] } });
const STRIP = entity({ id: "light.strip", name: "Strip", state: "off", area: "lounge", x: { modes: ["onoff"] } });
const KETTLE = entity({ id: "switch.kettle", domain: "switch", name: "Kettle", state: "off", area: "kitchen" });
const TEMP = entity({ id: "sensor.temp", domain: "sensor", name: "Temperature", state: "21.5", unit: "°C", cls: "temperature", area: "lounge", can_switch: false });
const COSY = entity({ id: "scene.cosy", domain: "scene", name: "Cosy", state: "", area: "lounge", can_switch: false });
const MOVIE = entity({ id: "scene.movie", domain: "scene", name: "Movie night", state: "", area: "lounge", can_switch: false });
const SPEAKER = entity({ id: "media_player.kitchen", domain: "media_player", cls: "speaker", name: "Kitchen speaker", state: "playing", area: "kitchen", can_switch: false, x: { vol: 30, title: "A song", artist: "A band", can: ["pause", "play", "next", "prev", "vol"] } });
const STUDY = entity({ id: "media_player.study", domain: "media_player", cls: "speaker", name: "Study speaker", state: "idle", can_switch: false, x: { vol: 10, can: ["play", "vol"] } });
const TV = entity({ id: "media_player.tv", domain: "media_player", cls: "tv", name: "TV", state: "off", area: "lounge", can_switch: false });
const DOOR = entity({ id: "lock.front", domain: "lock", name: "Front door", state: "locked", can_switch: false, careful: true });
const GARAGE = entity({ id: "cover.garage", domain: "cover", cls: "garage", name: "Garage", state: "closed", can_switch: false, careful: true, x: { pos: 0, can: ["open", "close", "pos"] } });
const AC = entity({ id: "climate.ac", domain: "climate", name: "Air con", state: "cool", area: "lounge", can_switch: false, x: { target: 23, cur: 26 } });
const ALL = [LAMP, STRIP, KETTLE, TEMP, COSY, MOVIE, SPEAKER, STUDY, TV, DOOR, GARAGE, AC];
const HOME: Home = {
  id: "h1", name: "Home", role: "member", can_manage: false, members: [], rev: 1, boxes: [],
  // The order set under Rooms: kitchen first. "Hall" has nothing in it.
  areas: [{ id: "kitchen", name: "Kitchen" }, { id: "lounge", name: "Lounge" }, { id: "hall", name: "Hall" }],
  entities: ALL,
  shows: { rooms: {}, home: { temp: null, lights_out: [], doors_out: [], quiet: [], chosen: [], several: [] } },
};
const k = (e: HomeEntity) => `${e.box_id}/${e.id}`;
const w = (over: Partial<Widget> & Pick<Widget, "type">): Widget => ({ id: over.id ?? newId(), size: "m", ...over });

describe("a layout", () => {
  const names = (cards: { w: Widget }[]) => cards.map((c) => nameOf(HOME, c.w));

  it("is worked out from the home until someone changes it: the temperature, scenes, the air, doors, music, every room", () => {
    const start = startingLayout(HOME);
    expect(start.map((x) => [x.type, x.key ?? ""])).toEqual([["device", k(TEMP)], ["scenes", ""], ["device", k(AC)], ["doors", ""], ["music", ""], ["rest", ""], ["automations", ""]]);
    expect(new Set(start.map((x) => x.id)).size).toBe(start.length);
    // The same ids every time: nothing is drawn anew when a device changes.
    expect(startingLayout(HOME)).toEqual(start);
    expect(cardsOf(HOME, start)).toEqual(cardsOf(HOME, start));
    expect(startingLayout({ ...HOME, entities: [] }).map((x) => x.type)).toEqual(["rest", "automations"]);
    // Every room in the Rooms order, and what has no room last. The doors are on the page already: not a second time.
    expect(names(restOf(HOME, start))).toEqual(["Kitchen", "Lounge", "Study speaker"]);
    const later: Home = { ...HOME, areas: [...HOME.areas, { id: "shed", name: "Shed" }], entities: [...ALL, entity({ id: "light.shed", name: "Shed light", area: "shed" })] };
    // A room made later shows up by itself; with one thing in it, that thing is its card.
    expect(restOf(later, start).map((c) => nameOf(later, c.w))).toEqual(["Kitchen", "Lounge", "Shed light", "Study speaker"]);
  });

  it("a tiny home has each thing once: its lamp, its thermometer, its living room", () => {
    const lamp = entity({ id: "light.one", name: "Lamp 1", area: "bed", bri: 50 });
    const garage = entity({ ...TEMP, id: "sensor.garage", name: "Garage", state: "27.3", area: "garage" });
    const tvs = [1, 2].map((n) => entity({ ...TV, id: `media_player.tv${n}`, name: `TV ${n}`, asleep: true, area: "living" }));
    const tiny: Home = { ...HOME, areas: [{ id: "bed", name: "Bedroom" }, { id: "garage", name: "Garage" }, { id: "living", name: "Living Room" }], entities: [lamp, garage, ...tvs] };
    const cards = cardsOf(tiny, startingLayout(tiny));
    expect(cards.map((c) => nameOf(tiny, c.w))).toEqual(["Garage", "Lamp 1", "Living Room", "Automations"]);
    expect(cards.filter((c) => c.w.key === k(lamp))).toHaveLength(1);
  });

  it("carries over a page saved before there was a grid: every card, in its order, at about its size", () => {
    const old = tidy([
      { id: "a", type: "room", size: "m", area: "lounge", title: "Lounge" },
      { id: "b", type: "device", size: "l", key: k(KETTLE), title: "Kettle" },
      { id: "c", type: "device", size: "s", key: k(LAMP), title: "Lamp" },
      { id: "d", type: "scenes", size: "m", items: [k(COSY), k(MOVIE)] },
      { id: "e", type: "group", size: "m", title: "Favourites", items: [k(LAMP), k(KETTLE)] },
      { id: "f", type: "music", size: "l", key: k(STUDY) },
      { id: "g", type: "rest", size: "l" },
    ])!;
    expect(old.map((x) => x.id).join("")).toBe("abcdefg");
    expect(old.map((x) => x.size).join("")).toBe("mlsmmll");
    expect(savedOf(old)).toBeUndefined(); // nobody placed anything: the board flows them
    expect(cardsOf(HOME, old).slice(0, 6).map((c) => c.w.id).join("")).toBe("abcdef");
    const by = Object.fromEntries(old.map((x) => [x.id, startOf(x, 2)]));
    expect([by.a.w, by.b.w, by.c.w, by.f.w]).toEqual([2, 2, 1, 2]);
  });

  it("keeps where each card was put, for this kind of screen alone, and what came with the rooms becomes its own", () => {
    const start = startingLayout(HOME);
    const cards = cardsOf(HOME, start);
    const grid = Object.fromEntries(cards.map((c, i) => [c.w.id, { x: 0, y: (cards.length - i) * 2, w: 6, h: 2 }]));
    const now = arranged(HOME, start, "wide", grid);
    expect(now[now.length - 1].type).toBe("rest"); // a room made later still shows up
    expect(restOf(HOME, now)).toEqual([]);
    expect(savedOf(now)).toEqual({ wide: Object.fromEntries(Object.entries(grid).map(([id, c]) => [id, [c.x, c.y, c.w, c.h]])) });
    expect(cardsOf(HOME, now).map((c) => c.w.id)).toEqual(cards.map((c) => c.w.id).reverse());
    // The phone's own place doesn't touch the computer's.
    const both = arranged(HOME, now, "phone", { [now[0].id]: { x: 0, y: 0, w: 4, h: 2 } });
    expect(both[0].at).toEqual({ wide: savedOf(now)!.wide![now[0].id], phone: [0, 0, 4, 2] });
    expect(tidy(JSON.parse(JSON.stringify(both)))).toEqual(both);
    expect(start.every((x) => !x.at)).toBe(true);
  });

  it("takes a card off so that it stays off, and can be put back", () => {
    const start = startingLayout(HOME);
    const lounge = cardsOf(HOME, start).find((c) => c.w.area === "lounge")!;
    const off = takenOff(HOME, start, lounge.w.id);
    expect(names(restOf(HOME, off))).toEqual(["Kitchen", "Study speaker"]);
    expect(takenOut(HOME, off)).toEqual([{ ref: "room:lounge", name: "Lounge" }]);
    expect(names(restOf(HOME, putBack(off, "room:lounge")))).toContain("Lounge");
    // One of its own too: it doesn't come back by way of the rooms.
    const own = [w({ id: "r", type: "room", area: "lounge" }), w({ id: "z", type: "rest" })];
    expect(names(cardsOf(HOME, takenOff(HOME, own, "r")))).not.toContain("Lounge");
    // Added again, it is only there once.
    expect(names(cardsOf(HOME, added(off, { type: "room", size: "s", area: "lounge" }))).filter((n) => n === "Lounge")).toHaveLength(1);
    expect(takenOff(HOME, start, "nope")).toBe(start);
  });

  it("adds before the rooms, and a full page takes no more", () => {
    const a = w({ id: "a", type: "device", size: "s", key: k(LAMP) });
    const more = added([a, w({ id: "c", type: "rest" })], { type: "music", size: "m" });
    expect(more.map((x) => x.type)).toEqual(["device", "music", "rest"]);
    expect(new Set(more.map((x) => x.id)).size).toBe(3);
    const full = Array.from({ length: MAX_WIDGETS }, (_, i) => w({ id: `w${i}`, type: "device" }));
    expect(added(full, { type: "music", size: "m" })).toBe(full);
  });

  it("starts every card inside its own limits", () => {
    const kinds: Widget[] = [...ALL.filter((e) => e.domain !== "scene").map((e) => w({ type: "device", key: k(e) })), ...(["room", "scenes", "group", "music", "lights", "doors", "batteries", "automations"] as const).map((type) => w({ type, ...(type === "room" ? { area: "lounge" } : type === "group" ? { items: [k(LAMP), k(KETTLE)] } : {}) }))];
    for (const one of kinds)
      for (const size of ["s", "m", "l"] as const) {
        const at = sizeFor(HOME, { ...one, size });
        const least = at.limits.h ?? 2;
        const wide = at.w * 3;
        const high = typeof at.h === "number" ? at.h : 0;
        expect(high, `${one.type} ${one.key} ${size}`).toBeGreaterThanOrEqual(typeof least === "function" ? least(wide) : least);
        expect(high, `${one.type} ${one.key} ${size}`).toBeLessThanOrEqual(at.limits.mostH ?? 10);
        expect(wide).toBeLessThanOrEqual(limitsOf(one).mostW ?? 12);
      }
  });

  it("draws nothing it doesn't know from what the server kept", () => {
    expect(tidy(null)).toBeNull();
    expect(tidy(undefined)).toBeNull();
    expect(tidy("nope")).toBeNull();
    expect(tidy([])).toEqual([]);
    const got = tidy([
      { id: "a", type: "device", size: "s", key: "b1/light.lamp", title: "Lamp", html: "<b>" },
      { id: "a", type: "music", size: "m" }, // the same id again
      { id: "b", type: "clock", size: "s" }, // a kind there isn't (a newer or older app)
      { id: "c", type: "rest", size: "l", at: { wide: [0, 1, 6, 2], tv: [0, 0, 1, 1], phone: [0, "1", 2, 2] } },
      { id: "d", type: "room", size: "huge", area: "lounge" },
      { id: "e", type: "group", size: "m", items: ["x", 3, null, "y"], title: 7 },
      { type: "music", size: "m" },
      null,
      "x",
    ]);
    expect(got).toEqual([
      { id: "a", type: "device", size: "s", key: "b1/light.lamp", title: "Lamp" },
      { id: "c", type: "rest", size: "l", at: { wide: [0, 1, 6, 2] } },
      { id: "d", type: "room", size: "s", area: "lounge" },
      { id: "e", type: "group", size: "m", items: ["x", "y"] },
    ]);
    expect(tidy(Array.from({ length: 80 }, (_, i) => ({ id: `w${i}`, type: "music", size: "m" })))!.length).toBe(MAX_WIDGETS);
    expect(tidy([{ id: "g", type: "group", size: "m", items: Array.from({ length: 90 }, (_, i) => `k${i}`) }])![0].items!.length).toBe(MAX_ITEMS);
  });

  it("knows when what a widget shows has left the home, and never says so while the home has nothing to show yet", () => {
    const lamp = w({ type: "device", key: k(LAMP), title: "Lamp" });
    const old = w({ type: "device", key: "b1/light.sold", title: "Old lamp" });
    const elsewhere = w({ type: "device", key: "another-box/light.theirs", title: "Theirs" });
    expect(gone(HOME, lamp)).toBe(false);
    expect(gone(HOME, old)).toBe(true);
    expect(gone(HOME, elsewhere)).toBe(true);
    // Home Assistant connected afresh is a new connection: what's called the same there is the same thing.
    expect(gone(HOME, w({ type: "device", key: "another-box/light.lamp" }))).toBe(false);
    expect(nameOf(HOME, old)).toBe("Old lamp");
    expect(nameOf(HOME, lamp)).toBe("Lamp");
    expect(gone(HOME, w({ type: "room", area: "lounge" }))).toBe(false);
    expect(gone(HOME, w({ type: "room", area: "" }))).toBe(false);
    expect(gone(HOME, w({ type: "room", area: "hall" }))).toBe(false); // empty, not gone
    expect(gone(HOME, w({ type: "room", area: "attic", title: "Attic" }))).toBe(true);
    expect(nameOf(HOME, w({ type: "room", area: "attic", title: "Attic" }))).toBe("Attic");
    expect(gone(HOME, w({ type: "group", items: ["b1/light.sold"] }))).toBe(true);
    expect(gone(HOME, w({ type: "group", items: ["b1/light.sold", k(LAMP)] }))).toBe(false);
    expect(gone(HOME, w({ type: "group", items: [] }))).toBe(false);
    expect(gone(HOME, w({ type: "music" }))).toBe(false);
    expect(gone(HOME, w({ type: "rest" }))).toBe(false);
    // It's still being read: nothing is "gone".
    const starting: Home = { ...HOME, areas: [], entities: [] };
    for (const one of [lamp, old, w({ type: "room", area: "attic" }), w({ type: "group", items: ["b1/light.sold"] })]) expect(gone(starting, one)).toBe(false);
  });

  it("keeps a group's devices in the order picked, and its one switch away from anything that asks first", () => {
    const g = w({ type: "group", items: [k(KETTLE), "b1/light.sold", k(LAMP), k(DOOR), k(GARAGE), k(TEMP)] });
    const list = itemsOf(HOME, g);
    expect(list.map((e) => e.name)).toEqual(["Kettle", "Lamp", "Front door", "Garage", "Temperature"]);
    expect(groupSwitches(list).map((e) => e.name)).toEqual(["Kettle", "Lamp"]);
    expect(groupSwitches([entity({ careful: true }), entity({ online: false }), entity({ state: "unavailable" })])).toEqual([]);
  });

  it("offers devices and readings to pick, never scenes; and music the speakers, never the TV", () => {
    const names = pickable(HOME).map((e) => e.name);
    expect(names).toContain("Temperature");
    expect(names).toContain("Front door");
    expect(names).not.toContain("Cosy");
    expect(speakerFor(HOME, {})?.name).toBe("Kitchen speaker"); // the one that's playing
    expect(speakerFor(HOME, { key: k(STUDY) })?.name).toBe("Study speaker"); // the one picked
    expect(speakerFor(HOME, { key: "b1/media_player.sold" })).toBeNull(); // never another in its place
    const quiet = { ...SPEAKER, state: "idle" };
    expect(speakerFor({ entities: [quiet, STUDY] }, {})).toBeNull(); // several, all quiet: nobody picks one for you
    expect(speakerFor({ entities: [quiet, TV] }, {})?.name).toBe("Kitchen speaker"); // the only one there is
    expect(speakerFor({ entities: [TV] }, {})).toBeNull();
  });
});

describe("another Home Assistant", () => {
  it("starts the page again only when nothing on it is left", () => {
    const old = w({ type: "device", key: "b0/light.old" });
    const room = w({ type: "room", area: "attic" });
    expect(stillTheirs(HOME, [old, room, w({ type: "rest", size: "l" })])).toBeNull();
    const mixed = [old, w({ type: "device", key: k(LAMP) })];
    expect(stillTheirs(HOME, mixed)).toBe(mixed);
    const sold = [w({ type: "device", key: "b1/light.sold" })];
    const box = { id: "b1", name: "Home Assistant", online: true, last_seen_at: null, added_at: null, trouble: null };
    expect(stillTheirs({ ...HOME, boxes: [box] }, sold)).toBe(sold); // from this one: said in its place instead
    expect(stillTheirs({ ...HOME, areas: [], entities: [] }, [old])).toEqual([old]); // not read yet: nobody knows
    const plain = [w({ type: "rest", size: "l" })];
    expect(stillTheirs(HOME, plain)).toBe(plain);
    expect(stillTheirs(HOME, [])).toEqual([]);
  });

  it("puts an air con on the page by itself only when there's just one", () => {
    expect(startingLayout(HOME).some((x) => x.key === k(AC))).toBe(true);
    const two = { ...HOME, entities: [...ALL, entity({ ...AC, id: "climate.two", name: "Study air con" })] };
    expect(startingLayout(two).some((x) => x.key?.includes("climate."))).toBe(false);
  });
});

describe("a card", () => {
  const none = () => undefined;
  const draw = (one: Widget, home: Home = HOME, size = { px: 262, h: 2 }) =>
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <DoProvider home={home} open={none} room={none}>
          <HomeCard home={home} w={one} size={size} onRemove={none} />
        </DoProvider>
      </QueryClientProvider>,
    );

  it("never opens a door from the page: a lock and a garage door have no switch at any size", () => {
    for (const e of [DOOR, GARAGE])
      for (const h of [1, 2, 3, 4]) {
        const html = draw(w({ type: "device", key: k(e) }), HOME, { px: 400, h });
        expect(html).toContain(e.name);
        expect(html).not.toContain('role="switch"');
      }
    // ...and a group's one switch isn't offered when only one thing in it can be switched.
    expect(draw(w({ type: "group", title: "By the door", items: [k(DOOR), k(GARAGE), k(KETTLE)] }))).not.toContain("Everything in By the door");
  });

  it("says when what it shows is no longer in this home, with a way to take it off", () => {
    const gone = draw(w({ type: "device", key: "another-box/light.old", title: "Old lamp" }));
    expect(gone).toContain("Old lamp");
    expect(gone).toContain("no longer in this home");
    expect(gone).toContain("Take off");
    expect(draw(w({ type: "room", area: "attic", title: "Attic" }))).toContain("no longer in this home");
    expect(draw(w({ type: "device", key: k(LAMP) }), { ...HOME, areas: [], entities: [] })).not.toContain("no longer");
  });

  it("reads out the air and a reading, and says a TV that can't be reached is off", () => {
    expect(draw(w({ type: "device", key: k(AC) }))).toContain("26°");
    expect(draw(w({ type: "device", key: k(TEMP) }))).toContain("21.5°");
    const tv = { ...TV, asleep: true }; // what the server makes of one that is unavailable
    const html = draw(w({ type: "device", key: k(tv) }), { ...HOME, entities: [tv] });
    expect(html).toContain("Off");
    expect(html).not.toMatch(/answering|reach/i);
  });
});
