import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => vi.fn(async (what: unknown) => what));
vi.mock("@/api/auth", () => ({ authApi: { updatePreferences: sent } }));

function page() {
  const kept = new Map<string, string>();
  const on = new Set<string>();
  const style: { id: string; textContent: string } = { id: "", textContent: "" };
  let there = false;
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", { localStorage: storage, setTimeout, clearTimeout });
  vi.stubGlobal("document", {
    documentElement: { classList: { toggle: (c: string, yes: boolean) => (yes ? on.add(c) : on.delete(c)) } },
    getElementById: () => (there ? style : null),
    createElement: () => style,
    head: { append: () => (there = true) },
    querySelectorAll: () => [],
  });
  return { kept, on, style };
}

let at: ReturnType<typeof page>;
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  sent.mockClear();
  at = page();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("wears what the account has, and keeps it for the first moment next time", async () => {
  const { takeUp } = await import("./choose");
  takeUp({ theme_mode: "light", theme_colours: { name: "ocean" } });
  expect(at.on.has("dark")).toBe(false);
  expect(at.style.textContent).toContain("html:not(.dark){--ground:");
  expect(at.style.textContent).toContain("html.dark{--ground:");
  expect(JSON.parse(at.kept.get("promptly.colours") ?? "")).toEqual({ name: "ocean" });
  // Back to Promptly's own: nothing lies over it.
  takeUp({ theme_colours: { name: "promptly" } });
  expect(at.style.textContent).toBe("");
});

it("takes nothing but colours from the account", async () => {
  const { takeUp } = await import("./choose");
  takeUp({ theme_colours: { name: "own", own: { accent: "red;}body{display:none", light: {}, dark: {} } } });
  expect(at.style.textContent).not.toContain("display");
});

it("saves a choice once, after it settles", async () => {
  const { useAuthStore } = await import("@/store/authStore");
  useAuthStore.setState({ user: { id: "1", settings: {} } as never });
  const { chooseTheme } = await import("./choose");
  chooseTheme({ mode: "dark" });
  chooseTheme({ colours: { name: "rose" } });
  chooseTheme({ colours: { name: "plum" } });
  expect(at.on.has("dark")).toBe(true);
  expect(sent).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(600);
  expect(sent.mock.calls).toEqual([[{ theme_mode: "dark", theme_colours: { name: "plum" } }]]);
});

it("sets no name that the style sheet doesn't have, and starts from its colours", async () => {
  const tokens = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../design/tokens.json"), "utf8")) as { colour: Record<string, [string, string]> };
  const { sheetOf } = await import("./wear");
  const set = [...sheetOf({ name: "ocean" }).matchAll(/--([a-z-]+):/g)].map((m) => m[1]);
  expect(set.length).toBeGreaterThan(20);
  for (const n of set) expect(tokens.colour).toHaveProperty(n);
  const { threeOf } = await import("./palette");
  (["light", "dark"] as const).forEach((mode, i) => {
    const plain = threeOf({ name: "promptly" }, mode);
    const at = (n: string) => tokens.colour[n][i].toLowerCase();
    expect(plain).toEqual({ back: at("sheet"), panel: at("card"), frame: at("ground"), accent: at("accent") });
  });
});
