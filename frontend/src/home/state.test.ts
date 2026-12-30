import { describe, expect, it } from "vitest";

import type { Home, HomeBox, HomeEntity, RoomShows } from "@/api/home";

import { doorsOf, headline, issuesOf, levelOf, lightsOn, lockedUp, reachOf, roomSays, quietOnes } from "./state";

const NOW = 1_800_000_000;
const e = (over: Partial<HomeEntity>): HomeEntity => ({ id: "light.a", box_id: "b1", domain: "light", name: "Lamp", state: "off", online: true, can_switch: true, careful: false, ...over });
const box = (over: Partial<HomeBox>): HomeBox => ({ id: "b1", name: "Home Assistant", online: true, last_seen_at: null, added_at: null, trouble: null, ...over });
const NONE: Home["shows"]["home"] = { temp: null, lights_out: [], doors_out: [], quiet: [], chosen: [], several: [] };
/** What the room "k" shows. */
const shows = (over: Partial<RoomShows>): Home["shows"] => ({ home: NONE, rooms: { k: { temp: null, hum: null, speaker: null, air: null, lights_out: [], chosen: [], several: [], ...over } } });
const home = (entities: HomeEntity[], over: Partial<Home> = {}): Home => ({ id: "h", name: "Home", role: "owner", can_manage: true, members: [], rev: 1, boxes: [box({})], areas: [], now: NOW, entities, shows: { rooms: {}, home: NONE }, ...over });
const LOCK = e({ id: "lock.front", domain: "lock", name: "Front door", state: "locked", careful: true });

describe("the headline", () => {
  it("says all is well only when nothing needs a look", () => {
    expect(headline(issuesOf(home([e({}), LOCK])))).toBe("All is well");
  });

  it("puts a door someone could walk through first, with what puts it right", () => {
    const list = issuesOf(home([e({ id: "sensor.b", domain: "sensor", cls: "battery", name: "Remote battery", state: "8", unit: "%" }), { ...LOCK, state: "unlocked", at: NOW - 40 * 60 }]));
    expect(headline(list)).toBe("Front door is unlocked");
    expect(list[0]).toMatchObject({ say: "Unlocked for 40 minutes", fix: { action: "lock" } });
    expect(list[1].title).toBe("Remote: battery is low");
  });

  it("puts water or smoke ahead of any door", () => {
    const wet = e({ id: "binary_sensor.w", domain: "binary_sensor", cls: "moisture", name: "Sink sensor", state: "on" });
    expect(headline(issuesOf(home([{ ...LOCK, state: "unlocked" }, wet])))).toBe("Sink sensor noticed water");
  });

  it("counts quiet things instead of shouting one of them", () => {
    const low = (n: number) => e({ id: `sensor.${n}`, domain: "sensor", cls: "battery", name: `Remote ${n}`, state: "5" });
    expect(headline(issuesOf(home([low(1), low(2)])))).toBe("2 things to look at");
  });

  it("only mentions a silent device when it went quiet lately, and never invents since when", () => {
    const quiet = { ...LOCK, state: "unavailable", at: NOW - 3 * 3600 };
    expect(issuesOf(home([quiet]))[0].title).toBe(`${LOCK.name} isn't answering`);
    expect(issuesOf(home([{ ...quiet, at: NOW - 3 * 86400 }]))).toEqual([]);
    expect(issuesOf(home([{ ...quiet, at: undefined }]))).toEqual([]);
    expect(issuesOf(home([{ ...LOCK, state: "unlocked" }]))[0].say).toBe("Unlocked right now");
  });

  it("never makes a headline of a TV that is off or a lamp switched off at the wall", () => {
    const tv = e({ id: "media_player.tv", domain: "media_player", cls: "tv", name: "TV", state: "off", asleep: true, at: NOW - 3600 });
    const lamp = e({ state: "unavailable", at: NOW - 3600 });
    expect(issuesOf(home([tv, lamp]))).toEqual([]);
    expect(headline(issuesOf(home([tv, lamp])))).toBe("All is well");
    expect(quietOnes(home([tv, lamp])).map((x) => x.name)).toEqual([lamp.name]); // said small
  });

  it("says nothing about a blind that is up", () => {
    expect(issuesOf(home([e({ id: "cover.b", domain: "cover", cls: "blind", state: "open" })]))).toEqual([]);
    expect(issuesOf(home([e({ id: "cover.g", domain: "cover", cls: "garage", name: "Garage", state: "open", careful: true })]))[0].title).toBe("Garage is open");
  });
});

describe("whether it can be reached", () => {
  it("tells on its way from not getting there", () => {
    expect(reachOf(home([]))).toBe("well");
    expect(reachOf(home([], { boxes: [] }))).toBe("well");
    expect(reachOf(home([], { boxes: [box({ online: false })] }))).toBe("starting");
    expect(reachOf(home([], { boxes: [box({ online: false, trouble: "It doesn't accept the token any more." })] }))).toBe("away");
  });
});

const FRIDGE = e({ id: "sensor.fridge", domain: "sensor", cls: "temperature", name: "Fridge", state: "4", area: "k" });
const ROOM = e({ id: "sensor.room", domain: "sensor", cls: "temperature", name: "Room sensor", state: "21.46", area: "k" });

describe("a room", () => {
  it("is said in a line from what is really there", () => {
    const h = home([e({ state: "on", bri: 50, area: "k" }), ROOM], { shows: shows({ temp: ROOM.id }) });
    expect(roomSays(h, "k", h.entities).words).toBe("1 light, 21.5°");
    expect(roomSays(home([]), "k", [e({})]).words).toBe("Lights off");
    expect(roomSays(home([]), "k", [e({ id: "switch.k", domain: "switch" })]).words).toBe("1 thing");
  });
  it("never picks a number itself, and never puts another in the place of the one chosen", () => {
    const list = [FRIDGE, ROOM];
    expect(roomSays(home(list, { shows: shows({ several: ["temp"] }) }), "k", list).words).toBe("2 things");
    // The chosen one is gone, says nothing, or says nonsense: that's said, and the other isn't used.
    for (const now of [[FRIDGE], [FRIDGE, { ...ROOM, state: "unavailable" }], [FRIDGE, { ...ROOM, state: "unknown" }], [FRIDGE, { ...ROOM, state: "" }]]) {
      const says = roomSays(home(now, { shows: shows({ temp: ROOM.id, chosen: ["temp"] }) }), "k", now);
      expect(says).toMatchObject({ words: "", missing: "Sensor isn't answering" });
    }
  });
  it("counts and lights what its lamp switches, and not what was left out", () => {
    const list = [e({ state: "on" }), e({ id: "light.fish", name: "Aquarium", state: "on", apart: true })];
    expect(roomSays(home(list), "k", list).words).toBe("1 light");
    expect(lightsOn(home(list)).map((x) => x.id)).toEqual(["light.a"]);
    expect(lightsOn(home(list, { shows: { rooms: {}, home: { ...NONE, lights_out: ["light.a"] } } }))).toEqual([]);
  });
  it("shows music and air for the ones it stands for only", () => {
    const on = e({ id: "media_player.a", domain: "media_player", state: "playing" });
    const air = e({ id: "climate.a", domain: "climate", state: "cool" });
    expect(roomSays(home([on, air]), "k", [on, air])).toMatchObject({ music: false, air: null });
    expect(roomSays(home([on, air], { shows: shows({ speaker: on.id, air: air.id }) }), "k", [on, air])).toMatchObject({ music: true, air: "cool" });
  });
  it("doesn't count batteries as things", () => {
    const battery = e({ id: "sensor.b", domain: "sensor", cls: "battery", state: "80", aux: true });
    expect(roomSays(home([]), "k", [e({ id: "switch.k", domain: "switch" }), battery]).words).toBe("1 thing");
  });
  it("is as bright as the lights that are on", () => {
    expect(levelOf([e({ state: "on", bri: 40 }), e({ state: "on", bri: 60 }), e({ bri: 0 })])).toBe(50);
    expect(levelOf([e({})])).toBe(0);
  });
});

describe("what somebody took out", () => {
  const battery = e({ id: "sensor.b", domain: "sensor", cls: "battery", name: "Remote battery", state: "5", aux: true });
  it("isn't warned about, and everything else still is", () => {
    const list = [{ ...LOCK, state: "unlocked" }, battery];
    const quiet = (ids: string[]) => home(list, { shows: { rooms: {}, home: { ...NONE, quiet: ids } } });
    expect(issuesOf(quiet([])).length).toBe(2);
    expect(issuesOf(quiet([LOCK.id])).map((i) => i.title)).toEqual(["Remote: battery is low"]);
    expect(issuesOf(quiet([battery.id])).map((i) => i.title)).toEqual(["Front door is unlocked"]);
  });
  it("says “Locked” about the doors that count, and nothing about one that can't say", () => {
    const relay = e({ id: "switch.g", domain: "switch", name: "Garage", door: true, careful: true });
    expect(lockedUp(doorsOf(home([LOCK, relay])))).toEqual({ words: "Locked", open: false });
    expect(lockedUp(doorsOf(home([relay])))).toBeNull();
    expect(lockedUp(doorsOf(home([{ ...LOCK, state: "unlocked" }], { shows: { rooms: {}, home: { ...NONE, doors_out: [LOCK.id] } } })))).toBeNull();
    expect(lockedUp(doorsOf(home([{ ...LOCK, state: "unlocked" }])))).toEqual({ words: "Not locked", open: true });
  });
});
