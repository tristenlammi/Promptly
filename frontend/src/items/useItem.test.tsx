// @vitest-environment jsdom
// What a person does is on the device before anything is sent, and meets a
// file that moved on without losing either side.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { ItemDoc } from "./api";
import type { KeptOp } from "./jsonpatch";

const api = vi.hoisted(() => ({ savePatch: vi.fn(), save: vi.fn(), get: vi.fn(), revision: vi.fn(), action: vi.fn(), older: vi.fn() }));
const store = vi.hoisted(() => ({ getOutbox: vi.fn(), putOutbox: vi.fn(), clearOutbox: vi.fn(), putDoc: vi.fn(), getDoc: vi.fn() }));
vi.mock("./api", () => ({ itemsApi: api }));
vi.mock("./offlineStore", () => ({ offlineStore: store }));

import { useItem, type ItemHandle } from "./useItem";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface List { things: { id: string; n: number }[] }
let item: ItemHandle<List>;
let root: Root;
const doc = (things: List["things"]) => ({ file_id: "f1", access: "edit", data: { things }, revision: 1 }) as unknown as ItemDoc<List>;

function Page({ of }: { of: ItemDoc<List> }) {
  item = useItem(of);
  return null;
}
async function open(of = doc([{ id: "a", n: 1 }])) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => {
    root.render(<QueryClientProvider client={new QueryClient()}><Page of={of} /></QueryClientProvider>);
  });
}
const noAnswer = Object.assign(new Error("Network Error"), { isAxiosError: true });

beforeEach(() => {
  vi.useFakeTimers();
  for (const f of [...Object.values(api), ...Object.values(store)]) f.mockReset().mockResolvedValue(undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

test("a change is kept on the device at once, before it is sent", async () => {
  api.savePatch.mockRejectedValue(noAnswer);
  await open();
  await act(async () => item.update((d) => void (d.things[0].n = 2)));
  expect(store.putOutbox).toHaveBeenCalledTimes(1);
  expect(store.putOutbox.mock.calls[0][2].ops).toEqual([{ op: "replace", path: "/things/@a/n", value: 2 }]);
  expect(api.savePatch).not.toHaveBeenCalled();
  await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
  expect(item.status).toBe("offline");
  expect(item.data.things[0].n).toBe(2);
});

test("what an earlier visit left is read before anything is written over it", async () => {
  let read: (box: { ops: KeptOp[] }) => void = () => {};
  store.getOutbox.mockReturnValue(new Promise((r) => (read = r)));
  api.savePatch.mockRejectedValue(noAnswer);
  await open(doc([{ id: "new", n: 0 }, { id: "a", n: 1 }]));
  await act(async () => item.update((d) => void d.things.push({ id: "b", n: 5 })));
  expect(store.putOutbox).not.toHaveBeenCalled();
  await act(async () => read({ ops: [{ op: "replace", path: "/things/@a/n", value: 9 }] }));
  expect(item.data.things).toEqual([{ id: "new", n: 0 }, { id: "a", n: 9 }, { id: "b", n: 5 }]);
  expect(store.putOutbox.mock.lastCall![2].ops).toHaveLength(2);
});

test("a change made on another device meanwhile stays, and undo takes back only one's own", async () => {
  await open();
  api.savePatch.mockRejectedValueOnce(
    Object.assign(new Error("conflict"), { isAxiosError: true, response: { status: 409, data: { data: { things: [{ id: "z", n: 7 }, { id: "a", n: 1 }] }, revision: 5 } } }),
  );
  api.savePatch.mockResolvedValue({ fix: [], revision: 6 });
  await act(async () => item.update((d) => void (d.things.find((x) => x.id === "a")!.n = 2)));
  await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
  expect(item.data.things).toEqual([{ id: "z", n: 7 }, { id: "a", n: 2 }]);
  expect(item.status).toBe("saved");
  expect(store.clearOutbox).toHaveBeenCalled();
  await act(async () => item.undo());
  expect(item.data.things).toEqual([{ id: "z", n: 7 }, { id: "a", n: 1 }]);
});

/* ------------------------------------------------- one save at a time ---- */

const conflict = (data: unknown, revision: number, more = {}) => Object.assign(new Error("conflict"), { isAxiosError: true, response: { status: 409, data: { data, revision, ...more } } });
const later = async (ms = 1000) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
function gate<R>() {
  let give: (r: R) => void = () => {};
  const answer = new Promise<R>((r) => (give = r));
  return { answer, give };
}

test("a save without an answer is sent again as the same save, and counts once", async () => {
  await open();
  api.savePatch.mockRejectedValueOnce(noAnswer).mockResolvedValue({ had: true, revision: 2, data: { things: [{ id: "a", n: 2 }] } });
  await act(async () => item.update((d) => void (d.things[0].n += 1)));
  await later();
  expect(item.status).toBe("offline");
  // Something else meanwhile isn't mixed into it.
  await act(async () => item.update((d) => void d.things.push({ id: "b", n: 1 })));
  api.savePatch.mockClear();
  await later(3000);
  const [first, second] = api.savePatch.mock.calls;
  expect(first[1]).toEqual([{ op: "replace", path: "/things/0/n", value: 2 }]);
  expect(second[1]).toEqual([{ op: "add", path: "/things/-", value: { id: "b", n: 1 } }]);
  expect(second[2]).toBe(2);
  expect(second[3]).not.toBe(first[3]);
  expect(item.data.things[0].n).toBe(2);
});

test("the page and the box don't meet: a save waits for what the server is doing", async () => {
  await open();
  const doing = gate<unknown>();
  api.savePatch.mockResolvedValue({ fix: [], revision: 3 });
  let did: Promise<unknown> = Promise.resolve();
  await act(async () => void (did = item.send(() => doing.answer as Promise<{ data: List; revision: number }>)));
  await act(async () => item.update((d) => void (d.things[0].n = 5)));
  await later();
  expect(item.data.things[0].n).toBe(5);
  expect(api.savePatch).not.toHaveBeenCalled();
  await act(async () => {
    doing.give({ data: { things: [{ id: "a", n: 1 }, { id: "box", n: 1 }] }, revision: 2 });
    await did;
  });
  await later();
  expect(api.savePatch.mock.calls.map((c) => c[2])).toEqual([2]);
  expect(item.data.things).toEqual([{ id: "a", n: 5 }, { id: "box", n: 1 }]);
  expect(item.status).toBe("saved");
});

test("an answer that comes late never takes the page back", async () => {
  await open();
  const saving = gate<unknown>();
  api.savePatch.mockReturnValue(saving.answer);
  await act(async () => item.update((d) => void (d.things[0].n += 1)));
  await later();
  // The assistant changed it after our save landed, and its word is here first.
  await act(async () => item.accept({ data: { things: [{ id: "a", n: 2 }, { id: "ask", n: 1 }] }, revision: 3 }));
  expect(item.data.things[0].n).toBe(2);
  await act(async () => saving.give({ fix: [], revision: 2 }));
  expect(item.revision).toBe(3);
  expect(item.data.things).toEqual([{ id: "a", n: 2 }, { id: "ask", n: 1 }]);
  await act(async () => item.accept({ data: { things: [] }, revision: 2 }));
  expect(item.data.things).toHaveLength(2);
  expect(api.savePatch).toHaveBeenCalledTimes(1);
});

/* ------------------------------------------------------ years of days ---- */

interface Diary { days: Record<string, { n: number }> }
const years = (over: Partial<ItemDoc<Diary>> = {}) => ({ file_id: "f1", access: "edit", data: { days: { "2026-12-01": { n: 1 } } }, revision: 1, older: { "2026-01": ["one", 2], "2026-02": ["two", 1] }, ...over }) as unknown as ItemDoc<List>;
const diary = () => (item as unknown as ItemHandle<Diary>);
const JAN = { "2026-01-05": { n: 5 }, "2026-01-06": { n: 6 } };

test("a day from long ago is fetched before it's changed, and never written over", async () => {
  await open(years());
  api.older.mockResolvedValue({ revision: 1, months: { "2026-01": { id: "one", days: JAN } } });
  api.savePatch.mockResolvedValue({ fix: [], revision: 2, older: { "2026-01": ["one2", 2], "2026-02": ["two", 1] } });
  expect(diary().has("2026-01-05")).toBe(false);
  await act(async () => diary().update((d) => void (d.days["2026-01-05"] = { n: (d.days["2026-01-05"]?.n ?? 0) + 1 })));
  await later();
  expect(api.older.mock.calls).toEqual([["f1", ["2026-01"]]]);
  expect(api.savePatch.mock.calls[0][1]).toEqual([{ op: "replace", path: "/days/2026-01-05/n", value: 6 }]);
  expect(diary().data.days["2026-01-05"].n).toBe(6);
  expect(diary().apart["2026-01"][0]).toBe("one2");
  expect(diary().has("2026-02-01")).toBe(false);
  // It changed elsewhere: only that month is fetched, and ours goes on top.
  api.older.mockClear().mockResolvedValue({ revision: 5, months: { "2026-01": { id: "one5", days: { "2026-01-06": { n: 60 } } } } });
  api.savePatch.mockRejectedValueOnce(conflict({ days: { "2026-12-01": { n: 9 } } }, 5, { older: { "2026-01": ["one5", 1], "2026-02": ["two5", 1] } })).mockResolvedValue({ fix: [], revision: 6, older: { "2026-01": ["one6", 1], "2026-02": ["two5", 1] } });
  await act(async () => diary().update((d) => void (d.days["2026-01-06"].n += 1)));
  await later();
  expect(api.older.mock.calls).toEqual([["f1", ["2026-01"]]]);
  expect(diary().data.days).toEqual({ "2026-01-06": { n: 61 }, "2026-12-01": { n: 9 } });
  expect(api.save).not.toHaveBeenCalled();
});

test("a month that became an old one meanwhile stays here", async () => {
  await open(years());
  api.savePatch.mockResolvedValue({ fix: [], revision: 2, older: { "2026-01": ["one", 2], "2026-02": ["two", 1], "2026-12": ["dec", 1] } });
  await act(async () => diary().update((d) => void (d.days["2026-12-01"].n = 2)));
  await later();
  expect(diary().has("2026-12-01")).toBe(true);
  api.older.mockResolvedValue({ revision: 3, months: { "2026-12": { id: "dec3", days: { "2026-12-01": { n: 3 } } } } });
  await act(async () => diary().accept({ data: { days: {} }, revision: 3, older: { "2026-01": ["one", 2], "2026-02": ["two", 1], "2026-12": ["dec3", 1] } }));
  expect(diary().data.days).toEqual({ "2026-12-01": { n: 3 } });
});

test("a change to an old day that was never sent waits on the device for its month", async () => {
  store.getOutbox.mockResolvedValue({ ops: [{ op: "replace", path: "/days/2026-01-05/n", value: 50 }] });
  api.older.mockRejectedValueOnce(noAnswer).mockResolvedValue({ revision: 1, months: { "2026-01": { id: "one", days: JAN } } });
  api.savePatch.mockResolvedValue({ fix: [], revision: 2, older: {} });
  api.revision.mockResolvedValue(1);
  await open(years());
  expect(store.clearOutbox).not.toHaveBeenCalled();
  expect(store.putOutbox).not.toHaveBeenCalled();
  await later(9000);
  expect(diary().data.days["2026-01-05"].n).toBe(50);
  expect(api.savePatch.mock.calls[0][1]).toEqual([{ op: "replace", path: "/days/2026-01-05/n", value: 50 }]);
});

test("a save that landed while the app was closing isn't put on top of what came after", async () => {
  store.getOutbox.mockResolvedValue({ save_id: "s9", ops: [{ op: "add", path: "/things/-", value: { id: "b", n: 0 } }], more: [{ op: "replace", path: "/things/@a/n", value: 3 }] });
  const now = [{ id: "a", n: 1 }, { id: "b", n: 7 }]; // ticked on the board since
  api.savePatch.mockResolvedValueOnce({ had: true, revision: 1, data: { things: now } }).mockResolvedValue({ fix: [], revision: 2 });
  await open(doc(now));
  await later(3000);
  expect(api.savePatch.mock.calls.map((c) => [c[1], c[3] === "s9"])).toEqual([
    [[{ op: "replace", path: "/things/1/n", value: 0 }], true],
    [[{ op: "replace", path: "/things/0/n", value: 3 }], false],
  ]);
  expect(item.data.things).toEqual([{ id: "a", n: 3 }, { id: "b", n: 7 }]);
});

test("what is kept on the device goes by the name it is sent under", async () => {
  await open();
  const saving = gate<unknown>();
  api.savePatch.mockReturnValue(saving.answer);
  await act(async () => item.update((d) => void (d.things[0].n = 2)));
  await later();
  await act(async () => item.update((d) => void (d.things[0].n = 3)));
  await later(300);
  const box = store.putOutbox.mock.lastCall![2];
  expect(box.save_id).toBe(api.savePatch.mock.calls[0][3]);
  expect(box.ops).toEqual([{ op: "replace", path: "/things/@a/n", value: 2 }]);
  expect(box.more).toEqual([{ op: "replace", path: "/things/@a/n", value: 3 }]);
});
