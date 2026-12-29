// @vitest-environment jsdom
// What a person does is on the device before anything is sent, and meets a
// file that moved on without losing either side.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { ItemDoc } from "./api";
import type { KeptOp } from "./jsonpatch";

const api = vi.hoisted(() => ({ savePatch: vi.fn(), save: vi.fn(), get: vi.fn(), revision: vi.fn(), action: vi.fn() }));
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
