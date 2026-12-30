import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PpPromptlyState, PpWebState } from "@/lib/shell";
import { sizedSide } from "./SideSwitch";
import { SizeNote, STAYS, useSizeBack, without } from "./size";

const size = vi.fn(async () => undefined);
beforeEach(() => {
  vi.useFakeTimers();
  size.mockClear();
  (window as { __PP_SHELL__?: unknown }).__PP_SHELL__ = { size };
});
afterEach(() => {
  vi.useRealTimers();
  delete (window as { __PP_SHELL__?: unknown }).__PP_SHELL__;
});

it("takes the page's size out of the top row, on any screen", () => {
  expect(without(1, 1)).toBe(1);
  expect(without(1, 2)).toBe(0.5);
  expect(without(1.5, 1.5 * 0.8)).toBeCloseTo(1.25);
  // A shell from before says no scale.
  expect(without(undefined, 1.5)).toBe(1);
});

it("belongs to the side that shows, and to none in the browser", () => {
  const at = (showing: boolean, browser: boolean) => sizedSide({ showing } as PpPromptlyState, { showing: browser } as PpWebState);
  expect([at(true, false), at(false, false), at(false, true)]).toEqual(["promptly", "projects", null]);
});

it("says the size only after a change, for a moment, and goes back when pressed", () => {
  const { rerender } = render(<SizeNote side="projects" percent={80} />);
  expect(screen.queryByText("80%")).toBeNull();
  // Another side with another size is no change.
  rerender(<SizeNote side="promptly" percent={100} />);
  expect(screen.queryByText("100%")).toBeNull();
  rerender(<SizeNote side="promptly" percent={110} />);
  const note = screen.getByRole("button", { name: /110%/ });
  // The pointer on it keeps it there.
  fireEvent.pointerEnter(note);
  act(() => void vi.advanceTimersByTime(STAYS * 2));
  fireEvent.click(screen.getByRole("button", { name: /110%/ }));
  expect(size).toHaveBeenCalledWith("promptly");
  rerender(<SizeNote side="promptly" percent={100} />);
  expect(screen.getByRole("status")).toHaveTextContent("100%");
  act(() => void vi.advanceTimersByTime(STAYS + 1));
  expect(screen.queryByText("100%")).toBeNull();
});

it("goes back with Ctrl+0, unless what is on the page has a use for it", () => {
  const { unmount } = renderHook(() => useSizeBack("projects"));
  const press = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent("keydown", { cancelable: true, ...init }));
  press({ code: "Digit0" });
  press({ code: "Digit0", ctrlKey: true, altKey: true });
  expect(size).not.toHaveBeenCalled();
  expect(press({ code: "Digit0", ctrlKey: true })).toBe(false);
  expect(size).toHaveBeenCalledWith("projects");
  size.mockClear();
  const own = (e: Event) => e.preventDefault();
  document.addEventListener("keydown", own);
  document.dispatchEvent(new KeyboardEvent("keydown", { code: "Digit0", ctrlKey: true, bubbles: true, cancelable: true }));
  document.removeEventListener("keydown", own);
  expect(size).not.toHaveBeenCalled();
  unmount();
});
