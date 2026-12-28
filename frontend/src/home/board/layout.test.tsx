import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Home, HomeEntity } from "@/api/home";

import { DoProvider } from "../act";
import { Board } from "./Board";
import {
  added,
  changed,
  gone,
  itemsOf,
  MAX_ITEMS,
  MAX_WIDGETS,
  move,
  nameOf,
  newId,
  isFull,
  nudge,
  pickable,
  resized,
  restRooms,
  roomsOf,
  sizeOf,
  sizesIn,
  sizesOf,
  speakerFor,
  spansOf,
  startingLayout,
  stillTheirs,
  tidy,
  without,
  type Widget,
} from "./layout";
import { groupSwitches } from "./widgets";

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
  it("is worked out from the home until someone customises it: scenes, the air, the doors, music, every room", () => {
    const start = startingLayout(HOME);
    expect(start.map((x) => [x.type, x.key ?? "", x.size])).toEqual([["scenes", "", "l"], ["device", k(AC), "m"], ["device", k(DOOR), "s"], ["device", k(GARAGE), "s"], ["music", "", "m"], ["rest", "", "l"], ["automations", "", "l"]]);
    expect(new Set(start.map((x) => x.id)).size).toBe(start.length);
    // The same ids every time: nothing is drawn anew when a device changes.
    expect(startingLayout(HOME)).toEqual(start);
    // With no doors, the lights take their place; with nothing at all, just the rooms.
    expect(startingLayout({ ...HOME, entities: [LAMP, STRIP] }).map((x) => x.type)).toEqual(["lights", "rest", "automations"]);
    expect(startingLayout({ ...HOME, entities: [] }).map((x) => x.type)).toEqual(["rest", "automations"]);
    // Every room in the Rooms order, no room last. A room made later shows up by itself.
    expect(restRooms(HOME, start).map((r) => r.name)).toEqual(["Kitchen", "Lounge", "Not in a room yet"]);
    // The doors have no room, and are on the page already: not a second time.
    expect(restRooms(HOME, start)[2].list.map((e) => e.name)).toEqual(["Study speaker"]);
    expect(roomsOf(HOME).find((r) => r.id === "")!.list.map((e) => e.name)).toEqual(["Study speaker", "Front door", "Garage"]);
    const later: Home = { ...HOME, areas: [...HOME.areas, { id: "shed", name: "Shed" }], entities: [...ALL, entity({ id: "light.shed", name: "Shed light", area: "shed" })] };
    expect(restRooms(later, start).map((r) => r.name)).toEqual(["Kitchen", "Lounge", "Shed", "Not in a room yet"]);
  });

  it("carries over a page saved by an older version as it was: same widgets, same order, each at a size it can be", () => {
    const old = tidy([
      { id: "a", type: "room", size: "m", area: "lounge", title: "Lounge" },
      { id: "b", type: "device", size: "l", key: k(KETTLE), title: "Kettle" },
      { id: "c", type: "device", size: "l", key: k(LAMP), title: "Lamp" },
      { id: "d", type: "scenes", size: "m", items: [k(COSY), k(MOVIE)] },
      { id: "e", type: "group", size: "m", title: "Favourites", items: [k(LAMP), k(KETTLE)] },
      { id: "f", type: "music", size: "l", key: k(STUDY) },
      { id: "g", type: "rest", size: "l" },
    ])!;
    expect(old.map((x) => x.id).join("")).toBe("abcdefg");
    // What was saved is kept as it was saved; only the drawing picks the nearest size.
    expect(old.map((x) => x.size).join("")).toBe("mllmmll");
    expect(old.map((x) => sizeOf(HOME, x)).join("")).toBe("msmllll");
    expect(old.filter((x) => isFull(HOME, x)).map((x) => x.id).join("")).toBe("deg");
  });

  it("moves, sizes, adds and removes without touching the layout it was given", () => {
    const a = w({ id: "a", type: "device", size: "s", key: k(LAMP) });
    const b = w({ id: "b", type: "room", size: "l", area: "lounge" });
    const c = w({ id: "c", type: "rest", size: "l" });
    const list = [a, b, c];
    expect(move(list, "c", "a").map((x) => x.id)).toEqual(["c", "a", "b"]);
    expect(move(list, "a", "c").map((x) => x.id)).toEqual(["b", "c", "a"]);
    expect(move(list, "a", "a")).toBe(list);
    expect(move(list, "nope", "a")).toBe(list);
    expect(nudge(list, "b", -1).map((x) => x.id)).toEqual(["b", "a", "c"]);
    expect(nudge(list, "a", -1)).toBe(list);
    expect(nudge(list, "c", 1)).toBe(list);
    expect(without(list, "b").map((x) => x.id)).toEqual(["a", "c"]);
    expect(resized(HOME, list, "a")[0].size).toBe("m");
    const wide = resized(HOME, list, "b", -1);
    expect(wide[1].size).toBe("m");
    expect(resized(HOME, wide, "b", -1)[1].size).toBe("s");
    expect(resized(HOME, resized(HOME, wide, "b", -1), "b", -1)[1].size).toBe("s"); // no smaller than small
    expect(resized(HOME, list, "b")[1].size).toBe("s"); // from its corner: round and round
    expect(list.map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(list[0].size).toBe("s");
    // A new widget goes before "everything else", so it isn't lost under every room.
    const more = added(list, { type: "music", size: "m" });
    expect(more.map((x) => x.type)).toEqual(["device", "room", "music", "rest"]);
    expect(new Set(more.map((x) => x.id)).size).toBe(4);
    expect(added([a], { type: "music", size: "m" }).map((x) => x.type)).toEqual(["device", "music"]);
    // ...and a full page takes no more.
    const full = Array.from({ length: MAX_WIDGETS }, (_, i) => w({ id: `w${i}`, type: "device" }));
    expect(added(full, { type: "music", size: "m" })).toBe(full);
  });

  it("gives each kind the sizes that make sense for it", () => {
    expect(sizesOf({ type: "device" })).toEqual(["s", "m", "l"]);
    expect(sizesOf({ type: "room" })).toEqual(["s", "m", "l"]);
    expect(sizesOf({ type: "rest" })).toEqual(["l"]);
    expect(sizesOf({ type: "scenes", items: ["x"] })).toEqual(["s", "m", "l"]);
    expect(sizesOf({ type: "scenes", items: ["x", "y"] })).toEqual(["m", "l"]);
    // What a device really has to show decides which of them it can be.
    expect(sizesIn(HOME, w({ type: "device", key: k(KETTLE) }))).toEqual(["s"]);
    expect(sizesIn(HOME, w({ type: "device", key: k(LAMP) }))).toEqual(["s", "m"]);
    expect(sizesIn(HOME, w({ type: "device", key: k(AC) }))).toEqual(["s", "m", "l"]);
    expect(sizesIn(HOME, w({ type: "device", key: k(SPEAKER) }))).toEqual(["s", "m", "l"]);
    // One scene as a small button, then a second is ticked: it can't stay small.
    const one = w({ id: "s", type: "scenes", size: "s", items: [k(COSY)] });
    expect(changed([one], "s", { items: [k(COSY), k(MOVIE)] })[0].size).toBe("m");
    expect(changed([one], "s", { title: "Evening" })[0]).toMatchObject({ size: "s", title: "Evening" });
  });

  it("lets a wide widget grow into a hole in its row, and nothing else", () => {
    // Four columns: air, two doors; then music alone gets the whole row.
    expect(spansOf(["full", "m", "s", "s", "m", "full"], 4)).toEqual([4, 2, 1, 1, 4, 4]);
    expect(spansOf(["full", "m", "s", "s", "m", "full"], 6)).toEqual([6, 2, 1, 1, 2, 6]);
    expect(spansOf(["m", "s"], 4)).toEqual([3, 1]);
    expect(spansOf(["m"], 6)).toEqual([2]); // six wide would be silly
    expect(spansOf(["s", "s"], 4)).toEqual([1, 1]);
    expect(spansOf(["l", "m"], 6)).toEqual([2, 2]);
    expect(spansOf(["m", "m", "s"], 2)).toEqual([2, 2, 1]);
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
      { id: "c", type: "rest", size: "s" }, // a size it can't be
      { id: "d", type: "room", size: "huge", area: "lounge" },
      { id: "e", type: "group", size: "m", items: ["x", 3, null, "y"], title: 7 },
      { type: "music", size: "m" },
      null,
      "x",
    ]);
    expect(got).toEqual([
      { id: "a", type: "device", size: "s", key: "b1/light.lamp", title: "Lamp" },
      { id: "c", type: "rest", size: "l" },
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

describe("the page", () => {
  const none = () => undefined;
  const draw = (widgets: Widget[] | null, home: Home = HOME) => {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    qc.setQueryData(["home", "layout", home.id], widgets);
    return renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <DoProvider home={home} open={none} room={none}>
          <Board home={home} head={<h2>All is well</h2>} customise={0} onSheet={none} onSettings={none} onEditing={none} />
        </DoProvider>
      </QueryClientProvider>,
    );
  };
  const order = (html: string, ...words: string[]) => words.map((x) => html.indexOf(x));
  const rising = (at: number[]) => at.every((n, i) => n >= 0 && (i === 0 || n > at[i - 1]));

  it("shows someone who never customised their home: scenes, air, doors, music, then every room", () => {
    const html = draw(null);
    expect(rising(order(html, "All is well", 'aria-label="Scenes"', ">Air con<", ">Front door<", ">Garage<", "A song", 'data-room="kitchen"', 'data-room="lounge"', 'aria-label="Not in a room yet"'))).toBe(true);
    expect(html).not.toContain("Make it yours"); // only once the header's button is pressed
    expect(html).not.toContain("no longer in this home");
    expect(html).not.toContain('aria-label="Automations"'); // none, and a member can't make one
  });

  it("draws their own order, and each room only once", () => {
    const html = draw([
      w({ id: "m", type: "music" }),
      w({ id: "l", type: "room", size: "l", area: "lounge" }),
      w({ id: "d", type: "device", size: "m", key: k(LAMP) }),
      w({ id: "r", type: "rest", size: "l" }),
    ]);
    expect(rising(order(html, "A song", '<section aria-label="Lounge"', 'data-widget="device"', 'data-room="kitchen"', 'aria-label="Not in a room yet"'))).toBe(true);
    expect(html).not.toContain('data-room="lounge"');
    expect(html).toContain("Lounge scenes");
    expect(html).toContain("Lounge readings");
    expect(html).toMatch(/aria-label="Pause[^"]*"/);
  });

  it("keeps a lock and a garage door as tiles that open their controls, whatever size they're given", () => {
    const html = draw([w({ id: "a", type: "device", size: "s", key: k(DOOR) }), w({ id: "b", type: "device", size: "l", key: k(GARAGE) })]);
    expect(html).toContain("Front door");
    expect(html).not.toContain('role="switch"');
    expect(html).not.toContain('role="slider"');
    // ...and a group's one switch isn't offered when only one thing in it can be switched.
    const group = draw([w({ id: "g", type: "group", title: "By the door", items: [k(DOOR), k(GARAGE), k(KETTLE)] })]);
    expect(group).toContain('aria-label="By the door"');
    expect(group).not.toContain("Everything in By the door");
  });

  it("says when a widget's device is no longer in this home, with a way to take it off", () => {
    const html = draw([w({ id: "x", type: "device", size: "s", key: "another-box/light.old", title: "Old lamp" }), w({ id: "y", type: "room", size: "l", area: "attic", title: "Attic" }), w({ id: "z", type: "device", size: "s", key: k(LAMP) })]);
    expect(html).toContain("Old lamp");
    expect(html).toContain("This device is no longer in this home");
    expect(html).toContain("This room is no longer in this home");
    expect(html.split(">Take off<").length - 1).toBe(2);
    // While it's being read there's nothing to say.
    expect(draw([w({ id: "x", type: "device", size: "s", key: k(LAMP) })], { ...HOME, areas: [], entities: [] })).not.toContain("no longer");
  });

  it("an air con widget reads out the room, and a reading its value", () => {
    const html = draw([w({ id: "a", type: "device", size: "m", key: k(AC) }), w({ id: "t", type: "device", size: "m", key: k(TEMP) })]);
    expect(html).toContain("26°");
    expect(html).toContain("21.5°");
  });

  it("a page with everything taken off says so instead of showing nothing", () => {
    expect(draw([])).toContain("Your page has nothing on it");
  });
});
