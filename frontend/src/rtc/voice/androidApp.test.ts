// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";

/** Load the page anew, as a launcher (or a tab) opens it. */
async function opened(url: string) {
  window.history.replaceState(null, "", url);
  vi.resetModules();
  const mod = await import("./androidApp");
  mod.captureAppCaps();
  return mod;
}

beforeEach(() => {
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 16)" });
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

test("Projects is an app of its own where the app says it has its icon", async () => {
  expect((await opened("/?source=android&caps=voice,sound,projects")).projectsIsItsOwnApp()).toBe(true);
  // A later page of the same window.
  expect((await opened("/chat")).projectsIsItsOwnApp()).toBe(true);
});

test("an older app, or one with that icon turned off, keeps the switch", async () => {
  await opened("/?source=android&caps=voice,sound,projects");
  expect((await opened("/?source=android&caps=voice,sound,browser")).projectsIsItsOwnApp()).toBe(false);
});

test("a tab in Chrome on the same phone keeps it too", async () => {
  await opened("/?source=android&caps=voice,sound,projects");
  sessionStorage.clear();
  expect((await opened("/chat")).projectsIsItsOwnApp()).toBe(false);
});

test("a watch only where this build of the app reads one", async () => {
  const app = await opened("/?source=android&caps=voice,sound,rest,watch");
  expect(app.hasAndroidWatch()).toBe(true);
  expect(app.watchLink("abc123abc123")).toBe(`intent://health/watch?server=${encodeURIComponent(window.location.origin)}&code=abc123abc123#Intent;scheme=promptly;package=org.promptly.app;end`);
  expect((await opened("/?source=android&caps=voice,sound,rest")).hasAndroidWatch()).toBe(false);
});
