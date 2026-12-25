import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import type { PpSearch, PpWebArgs } from "@/lib/shell";
import { SearchEngine } from "./SearchEngine";

const w = window as unknown as { __PP_SHELL__?: unknown };
const list = [{ id: "google", name: "Google" }, { id: "bing", name: "Bing" }];

/** A shell that keeps the choice, as `web/search.rs` does. */
async function shown(first: Partial<PpSearch> = {}) {
  let now: PpSearch = { engine: "google", own: "", list, ...first };
  const web = vi.fn(async (_: string, a: PpWebArgs = {}) => {
    if (a.text && list.some((e) => e.id === a.text)) now = { ...now, engine: a.text };
    else if (a.text?.includes("%s")) now = { ...now, engine: "own", own: a.text };
    else if (a.text) throw new Error("Put %s where the words go.");
    return now;
  });
  w.__PP_SHELL__ = { web };
  render(<TooltipProvider><SearchEngine /></TooltipProvider>);
  await act(async () => undefined);
  return web;
}
const choose = async (name: string) => {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: "Search engine" }));
  await user.click(await screen.findByRole("option", { name }));
};
afterEach(() => void delete w.__PP_SHELL__);

it("uses another one from now on", async () => {
  const web = await shown();
  expect(screen.getByRole("combobox").textContent).toContain("Google");
  await choose("Bing");
  expect(web).toHaveBeenLastCalledWith("search", { text: "bing" });
  expect(screen.getByRole("combobox").textContent).toContain("Bing");
});

it("takes an address of one's own, and says what is wrong with it", async () => {
  const web = await shown();
  await choose("Another one");
  // Nothing is changed before there is an address.
  expect(web).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Until then, Google is used.")).toBeTruthy();
  const box = screen.getByLabelText(/^Its address/);
  fireEvent.change(box, { target: { value: "https://s.example/" } });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Use it" })));
  expect(screen.getByRole("alert").textContent).toContain("Put %s");
  fireEvent.change(box, { target: { value: "https://s.example/?q=%s" } });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Use it" })));
  expect(web).toHaveBeenLastCalledWith("search", { text: "https://s.example/?q=%s" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText(/^Until then/)).toBeNull();
});

it("goes back to the address from before by itself", async () => {
  const web = await shown({ own: "https://s.example/?q=%s" });
  await choose("Another one");
  expect(web).toHaveBeenLastCalledWith("search", { text: "https://s.example/?q=%s" });
});
