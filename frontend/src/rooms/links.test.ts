import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Message } from "@/api/rooms";

import { linkExpiry, linkFailed, refreshLinks, staleLinkSeqs } from "./cache";
import { viewUrl } from "./components/Attachments";
import { useRoomsStore } from "./store";

const messages = vi.fn();
vi.mock("@/api/rooms", async (orig) => {
  const real = await orig<typeof import("@/api/rooms")>();
  return { ...real, roomsApi: { ...real.roomsApi, messages: (...a: unknown[]) => messages(...a) } };
});

const HOUR = 3600_000;
const link = (id: string, expMs: number) => `/api/rooms/attachments/${id}?exp=${Math.floor(expMs / 1000)}&sig=abc`;

function msg(seq: number, expMs: number | null): Message {
  return {
    id: `m${seq}`,
    room_id: "r1",
    seq,
    body: "",
    meta: null,
    attachments: expMs === null ? [] : [{ id: `a${seq}`, filename: "p.jpg", mime: "image/jpeg", size: 1, width: 1, height: 1, url: link(`a${seq}`, expMs), thumb_url: null, animated: false }],
  } as unknown as Message;
}

describe("picture links in a tab left open", () => {
  beforeEach(() => {
    messages.mockReset();
    useRoomsStore.getState().setWindow("r1", { messages: [msg(1, Date.now() - HOUR), msg(2, null), msg(3, Date.now() + 5 * HOUR)], hasMoreBefore: false, hasMoreAfter: false });
  });

  it("reads when a link runs out", () => {
    expect(linkExpiry("/x?exp=1700000000&sig=a")).toBe(1700000000000);
    expect(linkExpiry("/x")).toBeNull();
    expect(linkExpiry(null)).toBeNull();
  });

  it("finds the messages whose links have run out, or are about to", () => {
    expect(staleLinkSeqs("r1", 30 * 60_000)).toEqual([1]);
    expect(staleLinkSeqs("r1", 6 * HOUR)).toEqual([1, 3]);
  });

  it("gets fresh links and changes nothing else", async () => {
    const fresh = msg(1, Date.now() + 12 * HOUR);
    messages.mockResolvedValue({ messages: [{ ...fresh, body: "edited elsewhere" }], has_more_before: false, has_more_after: false });
    await refreshLinks("r1");
    expect(messages).toHaveBeenCalledTimes(1);
    const w = useRoomsStore.getState().windows.r1;
    expect(w.messages.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(w.messages[0].attachments[0].url).toBe(fresh.attachments[0].url);
    expect(w.messages[0].body).toBe("");
    expect(staleLinkSeqs("r1", 30 * 60_000)).toEqual([]);
  });

  it("asks for nothing when every link is good", async () => {
    useRoomsStore.getState().setWindow("r1", { messages: [msg(3, Date.now() + 5 * HOUR)], hasMoreBefore: false, hasMoreAfter: false });
    await refreshLinks("r1");
    expect(messages).not.toHaveBeenCalled();
  });

  it("a picture that fails on a run-out link is fetched again; any other failure isn't", () => {
    messages.mockResolvedValue({ messages: [], has_more_before: false, has_more_after: false });
    const w = useRoomsStore.getState().windows.r1;
    expect(linkFailed(w.messages[0].attachments[0].url)).toBe(true);
    expect(linkFailed(w.messages[2].attachments[0].url)).toBe(false);
  });
});

describe("the picture shown full size", () => {
  it("is the original when every browser can draw it", () => {
    expect(viewUrl({ mime: "image/jpeg", url: "/o", thumb_url: "/t" })).toBe("/o");
    expect(viewUrl({ mime: "image/gif", url: "/o", thumb_url: "/t" })).toBe("/o");
  });

  it("is the server's copy for a phone's HEIC", () => {
    expect(viewUrl({ mime: "image/heic", url: "/o", thumb_url: "/t" })).toBe("/t");
    expect(viewUrl({ mime: "image/heic", url: "/o", thumb_url: null })).toBe("/o");
  });
});
