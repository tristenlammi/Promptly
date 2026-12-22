// The page's side of Promptly for desktop (lib/desktop.ts, lib/desktopNotifications.ts):
// harmless in a browser, and careful about what it hands the app.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { desktopBadge, desktopDeviceId, desktopInfo, desktopNotify, inAppPath, onDesktopOpen, resetDesktopForTests } from "./desktop";
import { STALE_SECONDS, toastFor } from "./desktopNotifications";
import { desktopUnread } from "@/hooks/useDesktopApp";

const ORIGIN = "https://home.example.org";

function fakeStorage() {
  const kept = new Map<string, string>();
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
}

/** A window with the app's bridge in it. */
function inTheApp(answers: Record<string, (args?: Record<string, unknown>) => unknown> = {}) {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    calls.push([cmd, args]);
    if (cmd === "desktop_info" && !answers[cmd]) return { app: "promptly-desktop", version: "0.2.0", os: "windows", bridge: 2 };
    if (answers[cmd]) return answers[cmd](args);
    return null;
  });
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke }, location: { origin: ORIGIN, pathname: "/chat" }, localStorage: fakeStorage() });
  return calls;
}

beforeEach(() => resetDesktopForTests());
afterEach(() => vi.unstubAllGlobals());

describe("in an ordinary browser", () => {
  it("finds no desktop app and never throws", async () => {
    vi.stubGlobal("window", { location: { origin: ORIGIN, pathname: "/" }, localStorage: fakeStorage() });
    expect(await desktopInfo()).toBeNull();
    expect(await desktopNotify({ title: "Hi" })).toBe(false);
    expect(await desktopBadge(3)).toBe(false);
  });

  it("copes with no window at all", async () => {
    vi.stubGlobal("window", undefined);
    expect(await desktopInfo()).toBeNull();
    expect(onDesktopOpen(() => undefined)).toBeTypeOf("function");
  });

  it("is not fooled by something else's bridge", async () => {
    inTheApp({ desktop_info: () => ({ app: "another-app", version: "1", bridge: 9 }) });
    expect(await desktopInfo()).toBeNull();
    expect(await desktopNotify({ title: "Hi" })).toBe(false);
  });

  it("treats a bridge that refuses as no bridge", async () => {
    inTheApp({
      desktop_info: () => {
        throw new Error("Not available here.");
      },
    });
    expect(await desktopInfo()).toBeNull();
  });
});

describe("inside the desktop app", () => {
  it("asks once, then sends toasts with a path inside Promptly only", async () => {
    const calls = inTheApp();
    expect((await desktopInfo())?.bridge).toBe(2);
    await desktopInfo();
    expect(calls.filter(([c]) => c === "desktop_info")).toHaveLength(1);

    expect(await desktopNotify({ title: "Sam", body: "Dinner?", url: "/rooms/r/1?m=2" })).toBe(true);
    expect(await desktopNotify({ title: "Sam", url: "https://evil.example.net/x" })).toBe(true);
    expect(await desktopNotify({ title: "   " })).toBe(false);
    expect(calls.filter(([c]) => c === "desktop_notify").map(([, a]) => a)).toEqual([
      { title: "Sam", body: "Dinner?", path: "/rooms/r/1?m=2" },
      { title: "Sam", body: "" },
    ]);
  });

  it("an older app is not sent a path", async () => {
    const calls = inTheApp({ desktop_info: () => ({ app: "promptly-desktop", version: "0.1.0", os: "windows", bridge: 1 }) });
    await desktopNotify({ title: "Sam", url: "/rooms" });
    expect(calls.at(-1)).toEqual(["desktop_notify", { title: "Sam", body: "" }]);
  });

  it("a toast the app refuses is a quiet false", async () => {
    inTheApp({
      desktop_notify: () => {
        throw new Error("no");
      },
    });
    expect(await desktopNotify({ title: "Sam" })).toBe(false);
  });

  it("sends a whole, sensible unread number", async () => {
    const calls = inTheApp();
    await desktopBadge(3.7);
    await desktopBadge(-5);
    await desktopBadge(Number.NaN);
    expect(calls.filter(([c]) => c === "desktop_badge").map(([, a]) => a?.count)).toEqual([3, 0, 0]);
  });

  it("keeps one id for this install", () => {
    inTheApp();
    const id = desktopDeviceId();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(desktopDeviceId()).toBe(id);
  });

  it("a clicked toast only ever goes to a path inside Promptly", () => {
    inTheApp();
    const went: string[] = [];
    const undo = onDesktopOpen((p) => went.push(p));
    const hook = (window as unknown as { __promptlyDesktopOpen: (p: unknown) => boolean }).__promptlyDesktopOpen;
    expect(hook("/mail?t=1")).toBe(true);
    expect(hook("https://evil.example.net/")).toBe(false);
    expect(hook("//evil.example.net/")).toBe(false);
    expect(hook(42)).toBe(false);
    expect(went).toEqual(["/mail?t=1"]);
    undo();
    expect((window as unknown as Record<string, unknown>).__promptlyDesktopOpen).toBeUndefined();
  });
});

describe("inAppPath", () => {
  it.each([
    ["/rooms/r/1", "/rooms/r/1"],
    ["/calendar?event=3#top", "/calendar?event=3#top"],
    ["rooms", "/rooms"],
    [`${ORIGIN}/mail/t/9`, "/mail/t/9"],
    ["/", "/"],
  ])("%s → %s", (url, path) => {
    expect(inAppPath(url, ORIGIN)).toBe(path);
  });

  it.each([
    "",
    "https://evil.example.net/rooms",
    "//evil.example.net/rooms",
    "/\\evil.example.net",
    "\\\\evil.example.net\\x",
    "javascript:alert(1)",
    "data:text/html,x",
    "file:///c:/windows/win.ini",
    "http://home.example.org/rooms",
    "https://home.example.org:8443/rooms",
    "https://home.example.org@evil.example.net/",
    "/rooms\n/x",
    "/" + "a".repeat(600),
    null,
    undefined,
    7,
  ])("refuses %s", (url) => {
    expect(inAppPath(url, ORIGIN)).toBeNull();
  });
});

describe("toastFor", () => {
  const now = 1_800_000_000;
  const away = { now, path: "/chat", focused: false };

  it("shows what the server sent", () => {
    expect(toastFor({ title: " Sam ", body: "Dinner?", url: "/rooms/r/1", category: "room_message", at: now - 3 }, away)).toEqual({ title: "Sam", body: "Dinner?", url: "/rooms/r/1" });
    expect(toastFor({ title: "Export ready", at: now }, away)).toEqual({ title: "Export ready", body: "", url: null });
  });

  it("drops what isn't news any more, has no title, or is only a 'read elsewhere' note", () => {
    expect(toastFor({ title: "Sam", at: now - STALE_SECONDS - 1 }, away)).toBeNull();
    expect(toastFor({ title: "Sam" }, away)).toBeNull();
    expect(toastFor({ title: "", at: now }, away)).toBeNull();
    expect(toastFor({ title: "Sam", at: now, clear: true }, away)).toBeNull();
    expect(toastFor(null as never, away)).toBeNull();
  });

  it("stays quiet for the conversation you're looking at, and only that one", () => {
    const msg = { title: "Sam", body: "Hi", url: "/rooms/r/1", category: "room_message", at: now };
    expect(toastFor(msg, { now, path: "/rooms/r/1", focused: true })).toBeNull();
    expect(toastFor(msg, { now, path: "/rooms/r/1", focused: false })).not.toBeNull();
    expect(toastFor(msg, { now, path: "/rooms/r/2", focused: true })).not.toBeNull();
    expect(toastFor({ ...msg, category: "mail" }, { now, path: "/rooms/r/1", focused: true })).not.toBeNull();
  });
});

describe("desktopUnread", () => {
  it("adds up what arrived, not what's due", () => {
    expect(desktopUnread({ rooms: 2, mail: 5, porch: 1, tasks: 40 })).toBe(8);
    expect(desktopUnread({ rooms: -1, mail: Number.NaN })).toBe(0);
    expect(desktopUnread(undefined)).toBe(0);
  });
});
