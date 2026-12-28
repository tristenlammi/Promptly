import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { homeApi, type Home, type HomeEntity } from "@/api/home";

import { alike } from "./alike";
import { HOMES_KEY, look, met, overlay, reset, want } from "./live";

const LAMP: HomeEntity = { id: "light.lamp", box_id: "b1", domain: "light", name: "Lamp", state: "off", online: true, can_switch: true, careful: false };
const LOCK: HomeEntity = { ...LAMP, id: "lock.front", domain: "lock", name: "Front door", state: "locked", careful: true };
const SHOWS: Home["shows"] = { rooms: {}, home: { temp: null, lights_out: [], doors_out: [], quiet: [], chosen: [], several: [] } };
const HOME: Home = { id: "h1", name: "Home", role: "owner", can_manage: true, members: [], rev: 1, boxes: [], areas: [], entities: [LAMP, LOCK], shows: SHOWS };
const setup = () => {
  const qc = new QueryClient();
  qc.setQueryData<Home[]>(HOMES_KEY, [HOME]);
  return { qc, now: () => qc.getQueryData<Home[]>(HOMES_KEY)![0].entities };
};
const says = (entities: HomeEntity[]) => vi.spyOn(homeApi, "state").mockResolvedValue({ changed: true, rev: 2, boxes: [], areas: [], entities, shows: SHOWS, pin: false, now: 10 } as Awaited<ReturnType<typeof homeApi.state>>);

afterEach(() => {
  reset();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("what was just asked", () => {
  it("shows at once, and stays while the device is still on its way there", async () => {
    const { qc, now } = setup();
    want(qc, "h1", [[LAMP, { state: "on", bri: 60 }]]);
    expect(now()[0]).toMatchObject({ state: "on", bri: 60 });
    // A lamp fading up: in-between levels don't show.
    says([{ ...LAMP, state: "on", bri: 20 }, LOCK]);
    await look(qc, "h1");
    expect(now()[0].bri).toBe(60);
    // There (give or take a rounding): from here on, its own word.
    says([{ ...LAMP, state: "on", bri: 61 }, LOCK]);
    await look(qc, "h1");
    expect(now()[0].bri).toBe(61);
  });

  it("is taken back when it was refused, or when the device never gets there", () => {
    vi.useFakeTimers();
    const { qc, now } = setup();
    const back = want(qc, "h1", [[LAMP, { state: "on" }]]);
    back();
    expect(now()[0].state).toBe("off");
    want(qc, "h1", [[LAMP, { state: "on" }]]);
    vi.advanceTimersByTime(7000);
    expect(now()[0].state).toBe("off");
  });

  it("knows a door has moved by its state changing at all", () => {
    expect(met(LOCK, { state: "unlocking" }, "locked")).toBe(false);
    expect(met({ ...LOCK, state: "unlocked" }, { state: "unlocking" }, "locked")).toBe(true);
    expect(met({ ...LOCK, state: "jammed" }, { state: "unlocking" }, "locked")).toBe(true);
    expect(met({ ...LOCK, state: "unavailable" }, { state: "unlocking" }, "locked")).toBe(true);
  });

  it("changes nothing when nothing was asked", () => {
    const list = [LAMP];
    expect(overlay(list)).toBe(list);
  });
});

describe("drawing only what changed", () => {
  it("keeps every device that didn't change the same object, so its tile isn't drawn again", async () => {
    const { qc, now } = setup();
    const before = now();
    says([{ ...LAMP, state: "on" }, { ...LOCK }]);
    await look(qc, "h1");
    expect(now()[0]).not.toBe(before[0]);
    expect(now()[1]).toBe(before[1]);
  });

  it("counts a new list of the same devices as the same", () => {
    expect(alike({ list: [LAMP, LOCK], n: 1 }, { list: [LAMP, LOCK], n: 1 })).toBe(true);
    expect(alike({ list: [LAMP, LOCK] }, { list: [LOCK, LAMP] })).toBe(false);
    expect(alike({ list: [LAMP] }, { list: [{ ...LAMP }] })).toBe(false);
    expect(alike({ e: LAMP } as object, { e: LAMP, heat: undefined } as object)).toBe(false);
  });
});
