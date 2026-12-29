// @vitest-environment jsdom
// Who says that a rest is over: this page, or the phone's own Clock.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({ apiClient: { get: vi.fn(), post: vi.fn() } }));
vi.mock("@/store/authStore", () => ({ useAuthStore: { getState: () => ({ user: null }) } }));
vi.mock("./sound", () => ({ getReady: vi.fn() }));
const app = vi.hoisted(() => ({ has: true, opened: [] as string[] }));
vi.mock("@/rtc/voice/androidApp", () => ({ hasAndroidRest: () => app.has, openHandoff: (u: string) => app.opened.push(u) }));

import { startFrom, stopTimer } from "./start";
import { theAppBuzzes } from "./softly";
import { useClock } from "./store";

const FRESH = useClock.getState();
beforeEach(() => {
  useClock.setState(FRESH, true);
  app.has = true;
  app.opened = [];
});

describe("a rest on a phone with the app", () => {
  it("goes through the server while there is one, and the page keeps quiet once it's there", () => {
    const t = startFrom("workout:1", 90_000, "Then rows", { soft: true });
    expect(app.opened).toEqual([]);
    expect(theAppBuzzes(t)).toBe(false);
    useClock.setState({ phones: [{ id: "a", name: "Pixel", soft: true }] });
    expect(theAppBuzzes({ ...t, sent: true })).toBe(true);
    // The phone's app is older, or it's another kind of device.
    useClock.setState({ phones: [{ id: "a", name: "Pixel" }] });
    expect(theAppBuzzes({ ...t, sent: true })).toBe(false);
  });
  it("is handed over without a connection, and taken back when it's skipped", () => {
    useClock.setState({ trouble: "offline" });
    const t = startFrom("workout:1", 90_000, "Then rows & curls", { soft: true });
    expect(app.opened[0]).toBe(`intent://clock/soft?id=${t.id}&ms=90000&label=Then+rows+%26+curls#Intent;scheme=promptly;package=org.promptly.app;end`);
    expect(theAppBuzzes(t)).toBe(true);
    stopTimer(t.id);
    expect(app.opened[1]).toContain("&ms=0&");
    startFrom("recipe:1", 90_000, "Pasta");
    expect(app.opened).toHaveLength(2);
  });
  it("is the page's own anywhere else", () => {
    app.has = false;
    useClock.setState({ trouble: "offline" });
    const t = startFrom("workout:1", 90_000, "", { soft: true });
    expect(app.opened).toEqual([]);
    expect(theAppBuzzes({ ...t, sent: true })).toBe(false);
  });
});
