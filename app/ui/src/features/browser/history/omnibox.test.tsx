import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PpWebArgs, PpWebState } from "@/lib/shell";
import { useWebStore } from "../store";
import { Omnibox } from "./Omnibox";

const w = window as unknown as { __PP_SHELL__?: unknown };
const SITE = { text: "example.org", url: "https://example.org/", page: null, score: 5, visits: 9, typed: 3 };
const PAGES = [
  { page: 1, url: "https://example.org/", title: "Example", score: 5 },
  { page: 2, url: "https://example.org/exact", title: "An exact page", score: 3 },
];
const left = vi.fn();
let web: ReturnType<typeof vi.fn>;

function Box({ start }: { start?: string }) {
  const anchor = useRef<HTMLDivElement>(null);
  return (
    <div ref={anchor}>
      <Omnibox tab={1} start={start} anchor={anchor} onLeave={left} />
    </div>
  );
}

beforeEach(() => {
  let pages = PAGES;
  web = vi.fn(async (op: string, a: PpWebArgs = {}) => {
    const c = a.call;
    if (op !== "history" || !c || !("do" in c)) return null;
    if (c.do === "remove-page") pages = pages.filter((p) => p.page !== c.page);
    if (c.do !== "suggest") return null;
    const t = c.text.toLowerCase();
    return { typed: /\.\w+$/.test(t) ? `https://${t}/` : null, pages: pages.filter((p) => (p.url + p.title).toLowerCase().includes(t)), starts: t && SITE.text.startsWith(t) ? [SITE] : [] };
  });
  w.__PP_SHELL__ = { web };
  const tabs = [
    { id: 1, url: "", title: "" },
    { id: 2, url: "https://films.example/", title: "Exciting films" },
  ];
  useWebStore.setState({ state: { tabs, active: 1, server: null } as unknown as PpWebState, marks: [] });
});
afterEach(() => {
  delete w.__PP_SHELL__;
  left.mockClear();
  useWebStore.setState({ state: null });
});

const box = () => screen.getByRole<HTMLInputElement>("combobox");
const rows = () => screen.queryAllByRole("option").map((o) => o.textContent);
const chosen = () => screen.queryAllByRole("option", { selected: true }).map((o) => o.textContent);
const asked = (op: string) => web.mock.calls.filter((c) => c[0] === op).map((c) => c[1] as PpWebArgs);

it("fills in the rest, selected, and goes there", async () => {
  render(<Box />);
  await userEvent.type(box(), "ex");
  await waitFor(() => expect(box().value).toBe("example.org"));
  expect([box().selectionStart, box().selectionEnd]).toEqual([2, 11]);
  expect(chosen()).toHaveLength(1);
  // The next letter takes the place of what was filled in.
  await userEvent.type(box(), "x", { initialSelectionStart: 2, initialSelectionEnd: 11 });
  await waitFor(() => expect(rows()[0]).toBe("Search the web for exx"));
  expect(box().value).toBe("exx");
});

it("opens what was filled in with Enter, as an address that was typed", async () => {
  render(<Box />);
  await userEvent.type(box(), "ex");
  await waitFor(() => expect(box().value).toBe("example.org"));
  await userEvent.keyboard("{Enter}");
  expect(asked("go")).toEqual([{ id: 1, text: "https://example.org/", on: true }]);
  expect(left).toHaveBeenCalledWith(false);
});

it("does not fill in after something was deleted", async () => {
  render(<Box />);
  await userEvent.type(box(), "ex");
  await waitFor(() => expect(box().value).toBe("example.org"));
  await userEvent.keyboard("{Backspace}");
  await waitFor(() => expect(rows()[0]).toBe("Search the web for ex"));
  expect(box().value).toBe("ex");
});

it("searches for words, also for some that look like an address", async () => {
  render(<Box />);
  await userEvent.type(box(), "good.films");
  await waitFor(() => expect(rows()).toHaveLength(2));
  await userEvent.keyboard("{ArrowDown}{Enter}");
  expect(asked("go")).toEqual([{ id: 1, text: "good.films", kind: "search" }]);
});

it("goes through the list with the keys, and back to what was typed", async () => {
  render(<Box />);
  await userEvent.type(box(), "exact");
  await waitFor(() => expect(rows()).toHaveLength(2));
  await userEvent.keyboard("{ArrowDown}");
  expect(box().value).toBe("example.org/exact");
  expect(box().getAttribute("aria-activedescendant")).toBe(screen.getByRole("option", { selected: true }).id);
  await userEvent.keyboard("{ArrowDown}");
  expect(box().value).toBe("exact");
  await userEvent.keyboard("{ArrowUp}");
  expect(box().value).toBe("example.org/exact");
  await userEvent.keyboard("{Escape}");
  expect(rows()).toHaveLength(0);
  expect(box().value).toBe("exact");
  expect(left).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  expect(left).toHaveBeenCalledWith(true);
});

it("switches to a tab that has it, and closes the empty one", async () => {
  render(<Box />);
  await userEvent.type(box(), "films");
  await waitFor(() => expect(rows()).toHaveLength(2));
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await waitFor(() => expect(asked("close")).toEqual([{ id: 1 }]));
  expect(asked("select")).toEqual([{ id: 2 }]);
});

it("opens a new tab with Alt, and one behind with the wheel, where the list stays", async () => {
  render(<Box />);
  await userEvent.type(box(), "exact");
  await waitFor(() => expect(rows()).toHaveLength(2));
  fireEvent(screen.getAllByRole("option")[1]!, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
  expect(asked("new")).toEqual([{ text: "https://example.org/exact", on: true, back: true }]);
  expect(rows()).toHaveLength(2);
  await userEvent.keyboard("{ArrowDown}{Alt>}{Enter}{/Alt}");
  expect(asked("new")[1]).toEqual({ text: "https://example.org/exact", on: true, back: false });
});

it("takes a page out of the history with Shift and Delete", async () => {
  render(<Box />);
  await userEvent.type(box(), "exact");
  await waitFor(() => expect(rows()).toHaveLength(2));
  await userEvent.keyboard("{ArrowDown}{Shift>}{Delete}{/Shift}");
  await waitFor(() => expect(rows()).toEqual(["Search the web for exact"]));
  expect(web).toHaveBeenCalledWith("history", { call: { do: "remove-page", page: 2 } });
});

it("offers what is used most with nothing typed, and typing then begins anew", async () => {
  render(<Box start="https://films.example/" />);
  await userEvent.keyboard("{ArrowDown}");
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(chosen()).toHaveLength(0);
  expect(box().value).toBe("https://films.example/");
  act(() => box().select());
  await userEvent.keyboard("z");
  expect(box().value).toBe("z");
  await waitFor(() => expect(rows()).toEqual(["Search the web for z"]));
});

it("still takes an address when there is no history to be had", async () => {
  web.mockImplementation(async (op: string) => {
    if (op === "history") throw new Error("no");
  });
  render(<Box />);
  await userEvent.type(box(), "example.org{Enter}");
  expect(asked("go")).toEqual([{ id: 1, text: "example.org", on: true }]);
});

it("finds notes and files on the person's own server, below the rest", async () => {
  const base = web.getMockImplementation() as (op: string, a: PpWebArgs) => Promise<unknown>;
  web.mockImplementation(async (op: string, a: PpWebArgs = {}) => (op === "keep" ? [{ kind: "file", title: "Exact plans.pdf", where: "My files / House", url: "https://home.example/files/f/1" }] : base(op, a)));
  useWebStore.setState((s) => ({ state: { ...s.state!, server: "https://home.example" } }));
  render(<Box />);
  await userEvent.type(box(), "exact");
  await waitFor(() => expect(rows().at(-1)).toMatch(/^Exact plans.pdf/));
  expect(asked("keep").at(-1)).toEqual({ call: { kind: "find", text: "exact" } });
  fireEvent.click(screen.getAllByRole("option").at(-1)!);
  expect(asked("go").at(-1)).toMatchObject({ text: "https://home.example/files/f/1" });
  // An address is nobody's business.
  web.mockClear();
  fireEvent.change(box(), { target: { value: "example.org" } });
  await new Promise((r) => setTimeout(r, 300));
  expect(asked("keep")).toEqual([]);
});

it("copies the page's address without what only says who shared it", () => {
  const url = "https://shop.example/kettle?utm_source=mail";
  const tabs = [{ id: 1, url, title: "", copy: "https://shop.example/kettle" }];
  useWebStore.setState({ state: { tabs, active: 1, server: null } as unknown as PpWebState });
  render(<Box start={url} />);
  const setData = vi.fn();
  // A part of it is copied as it stands.
  box().setSelectionRange(0, 5);
  fireEvent.copy(box(), { clipboardData: { setData } });
  expect(setData).not.toHaveBeenCalled();
  box().setSelectionRange(0, url.length);
  fireEvent.copy(box(), { clipboardData: { setData } });
  expect(setData).toHaveBeenCalledWith("text/plain", "https://shop.example/kettle");
});
