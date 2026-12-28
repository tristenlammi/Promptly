import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PpWebState, PpWebTab } from "@/lib/shell";
import { endPeek, Peek } from "./Peek";
import { Playing } from "./Playing";
import { useWebStore } from "./store";
import { otherTongue, TurnBar, TurnButton } from "./Turn";

const asked = vi.fn(async (_op: string, _args?: unknown) => undefined);
const tab = (id: number, more: Partial<PpWebTab> = {}): PpWebTab => ({ id, url: `https://s${id}.example/`, title: `Page ${id}`, pinned: false, group: null, loading: false, back: false, forward: false, sound: false, muted: false, asleep: false, ...more });
const state = (more: Partial<PpWebState> = {}) => ({ showing: true, panel: null, tabs: [tab(1), tab(2)], groups: [], splits: [], active: 1, ...more }) as PpWebState;

beforeEach(() => {
  vi.useFakeTimers();
  asked.mockClear();
  (window as unknown as { __PP_SHELL__: unknown }).__PP_SHELL__ = { web: asked };
  useWebStore.setState((s) => ({ look: { ...s.look, language: "English" } }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const later = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

test("the page of a quick look is laid in once its card is there, and taken out before it goes", () => {
  const peek = tab(9, { title: "A kettle", url: "https://www.shop.example/kettle" });
  const { container, rerender } = render(<Peek state={state({ peek })} />);
  const page = () => container.querySelector("[data-peek-page]");
  expect(screen.getByLabelText("Quick look at A kettle")).toBeTruthy();
  expect(screen.getByText("shop.example")).toBeTruthy();
  expect(page()).toBeNull();
  later(300);
  expect(page()).toBeTruthy();
  expect(asked).toHaveBeenCalledWith("focus", { id: 9 });
  act(endPeek);
  act(endPeek);
  expect(page()).toBeNull();
  later(300);
  expect(asked.mock.calls.filter(([op]) => op === "peek-end")).toHaveLength(1);
  rerender(<Peek state={state()} />);
  expect(container.innerHTML).toBe("");
});

test("a click beside the card closes it, and one button keeps it", () => {
  const { container } = render(<Peek state={state({ peek: tab(9) })} />);
  later(300);
  fireEvent.click(screen.getByText("Open as a tab"));
  expect(asked).toHaveBeenCalledWith("peek-keep", undefined);
  fireEvent.pointerDown(container.querySelector(".card")!);
  later(300);
  expect(asked).not.toHaveBeenCalledWith("peek-end", undefined);
  fireEvent.pointerDown(container.querySelector("[data-peek]")!);
  later(300);
  expect(asked).toHaveBeenCalledWith("peek-end", undefined);
});

test("what plays is only told of a page that is out of sight", () => {
  const playing = { id: 2, title: "Song", by: "Somebody", on: true, can: true, next: false };
  const { container, rerender } = render(<Playing state={state({ playing })} rail={false} />);
  fireEvent.click(screen.getByLabelText("Pause"));
  expect(asked).toHaveBeenCalledWith("playing", { text: "turn" });
  expect(screen.queryByLabelText("Next")).toBeNull();
  fireEvent.click(screen.getByLabelText("Go to Song"));
  expect(asked).toHaveBeenCalledWith("select", { id: 2 });
  rerender(<Playing state={state({ playing: { ...playing, on: false, next: true } })} rail={false} />);
  expect(screen.getByLabelText("Play")).toBeTruthy();
  expect(screen.getByLabelText("Next")).toBeTruthy();
  rerender(<Playing state={state({ playing, active: 2 })} rail={false} />);
  expect(container.innerHTML).toBe("");
});

test("a page in another language has a button, and one that only says so has none", () => {
  const said = (lang: string, words: string, more: Partial<PpWebTab> = {}) => tab(1, { tongue: [lang, words], ...more });
  const german = "Die Stadt hat am Montag neue Regeln f\u00fcr den Verkehr beschlossen";
  const english = "The city has new rules for the roads and this is what you need to know";
  expect(otherTongue(said("de", german), "en")).toBe(true);
  expect(otherTongue(said("de", english), "en")).toBe(false);
  expect(otherTongue(said("de", german), "de")).toBe(false);
  expect(otherTongue(said("en", english), "de")).toBe(true);
  expect(otherTongue(said("", "\u4eca\u65e5\u306f\u3044\u3044\u5929\u6c17\u3067\u3059\u306d"), "en")).toBe(true);
  expect(otherTongue(said("de", german, { private: true }), "en")).toBe(false);
  expect(otherTongue(tab(1), "en")).toBe(false);
  const { container } = render(<TurnButton tab={said("en", english)} />);
  expect(container.innerHTML).toBe("");
  cleanup();
  render(<TurnButton tab={said("de", german)} />);
  fireEvent.click(screen.getByLabelText("Translate this page into English"));
  expect(asked).toHaveBeenCalledWith("turn", { id: 1, on: true, text: "English", kind: "en" });
});

test("the bar goes by itself, comes back for what fails, and shows the original", () => {
  const turned = { to: "English", from: "", busy: true, back: false, error: null };
  const at = (more: object) => state({ tabs: [tab(1, { turned: { ...turned, ...more } })] });
  const { container, rerender } = render(<TurnBar state={at({})} />);
  expect(screen.getByText("Translating into English")).toBeTruthy();
  rerender(<TurnBar state={at({ busy: false, from: "German" })} />);
  expect(screen.getByText("German to English")).toBeTruthy();
  fireEvent.click(screen.getByText("Show the original"));
  expect(asked).toHaveBeenCalledWith("turn", { id: 1, on: false, text: "English", kind: "en" });
  later(6100);
  expect(container.innerHTML).toBe("");
  // What comes as the page is scrolled comes quietly.
  rerender(<TurnBar state={at({ from: "German" })} />);
  expect(container.innerHTML).toBe("");
  rerender(<TurnBar state={at({ busy: false, error: "The model took too long." })} />);
  // Nothing of it came: there is no original to go back to.
  expect(screen.getByText("Close")).toBeTruthy();
  fireEvent.click(screen.getByText("Try again"));
  expect(asked).toHaveBeenLastCalledWith("turn", { id: 1, on: true, text: "English", kind: "en" });
});
