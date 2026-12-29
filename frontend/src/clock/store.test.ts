// What the page does with an answer that arrives while you keep changing things, and what it sends.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({ apiClient: { get: vi.fn(), post: vi.fn() } }));
const who = vi.hoisted(() => ({ user: null as object | null }));
vi.mock("@/store/authStore", () => ({ useAuthStore: { getState: () => who } }));

import { apiClient } from "@/api/client";

import { addTime, merged, nextDay, nextRing, outgoing, pause, putAlarm, removeAlarm, shareTimer, startTimer, stopTimer, sync, tidy, useClock, type Answer } from "./store";

const T0 = new Date(2026, 11, 29, 16, 45).getTime();
const FRESH = useClock.getState();
const nothing: Answer = { timers: [], alarms: [], gone: [], cities: null, groups: [], devices: [] };
const s = useClock.getState;
const row = (id: string, more: object = {}) => ({ id, label: "Pasta", total_ms: 600_000, paused: false, left_ms: 600_000, ago_ms: 0, rev: 1, device: "web", device_name: "", group: "", group_name: "", owner: "", ...more });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  useClock.setState(FRESH, true);
});

describe("sending", () => {
  it("says how long is left and how long ago, never what time it is", () => {
    const t = startTimer(600_000, "  Pasta  al  forno ");
    vi.setSystemTime(T0 + 4000);
    const out = outgoing(s(), Date.now()) as { timers: object[] };
    expect(out.timers).toEqual([{ id: t.id, label: "Pasta al forno", total_ms: 600_000, left_ms: 596_000, paused: false, device: "web", group: null, ago_ms: 4000, rev: 0, soft: false }]);
    expect(JSON.stringify(out)).not.toContain(String(T0).slice(0, 6));
  });
  it("nothing, when there's nothing to say", () => expect(outgoing(s(), T0)).toBeNull());
  it("whole milliseconds, however long the answer took: the server takes nothing else", async () => {
    who.user = {};
    vi.mocked(apiClient.get).mockImplementation(async () => (vi.setSystemTime(T0 + 7), { data: { ...nothing, timers: [row("a")] } }));
    vi.mocked(apiClient.post).mockImplementation(async () => ({ data: { ...nothing, timers: [row("a", { paused: true, rev: 2 })] } }));
    await sync();
    pause("a");
    who.user = null;
    const sent = vi.mocked(apiClient.post).mock.calls[0][1] as { timers: { left_ms: number }[] };
    expect(sent.timers).toHaveLength(1);
    expect(Number.isInteger(sent.timers[0].left_ms)).toBe(true);
  });
  it("a stop, with the version that was stopped", () => {
    useClock.setState(merged(s(), s(), { ...nothing, timers: [row("a", { rev: 3 })] }, T0));
    stopTimer("a");
    expect(outgoing(s(), T0 + 1000)).toMatchObject({ timers: [], gone_timers: [{ id: "a", ago_ms: 1000, rev: 3 }] });
  });
});

describe("the answer", () => {
  it("takes the timer as the server has it, and it still rings here", () => {
    const t = startTimer(600_000, "Pasta", { from: "recipe:1" });
    const before = s();
    useClock.setState(merged(s(), before, { ...nothing, timers: [row(t.id, { left_ms: 599_900 })] }, T0 + 300));
    expect(s().timers[0]).toMatchObject({ sent: true, rev: 1, here: true, from: "recipe:1", ends: t.ends });
    expect(outgoing(s(), T0)).toBeNull();
  });
  it("keeps what you changed while it was on its way, also in the same moment", () => {
    const t = startTimer(600_000);
    const before = s();
    shareTimer(t.id, { id: "g", name: "Family" });
    addTime(t.id, 60_000);
    useClock.setState(merged(s(), before, { ...nothing, timers: [row(t.id)] }, T0));
    expect(s().timers[0]).toMatchObject({ sent: false, rev: 1, group: "g", total: 660_000 });
  });
  it("doesn't bring back one you stopped meanwhile", () => {
    const t = startTimer(600_000);
    const before = s();
    stopTimer(t.id);
    useClock.setState(merged(s(), before, { ...nothing, timers: [row(t.id)] }, T0));
    expect(s().timers).toEqual([]);
    expect(s().gone).toMatchObject([{ id: t.id, rev: 1 }]);
    // Sent, and answered: done with.
    useClock.setState(merged(s(), s(), { ...nothing, gone: [t.id] }, T0));
    expect(s().gone).toEqual([]);
  });
  it("lets go of what another device stopped", () => {
    useClock.setState(merged(s(), s(), { ...nothing, timers: [row("a")] }, T0));
    useClock.setState(merged(s(), s(), { ...nothing, gone: ["a"] }, T0));
    expect(s().timers).toEqual([]);
  });
  it("keeps one started while it was on its way", () => {
    const before = s();
    const t = startTimer(60_000);
    useClock.setState(merged(s(), before, nothing, T0));
    expect(s().timers.map((x) => x.id)).toEqual([t.id]);
  });
});

describe("timers", () => {
  it("one more minute on a finished one runs a minute from now", () => {
    const t = startTimer(60_000);
    vi.setSystemTime(T0 + 90_000);
    addTime(t.id, 60_000);
    expect(s().timers[0].ends).toBe(T0 + 150_000);
    vi.setSystemTime(T0 + 100_000);
    pause(t.id);
    expect(s().timers[0].left).toBe(50_000);
  });
  it("7 minutes and one more is a timer of 8, whenever you add it", () => {
    const t = startTimer(7 * 60_000);
    vi.setSystemTime(T0 + 12_345);
    addTime(t.id, 60_000);
    expect(s().timers[0]).toMatchObject({ total: 8 * 60_000, ends: t.ends + 60_000 });
  });
  it("somebody else's is only put out of sight", () => {
    useClock.setState(merged(s(), s(), { ...nothing, timers: [row("a", { owner: "Ann", device: "" })] }, T0));
    addTime("a", 60_000);
    stopTimer("a");
    expect(s()).toMatchObject({ hidden: ["a"], gone: [] });
    expect(outgoing(s(), T0)).toBeNull();
  });
  it("is over a quarter of an hour after it's done", () => {
    startTimer(60_000);
    tidy(T0 + 10 * 60_000);
    expect(s().timers).toHaveLength(1);
    tidy(T0 + 17 * 60_000);
    expect(s().timers).toHaveLength(0);
  });
});

describe("alarms", () => {
  const at = (hour: number, minute: number, more: object = {}) => ({ hour, minute, days: [], on: true, skip: null, ...more }) as never;
  it("rings next today, tomorrow, or on its day", () => {
    expect(nextRing(at(18, 0), T0)).toBe(new Date(2026, 11, 29, 18, 0).getTime());
    expect(nextRing(at(6, 30), T0)).toBe(new Date(2026, 11, 30, 6, 30).getTime());
    expect(nextRing(at(7, 0, { days: [6] }), T0)).toBe(new Date(2027, 0, 2, 7, 0).getTime());
    expect(nextRing(at(6, 30, { days: [3, 4], skip: "2026-12-30" }), T0)).toBe(new Date(2026, 11, 31, 6, 30).getTime());
    expect(nextRing(at(6, 30, { on: false }), T0)).toBeNull();
  });
  it("the same one again turns that one on", () => {
    const id = putAlarm({ hour: 6, minute: 30, days: [2, 1], device: "aaaaaaaaaaaa" });
    useClock.setState((x) => ({ alarms: x.alarms.map((a) => ({ ...a, on: false })) }));
    expect(putAlarm({ hour: 6, minute: 30, days: [1, 2], device: "aaaaaaaaaaaa" })).toBe(id);
    expect(s().alarms).toHaveLength(1);
    expect(s().alarms[0].on).toBe(true);
    expect(nextDay(s().alarms[0], T0)).toBe("2027-01-04");
    removeAlarm(id);
    expect(s().gone).toMatchObject([{ id, alarm: true }]);
  });
});

describe("a rest between sets", () => {
  it("is soft, stays soft in every answer, and is gone a moment after its sound", () => {
    const t = startTimer(90_000, "Then rows", { from: "workout:1", soft: true });
    expect(outgoing(s(), T0)).toMatchObject({ soft: true, timers: [{ soft: true }] });
    useClock.setState(merged(s(), s(), { ...nothing, timers: [row(t.id, { left_ms: 90_000, soft: true })] }, T0));
    expect(s().timers[0]).toMatchObject({ soft: true, here: true, from: "workout:1" });
    tidy(T0 + 90_000 + 4000);
    expect(s().timers).toHaveLength(1);
    tidy(T0 + 90_000 + 5000);
    expect(s().timers).toHaveLength(0);
    expect(s().recent).toEqual([]);
  });
});
