import { describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({ API_BASE_URL: "", apiClient: {} }));

import type { Bootstrap, Room, Space } from "@/api/rooms";

import { totals } from "./cache";
import { allChats, chatList, chatOf, groupLineWords, hasPlaces, isOpen, mainRoom, topicsOf } from "./chats";
import { movePlace, talkingWords } from "./places";

const room = (id: string, kind: Room["kind"], over: Partial<Room> = {}): Room => ({ id, space_id: "crew", kind, name: id, topic: null, position: 0, last_seq: 0, last_message_at: null, last_read_seq: 0, unread: 0, mentions: 0, notify: null, ...over });
const crew = (rooms: Room[]): Space => ({ id: "crew", name: "Climbing crew", emoji: null, color: null, role: "owner", notify: "all", member_ids: ["me"], main_room_id: "chat", rooms });
const boot = (s: Space, on: boolean): Bootstrap => ({ me: { id: "me", username: "sam", avatar_url: null, color: null }, spaces: [s], dms: [], users: {}, voice_available: on });

describe("a group's places", () => {
  const rooms = [room("lounge", "voice"), room("chat", "text"), room("trips", "text", { position: 1 })];

  it("has voice rooms beside its topics, never among its chats", () => {
    const b = boot(crew(rooms), true);
    const c = chatOf(b, "lounge")!;
    expect([c.id, c.topics.map((r) => r.id), c.voice.map((r) => r.id)]).toEqual(["chat", ["trips"], ["lounge"]]);
    expect(isOpen(c, "lounge")).toBe(true);
    expect(chatList(b).rest).toHaveLength(1);
    expect(allChats(b).map((x) => x.room.kind)).toEqual(["text"]);
    expect(totals(b).total).toBe(0);
    // Even as the only other thing in it, it isn't the chat itself.
    expect(mainRoom({ ...crew(rooms), main_room_id: null })?.id).toBe("chat");
    expect(topicsOf(crew(rooms)).map((r) => r.id)).toEqual(["trips"]);
  });

  it("shows none while calls are off for you, and a small group stays as it was", () => {
    const only = [room("chat", "text"), room("lounge", "voice")];
    expect(hasPlaces(chatOf(boot(crew(only), true), "chat"))).toBe(true);
    expect(hasPlaces(chatOf(boot(crew(only), false), "chat"))).toBe(false);
    expect(hasPlaces(chatOf(boot(crew([only[0]]), true), "chat"))).toBe(false);
    expect(hasPlaces(null)).toBe(false);
  });

  it("moves one up or down, also when two had the same number", () => {
    const three = [{ id: "a", position: 9 }, { id: "b", position: 9 }, { id: "c", position: 12 }];
    const after = (moves: { id: string; position: number }[]) => three.map((r) => ({ ...r, ...moves.find((m) => m.id === r.id) })).sort((x, y) => x.position - y.position).map((r) => r.id);
    expect(after(movePlace(three, "b", -1))).toEqual(["b", "a", "c"]);
    expect(after(movePlace(three, "b", 1))).toEqual(["a", "c", "b"]);
    expect(movePlace(three, "a", -1)).toEqual([]);
    expect(movePlace(three, "c", 1)).toEqual([]);
    expect(movePlace(three, "gone", 1)).toEqual([]);
    expect(movePlace([{ id: "a", position: 1 }, { id: "b", position: 2 }], "b", -1)).toEqual([{ id: "b", position: 1 }, { id: "a", position: 2 }]);
  });

  it("says who's talking where", () => {
    const v = [{ id: "l", name: "Lounge" }, { id: "g", name: "Games" }];
    expect(talkingWords(v, { l: [1], g: [1, 2, 3] })).toBe("3 in Games, 1 in Lounge");
    expect(talkingWords(v, { l: [], x: [1] })).toBeNull();
    expect(groupLineWords(undefined, { body: "ann made the voice room Den", meta: { who: { act: "voice", by: "ann", people: [], text: "Den" } } })).toBe("Someone made the voice room Den");
  });
});
