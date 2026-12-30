// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { type Bell, type BellLine } from "@/api/bell";
import { apiClient } from "@/api/client";
import { BELL_KEY } from "@/hooks/useBell";

import { AppsSheet } from "./AppsSheet";
import { useFrame } from "./dockState";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const line = (id: string, unread = true): BellLine => ({
  id, keys: [id], app: "tasks", kind: "item_reminder", title: id, body: "", url: null, at: new Date().toISOString(), unread, count: 1, also: [], actor: null, buttons: [], rank: null, level: null, about: null, anchor: null, call: null, tags: [], quiet: false,
});

let root: Root;
let box: HTMLElement;
beforeEach(() => {
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined })) as unknown as typeof window.matchMedia;
  // The rest of the sheet asks the server for its numbers: not here.
  vi.spyOn(apiClient, "get").mockReturnValue(new Promise(() => undefined));
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  act(() => useFrame.setState({ panel: null }));
  vi.restoreAllMocks();
});

const show = async (...lines: BellLine[]) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData<Bell>(BELL_KEY, { lines, unread: lines.filter((l) => l.unread).length });
  act(() => useFrame.setState({ panel: "apps" }));
  await act(async () => root.render(<QueryClientProvider client={qc}><MemoryRouter><AppsSheet /></MemoryRouter></QueryClientProvider>));
};
const news = () => document.querySelector('[aria-label="What\'s new"]:not(button)');
const buttons = () => [...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim());
const more = () => buttons().filter((b) => b?.endsWith(" more"));

test("everything that isn't shown is counted, read or not", async () => {
  await show(line("Bins"), line("Dentist"), line("Rent"), line("Plants"), line("old", false));
  expect(["Bins", "Dentist", "Rent", "Plants"].map((t) => news()!.textContent!.includes(t))).toEqual([true, true, true, false]);
  expect(more()).toEqual(["2 more"]);
});

test("one new thing and older ones: the button says how many, and no word stands alone", async () => {
  await show(line("a"), line("old", false), line("older", false));
  expect(more()).toEqual(["2 more"]);
  expect(news()!.textContent).not.toContain("Earlier");
});

test("nothing left out: no button for it, and the bell still opens the list", async () => {
  await show(line("a"));
  expect(more()).toEqual([]);
  expect(buttons()).toContain("What's new");
});

test("the apps are in the order of the alphabet, by the name you see", async () => {
  await show();
  const names = [...document.querySelectorAll(".apps-one > span:last-child")].map((s) => s.textContent!);
  expect(names.length).toBeGreaterThan(10);
  expect(names).toEqual([...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
});

test("nothing new: no list, no heading, only the bell", async () => {
  await show(line("old", false));
  expect(news()).toBeNull();
  expect(buttons()).toContain("What's new");
});
