import { describe, expect, it } from "vitest";

import type { Home, HomeBox, HomeEntity } from "@/api/home";

import { headline, issuesOf, levelOf, reachOf, roomSays } from "./state";

const NOW = 1_800_000_000;
const e = (over: Partial<HomeEntity>): HomeEntity => ({ id: "light.a", box_id: "b1", domain: "light", name: "Lamp", state: "off", online: true, can_switch: true, careful: false, ...over });
const box = (over: Partial<HomeBox>): HomeBox => ({ id: "b1", name: "Box", builtin: false, online: true, ready: true, last_seen_at: null, version: "", note: null, ...over }) as HomeBox;
const home = (entities: HomeEntity[], over: Partial<Home> = {}): Home => ({ id: "h", name: "Home", role: "owner", can_manage: true, members: [], rev: 1, boxes: [box({})], areas: [], now: NOW, entities, ...over });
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
    const quiet = e({ state: "unavailable", at: NOW - 3 * 3600 });
    expect(issuesOf(home([quiet]))[0].title).toBe("Lamp isn't answering");
    expect(issuesOf(home([{ ...quiet, at: NOW - 3 * 86400 }]))).toEqual([]);
    expect(issuesOf(home([{ ...quiet, at: undefined }]))).toEqual([]);
    expect(issuesOf(home([{ ...LOCK, state: "unlocked" }]))[0].say).toBe("Unlocked right now");
  });

  it("says nothing about a blind that is up", () => {
    expect(issuesOf(home([e({ id: "cover.b", domain: "cover", cls: "blind", state: "open" })]))).toEqual([]);
    expect(issuesOf(home([e({ id: "cover.g", domain: "cover", cls: "garage", name: "Garage", state: "open", careful: true })]))[0].title).toBe("Garage is open");
  });
});

describe("whether it can be reached", () => {
  const at = Date.parse("2026-12-28T10:00:00Z");
  it("tells starting up from gone", () => {
    expect(reachOf(home([]), at)).toBe("well");
    expect(reachOf(home([], { boxes: [box({ online: false, ready: false })] }), at)).toBe("away");
    expect(reachOf(home([], { boxes: [box({ builtin: true, online: false, ready: false })] }), at)).toBe("starting");
    // This server's own box, silent for far longer than a restart takes.
    expect(reachOf(home([], { boxes: [box({ builtin: true, online: false, ready: false, last_seen_at: "2026-12-28T09:58:00Z" })] }), at)).toBe("starting");
    expect(reachOf(home([], { boxes: [box({ builtin: true, online: false, ready: false, last_seen_at: "2026-12-28T08:00:00Z" })] }), at)).toBe("away");
  });
});

describe("a room", () => {
  it("is said in a line from what is really there", () => {
    const temp = e({ id: "sensor.t", domain: "sensor", cls: "temperature", state: "21.46" });
    expect(roomSays([e({ state: "on", bri: 50 }), temp], []).words).toBe("1 light, 21.5°");
    expect(roomSays([e({})], []).words).toBe("Lights off");
    expect(roomSays([e({ id: "switch.k", domain: "switch" })], []).words).toBe("1 thing");
  });
  it("is as bright as the lights that are on", () => {
    expect(levelOf([e({ state: "on", bri: 40 }), e({ state: "on", bri: 60 }), e({ bri: 0 })])).toBe(50);
    expect(levelOf([e({})])).toBe(0);
  });
});
