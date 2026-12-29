// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { bellApi, type Bell, type BellLine } from "@/api/bell";
import { BELL_KEY, isAt, needsYou } from "@/hooks/useBell";
import { useToastStore } from "@/store/toastStore";

import { NewsDialog, when } from "./News";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const line = (id: string, more: Partial<BellLine> = {}): BellLine => ({
  id, keys: [id], app: "tasks", kind: "item_reminder", title: id, body: "", url: null, at: new Date().toISOString(), unread: true, count: 1, also: [], actor: null, buttons: [], rank: null, level: null, about: null, anchor: null, call: null, tags: [], quiet: false, ...more,
});
const of = (...lines: BellLine[]): Bell => ({ lines, unread: lines.filter((l) => l.unread).length });

let root: Root;
let box: HTMLElement;
let qc: QueryClient;
const show = async (bell: Bell) => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(BELL_KEY, bell);
  await act(async () =>
    root.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <NewsDialog open onClose={() => undefined} />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
};
/** The list draws itself again a moment after it changed. */
const press = (name: string) =>
  act(async () => {
    button(name).click();
    await new Promise((r) => setTimeout(r, 20));
  });
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)!;

beforeEach(() => {
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.restoreAllMocks();
  useToastStore.getState().clear();
});

test("today's, then what came before; a button does its thing and the line goes", async () => {
  const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const water = line("water", { title: "Water the plants", buttons: [{ do: "task_done", title: "Done" }, { do: "task_snooze", title: "Later" }] });
  await show(of(water, line("old", { title: "Backup failed", at: old })));
  expect([...document.querySelectorAll("section h3")].map((h) => h.textContent)).toEqual(["Today", "Earlier"]);
  const send = vi.spyOn(bellApi, "do").mockResolvedValue({ ...of(line("old", { title: "Backup failed", at: old })), said: "Done" });
  await press("Done: Water the plants");
  expect(send).toHaveBeenCalledWith("water", "task_done");
  expect(document.body.textContent).not.toContain("Water the plants");
});

test("a button that didn't work puts the line back", async () => {
  await show(of(line("join", { title: "Family", buttons: [{ do: "porch_join", title: "Join" }] })));
  vi.spyOn(bellApi, "do").mockRejectedValue(new Error("no"));
  await press("Join: Family");
  expect(document.body.textContent).toContain("Family");
  expect(useToastStore.getState().toasts[0].type).toBe("error");
});

test("all of it read, and put back", async () => {
  await show(of(line("a"), line("b")));
  const undo = [{ key: "a", upto: null }];
  vi.spyOn(bellApi, "read").mockResolvedValue({ ...of(line("a", { unread: false }), line("b", { unread: false })), undo });
  const back = vi.spyOn(bellApi, "unread").mockResolvedValue(of(line("a"), line("b", { unread: false })));
  await press("Mark all as read");
  expect(qc.getQueryData<Bell>(BELL_KEY)!.unread).toBe(0);
  await act(async () => useToastStore.getState().toasts[0].action!.onClick());
  expect(back).toHaveBeenCalledWith(undo);
  expect(qc.getQueryData<Bell>(BELL_KEY)!.unread).toBe(1);
});

test("the board shows what waits, soonest first, without what the brief says", () => {
  const lines = [line("news"), line("dm", { rank: 50 }), line("bill", { rank: 2, about: "bill:Power" }), line("dose", { rank: 0, about: "meds" })];
  expect(needsYou(lines, ["bill:Power"]).map((l) => l.id)).toEqual(["dose", "dm"]);
});

test("a line is read by going where it leads", () => {
  expect(isAt("/mail?open=a/b", { pathname: "/mail", search: "?open=a%2Fb&x=1" })).toBe(true);
  expect(isAt("/mail?open=a/b", { pathname: "/mail", search: "" })).toBe(false);
  expect(isAt("/porch/p/1", { pathname: "/porch/p/1/", search: "" })).toBe(true);
  expect(isAt(null, { pathname: "/", search: "" })).toBe(false);
});

test("when: the time today, the day before that, nothing for what is there all day", () => {
  const now = new Date();
  const days = (n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n, 12).toISOString();
  expect(when(line("x", { at: days(1) }))).toBe("Yesterday");
  expect(when(line("x", { quiet: true, kind: "bill" }))).toBe("");
  expect(when(line("x", { at: days(0) }))).toMatch(/12/);
});
