import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import type { PpWebState } from "@/lib/shell";
import { Picked, sought, worth } from "./Picked";
import { useWebStore } from "./store";

const w = window as unknown as { __PP_SHELL__?: unknown };
const state = { tabs: [{ id: 4, url: "https://example.org/", title: "Example", group: null }], groups: [], splits: [], active: 4 } as unknown as PpWebState;
const pick = (text: string) => act(() => void window.dispatchEvent(new CustomEvent("pp-shell:web-select", { detail: { id: 4, what: { text, more: false, at: [10, 10, 90, 30], wide: 800, high: 600, lang: "en" } } })));
const web = vi.fn(async (..._: unknown[]) => null);

beforeEach(() => {
  w.__PP_SHELL__ = { web };
  web.mockClear();
  useWebStore.setState({ state });
  render(<TooltipProvider><Picked state={state} /></TooltipProvider>);
});
afterEach(() => void delete w.__PP_SHELL__);

it("looks up what is selected, in a tab beside this one", () => {
  pick("  perfectly\n cast. ");
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  expect(web).toHaveBeenCalledWith("new", { text: "perfectly cast.", kind: "search", back: false });
  expect(screen.queryByRole("button", { name: "Search" })).toBeNull();
});

it("stays on the page with the middle button or Ctrl", () => {
  pick("192.168.1.4");
  fireEvent(screen.getByRole("button", { name: "Search" }), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
  expect(web).toHaveBeenLastCalledWith("new", { text: "192.168.1.4", kind: "search", back: true });
  pick("one word");
  fireEvent.click(screen.getByRole("button", { name: "Search" }), { ctrlKey: true });
  expect(web).toHaveBeenLastCalledWith("new", { text: "one word", kind: "search", back: true });
});

it("comes for one word too, but not for a lone sign", () => {
  expect(worth("always", "tomato", null, false)).toBe(true);
  expect(worth("always", "番茄", null, false)).toBe(true);
  for (const slip of ["a", "—", " ... "]) expect(worth("always", slip, null, false)).toBe(false);
  expect(worth("useful", "tomato", null, false)).toBe(false);
  expect(worth("never", "tomato", null, true)).toBe(false);
});

it("looks for the beginning of a long text, whole words of it", () => {
  const long = sought("lorem ipsum ".repeat(60));
  expect(long.length).toBeLessThanOrEqual(300);
  expect(long).toMatch(/(lorem|ipsum)$/);
  expect(sought("x".repeat(900))).toHaveLength(300);
});
