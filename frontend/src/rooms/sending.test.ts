import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let answer: (body: { body: string; client_id: string; attachment_ids: string[] }) => Promise<unknown>;
vi.mock("@/api/rooms", () => ({
  roomsApi: {
    send: vi.fn((_room: string, body: { body: string; client_id: string; attachment_ids: string[] }) => {
      calls.push(body.body);
      return answer(body);
    }),
  },
}));
vi.mock("@/store/toastStore", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { toast } from "@/store/toastStore";

import { discardPending, sendMessage, sendWaiting } from "./actions";
import { useRoomsStore } from "./store";

const qc = { setQueryData: vi.fn(), getQueryData: vi.fn() } as never;
let seq = 0;
const ok = async (b: { body: string; client_id: string }) => ({ id: `m-${++seq}`, seq, room_id: "r1", author_id: "me", kind: "user", body: b.body, client_id: b.client_id, meta: {}, attachments: [], reactions: [], mentions: [], created_at: new Date().toISOString() });
const say = (body: string) => sendMessage(qc, "r1", { body, reply_to_id: null, attachments: [] });
const waiting = () => (useRoomsStore.getState().pending.r1 ?? []).map((p) => [p.body, p.status]);

beforeEach(() => {
  vi.useFakeTimers();
  calls.length = 0;
  answer = ok;
  useRoomsStore.setState({ pending: {}, windows: { r1: { messages: [], hasMoreBefore: false, hasMoreAfter: false, version: 1 } } });
});
afterEach(() => vi.useRealTimers());

describe("sending", () => {
  it("is on screen at once and goes one at a time, in order", async () => {
    let let1: (v: unknown) => void = () => undefined;
    answer = (b) => (b.body === "one" ? new Promise((r) => (let1 = () => void ok(b).then(r))) : ok(b));
    const a = say("one");
    void say("two");
    void say("three");
    expect(waiting().map((x) => x[0])).toEqual(["one", "two", "three"]);
    expect(calls).toEqual(["one"]);
    let1(null);
    await a;
    expect(calls).toEqual(["one", "two", "three"]);
    expect(waiting()).toEqual([]);
    expect(useRoomsStore.getState().windows.r1.messages.map((m) => m.body)).toEqual(["one", "two", "three"]);
  });

  it("waits without reception, all of it, and goes out by itself in order", async () => {
    answer = () => Promise.reject(new Error("Network Error"));
    await Promise.all([say("one"), say("two")]);
    expect(calls).toEqual(["one"]); // no point trying the second
    expect(waiting()).toEqual([["one", "failed"], ["two", "failed"]]);
    expect(toast.error).not.toHaveBeenCalled();
    answer = ok;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toEqual(["one", "one", "two"]);
    expect(waiting()).toEqual([]);
  });

  it("a no from the server is said, isn't tried again, and holds nothing up", async () => {
    answer = (b) => (b.body === "one" ? Promise.reject({ response: { status: 403, data: { detail: "No" } } }) : ok(b));
    await Promise.all([say("one"), say("two")]);
    expect(waiting()).toEqual([["one", "failed"]]);
    expect(toast.error).toHaveBeenCalledTimes(1);
    sendWaiting(qc);
    expect(calls).toEqual(["one", "two"]);
  });

  it("a picture still going up is shown now and sent when it's there", async () => {
    let up: (v: never[]) => void = () => undefined;
    const ready = new Promise<never[]>((r) => (up = r));
    const p = sendMessage(qc, "r1", { body: "look", reply_to_id: null, attachments: [], uploading: { files: [{ name: "a.jpg", mime: "image/jpeg", size: 1, url: "blob:x" }], ready: () => ready } });
    void say("after it");
    expect(waiting().map((x) => x[0])).toEqual(["look", "after it"]);
    expect(calls).toEqual([]);
    up([{ id: "att" } as never]);
    await p;
    expect(calls).toEqual(["look", "after it"]);
  });

  it("taken back while it waits, it never goes", async () => {
    answer = () => Promise.reject(new Error("Network Error"));
    await say("oops");
    discardPending(useRoomsStore.getState().pending.r1[0]);
    answer = ok;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(calls).toEqual(["oops"]);
  });
});
