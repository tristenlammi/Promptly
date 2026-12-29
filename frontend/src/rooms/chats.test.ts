import { describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({ API_BASE_URL: "", apiClient: {} }));

import type { Bootstrap, Room, Space } from "@/api/rooms";

import { totals } from "./cache";
import { allChats, chatList, chatOf, groupLineWords, previewWords, saidWords } from "./chats";

const room = (id: string, over: Partial<Room> = {}): Room => ({ id, space_id: null, kind: "dm", name: "", topic: null, position: 0, last_seq: 1, last_message_at: "2026-12-01T10:00:00Z", last_read_seq: 1, unread: 0, mentions: 0, notify: null, members: ["me", "ann"], ...over });
const group = (id: string, rooms: Room[], over: Partial<Space> = {}): Space => ({ id, name: id, emoji: null, color: null, role: "member", notify: "all", member_ids: ["me", "ann", "dad"], main_room_id: rooms[0].id, rooms: rooms.map((r) => ({ ...r, space_id: id, kind: "text" as const, members: undefined })), ...over });
const boot = (spaces: Space[], dms: Room[]): Bootstrap => ({
  me: { id: "me", username: "sam", avatar_url: null, color: null },
  spaces,
  dms,
  users: {
    me: { id: "me", username: "sam", avatar_url: null, color: null },
    ann: { id: "ann", username: "ann.l", avatar_url: null, color: null },
    dad: { id: "dad", username: "peter", name: "Dad Lammers", short: "Dad", avatar_url: null, color: null },
  },
});

describe("the one list", () => {
  it("has people and groups together, newest first, those kept at the top apart", () => {
    const b = boot(
      [group("Family", [room("fam", { last_message_at: "2026-12-01T09:00:00Z", pinned_at: "2026-11-01T00:00:00Z" }), room("hol", { name: "Holidays", last_message_at: "2026-12-05T09:00:00Z" })]), group("Crew", [room("crew", { last_message_at: "2026-12-02T09:00:00Z" })])],
      [room("ann-dm", { last_message_at: "2026-12-03T09:00:00Z" }), room("empty", { last_seq: 0, last_message_at: null }), room("away", { hidden: true })],
    );
    expect(chatList(b)).toMatchObject({ pinned: [{ id: "fam", title: "Family", at: "2026-12-05T09:00:00Z", last: { id: "hol" } }], rest: [{ id: "ann-dm", title: "ann.l" }, { id: "crew" }] });
    // The one that's open is there whatever it is.
    expect(chatList(b, "empty").rest.map((c) => c.id)).toContain("empty");
    expect(chatOf(b, "hol")?.id).toBe("fam");
    expect(allChats(undefined)).toEqual([]);
  });

  it("counts a topic with its group, what's muted apart, and agrees with the badge", () => {
    const b = boot([group("Family", [room("fam", { unread: 2 }), room("hol", { unread: 3 }), room("school", { unread: 4, notify: "none" })]), group("Crew", [room("crew", { unread: 5 })], { notify: "none" })], [room("d", { unread: 1 })]);
    const [fam, crew, d] = ["fam", "crew", "d"].map((id) => chatOf(b, id)!);
    expect([fam.unread, fam.quiet, fam.muted]).toEqual([5, 4, false]);
    expect([crew.unread, crew.quiet, crew.muted]).toEqual([0, 5, true]);
    expect(allChats(b).reduce((n, c) => n + c.unread, 0)).toBe(totals(b).total);
    expect(d.unread).toBe(1);
  });

  it("says who and what in the names you use", () => {
    const b = boot([group("Family", [room("fam", { preview: { author_id: "dad", kind: "user", body: "", what: { type: "photo", count: 3 } } })])], [room("d", { preview: { author_id: "me", kind: "user", body: "**On** my way" } }), room("e", { preview: { author_id: "ann", kind: "user", body: "Ok" } })]);
    expect(previewWords(b, chatOf(b, "fam")!)).toEqual({ topic: null, who: "Dad", text: "3 photos" });
    expect(previewWords(b, chatOf(b, "d")!)).toEqual({ topic: null, who: "You", text: "On my way" });
    expect(previewWords(b, chatOf(b, "e")!)).toEqual({ topic: null, who: null, text: "Ok" });
    expect(groupLineWords(b, { body: "ann.l added peter and sam", meta: { who: { act: "added", by: "ann", people: ["dad", "me"], text: "" } } })).toBe("ann.l added Dad and you");
    expect(saidWords({ body: "", deleted: false, what: { type: "video", count: 1 } })).toBe("A video");
    expect(saidWords({ body: "gone", deleted: true })).toBe("Message taken back");
  });
  it("says a call from your own side", () => {
    const rang = (by: string, missed: string[]) => ({ author_id: null, kind: "system" as const, body: "Missed video call", meta: { call: { id: "c", media: "video", outcome: "missed", seconds: 0, started_by: by, joined: [by], missed, declined: [] } } });
    const said = (by: string, missed: string[]) => {
      const b = boot([], [room("d", { preview: rang(by, missed) })]);
      return previewWords(b, chatOf(b, "d")!)?.text;
    };
    expect(said("me", ["ann"])).toBe("No answer");
    expect(said("ann", ["me"])).toBe("Missed video call");
  });
});
