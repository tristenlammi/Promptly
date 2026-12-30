import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BookingStrip, type Strip } from ".";

const now: Strip = { host: "salon.example", safe: true, title: "Salon", loading: false, back: false, why: null, held: false, vault: false, tabs: [] };
const ask = vi.fn();
const say = (s: Partial<Strip>) => act(() => void window.dispatchEvent(new CustomEvent("pp-shell:booking", { detail: { ...now, ...s } })));

beforeEach(() => {
  ask.mockReset().mockResolvedValue(now);
  window.__PP_BOOKING__ = { ask };
});
afterEach(() => void delete window.__PP_BOOKING__);

it("says where the page is and what there is to do", async () => {
  render(<BookingStrip />);
  expect(await screen.findByText("salon.example")).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("Promptly is booking this for you");
  expect(screen.getByLabelText("Secure connection")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
  // While they only look on, the page is Promptly's.
  expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  expect(ask).toHaveBeenLastCalledWith("take", undefined);
  say({ held: true });
  expect(screen.getByRole("status")).toHaveTextContent("It's yours now");
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(ask).toHaveBeenLastCalledWith("go", undefined);
  say({ held: true, why: "Sign in at Salon", back: true, safe: false });
  expect(screen.getByRole("status")).toHaveTextContent("Sign in at Salon");
  expect(screen.getByLabelText("Not a secure connection")).toBeInTheDocument();
  for (const [name, op] of [["Back", "back"], ["Hide", "hide"], ["Done", "done"]]) {
    fireEvent.click(screen.getByRole("button", { name }));
    expect(ask).toHaveBeenLastCalledWith(op, undefined);
  }
});

it("shows pages only when there are several, and Passwords only when it is waited for", async () => {
  render(<BookingStrip />);
  await screen.findByText("salon.example");
  expect(screen.queryByRole("group", { name: "Pages" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open Passwords" })).toBeNull();
  say({ held: true, vault: true, tabs: [{ id: 1, title: "Salon", front: true }, { id: 2, title: "", front: false }] });
  fireEvent.click(screen.getByRole("button", { name: "New page" }));
  expect(ask).toHaveBeenLastCalledWith("tab", { id: 2 });
  fireEvent.click(screen.getByRole("button", { name: "Open Passwords" }));
  expect(ask).toHaveBeenLastCalledWith("vault", undefined);
});

it("is moved by its empty part, not by its buttons", async () => {
  render(<BookingStrip />);
  await screen.findByText("salon.example");
  say({ held: true });
  fireEvent.pointerDown(await screen.findByText("salon.example"), { button: 0, detail: 1 });
  expect(ask).toHaveBeenLastCalledWith("drag", undefined);
  ask.mockClear();
  fireEvent.pointerDown(screen.getByRole("button", { name: "Done" }), { button: 0 });
  expect(ask).not.toHaveBeenCalled();
});
