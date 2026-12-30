import { describe, expect, it } from "vitest";

import type { AppsOverview, ChatMode, OutsideCan } from "@/api/roomApps";
import type { Bootstrap, Message, Room } from "@/api/rooms";

import { totals } from "../cache";
import { chatList, chatOf, findChats } from "../chats";
import type { RoomWindow } from "../store";
import { lay } from "../together";
import { canEditIn, canUnsendIn, fileProblem, modeOf, rightsIn, waitsIn } from "./model";

const ME = "me";
const can: OutsideCan = {
  text_max: 20000, reply: true, react: true, react_count: 1, edit: true, edit_for: 900, unsend: true, unsend_for: 0, typing: true,
  photo: { types: ["image/jpeg", "image/png"], max: 25_000_000, words: true }, video: { types: ["video/mp4"], max: 25_000_000, words: true }, voice: { types: ["audio/ogg"], max: 25_000_000, words: false }, audio: null, file: { types: ["*/*"], max: 25_000_000, words: true },
};

let n = 0;
const room = (id: string, more: Partial<Room> = {}): Room => ({
  id, space_id: null, kind: "dm", name: "", topic: null, position: 0, last_seq: 5, last_message_at: `2026-12-30T10:${String(++n).padStart(2, "0")}:00Z`, last_read_seq: 5, unread: 0, mentions: 0, notify: null, members: [ME, `p-${id}`], ...more,
});
const theirs = (id: string, more: Partial<Room> = {}) => room(id, { kind: "bridge", app: "messenger", mode: "show", own_mode: null, can, ...more });

function boot(dms: Room[], modes: { rooms?: ChatMode; messenger?: ChatMode; joins?: Record<string, string>; none?: boolean } = {}): Bootstrap {
  const apps: AppsOverview = {
    apps: [{ id: "messenger", name: "Messenger", account: modes.none ? null : { name: "Eden", state: "on", mode: modes.messenger ?? "show", read_marks: true, connected_at: null } }],
    rooms_mode: modes.rooms ?? "show", grouped: false, joins: modes.joins ?? {},
  };
  const users = Object.fromEntries(dms.flatMap((r) => (r.members ?? []).map((m) => [m, { id: m, username: m, name: m, short: m, avatar_url: null, color: null }])));
  return { me: users[ME], users, dms, spaces: [], apps } as unknown as Bootstrap;
}
const ids = (cs: { id: string }[]) => cs.map((c) => c.id);

describe("how loud a chat is", () => {
  it("a chat's own choice beats its app's, a hidden app hides all of it", () => {
    const loud = theirs("a", { own_mode: "show", group: true });
    expect(modeOf(boot([loud], { messenger: "quiet" }), loud)).toBe("show");
    expect(modeOf(boot([loud], { messenger: "hide" }), loud)).toBe("hide");
  });
  it("puts nothing in Quiet by itself, a group neither", () => {
    expect(modeOf(boot([]), theirs("a"))).toBe("show");
    expect(modeOf(boot([]), theirs("a", { group: true }))).toBe("show");
    expect(modeOf(boot([], { messenger: "quiet" }), theirs("a", { group: true }))).toBe("quiet");
  });
  it("keeps one that's muted over there in the list, without alerts", () => {
    const b = boot([theirs("club", { group: true, muted: true, unread: 4 }), theirs("sam", { unread: 1 })]);
    const l = chatList(b);
    expect(ids(l.rest)).toEqual(["sam", "club"]);
    expect(l.quiet).toEqual([]);
    expect(l.rest[1]).toMatchObject({ unread: 0, quiet: 4, muted: true, level: "show" });
    expect(totals(b).total).toBe(1);
  });
  it("leaves out a chat nothing was said in, and finds it by its name", () => {
    const b = boot([theirs("sam"), theirs("new", { last_message_at: null, last_seq: 1_000_000 })]);
    expect(ids(chatList(b).rest)).toEqual(["sam"]);
    expect(ids(chatList(b, "new").rest)).toContain("new");
    expect(findChats(b, ["new"]).map((f) => f.chat.id)).toEqual(["new"]);
  });
  it("puts quiet chats apart and leaves hidden ones out", () => {
    const b = boot([room("own"), theirs("sam"), theirs("club", { group: true, own_mode: "quiet" }), theirs("gone", { own_mode: "hide" })]);
    const l = chatList(b);
    expect(ids(l.rest)).toEqual(["sam", "own"]);
    expect(ids(l.quiet)).toEqual(["club"]);
  });
  it("keeps a quiet chat that's at the top there", () => {
    const l = chatList(boot([theirs("club", { group: true, own_mode: "quiet", pinned_at: "2026-12-30T00:00:00Z" })]));
    expect(ids(l.pinned)).toEqual(["club"]);
    expect(l.quiet).toEqual([]);
  });
  it("counts nothing of what's quiet or hidden in the orange number", () => {
    const dms = [room("own", { unread: 1 }), theirs("sam", { unread: 2 }), theirs("club", { group: true, own_mode: "quiet", unread: 40 })];
    expect(totals(boot(dms)).total).toBe(3);
    expect(totals(boot(dms, { messenger: "hide" })).total).toBe(1);
    expect(totals(boot(dms, { rooms: "quiet" })).total).toBe(2);
  });
  it("shows the grey dot only for what you'd have heard of", () => {
    expect(waitsIn(boot([theirs("sam", { unread: 1 })], { messenger: "hide" }), "messenger")).toBe(true);
    expect(waitsIn(boot([theirs("club", { group: true, own_mode: "quiet", unread: 9 })], { messenger: "hide" }), "messenger")).toBe(false);
    expect(waitsIn(boot([theirs("sam", { unread: 1 })]), "messenger")).toBe(false);
  });
  it("changes nothing while no other app is connected", () => {
    const own = room("own", { notify: "none", unread: 2 });
    const b = boot([own], { none: true, rooms: "hide" });
    expect(modeOf(b, own)).toBe("show");
    const l = chatList(b);
    expect(ids(l.rest)).toEqual(["own"]);
    expect(l.quiet).toEqual([]);
  });
});

describe("what a search finds first", () => {
  const b = boot([
    theirs("club", { group: true, name: "Sunday soccer", members: [ME, "p-john", "p-ann"] }),
    theirs("john"),
    theirs("johnsons", { group: true, name: "Johnson family", members: [ME, "p-ann"] }),
    theirs("bare", { group: true, members: [ME, "p-john", "p-zed"] }),
    theirs("littlejohn"),
  ]);
  for (const [id, name] of Object.entries({ "p-john": "John Reed", "p-ann": "Ann Lee", "p-zed": "Zed", "p-littlejohn": "Will Littlejohn" })) b.users[id] = { ...b.users[ME], id, username: name, name, short: name.split(" ")[0] };
  it("the person, then a group of that name, then the middle of a name, then who is in one", () => {
    const got = findChats(b, ["john"]);
    expect(got.map((f) => f.chat.id)).toEqual(["john", "johnsons", "littlejohn", "bare", "club"]);
    expect(got[4]).toMatchObject({ by: "person", words: "John Reed is in it" });
    expect(got[3].by).toBe("person");
  });
  it("takes a group's name and somebody in it together", () => {
    expect(findChats(b, ["soccer", "ann"]).map((f) => [f.chat.id, f.words])).toEqual([["club", "Ann Lee is in it"]]);
    expect(findChats(b, ["nobody"])).toEqual([]);
  });
});

describe("one person, one chat", () => {
  const own = room("own");
  const sam = theirs("sam", { unread: 1 });
  const joins = { own: "k", sam: "k" };
  it("is one row, at the app that wrote last", () => {
    const l = chatList(boot([own, sam], { joins }));
    expect(l.rest).toHaveLength(1);
    expect(l.rest[0]).toMatchObject({ id: "sam", key: "k", unread: 1, title: "p-own", apps: ["rooms", "messenger"] });
  });
  it("opens in the app its address names", () => {
    const c = chatOf(boot([own, sam], { joins }), "own")!;
    expect(c.room.id).toBe("own");
    expect(ids(c.rooms)).toEqual(["own", "sam"]);
  });
  it("shows only the rest of them when one app is hidden", () => {
    const c = chatList(boot([own, sam], { joins, messenger: "hide" })).rest[0];
    expect(c).toMatchObject({ id: "own", apps: ["rooms"], unread: 0 });
  });
});

describe("what can be done over there", () => {
  const now = Date.parse("2026-12-30T12:00:00Z");
  const at = (min: number) => ({ created_at: new Date(now - min * 60_000).toISOString() }) as Message;
  it("editing ends when it does there", () => {
    expect(canEditIn(theirs("a"), at(5), now)).toBe(true);
    expect(canEditIn(theirs("a"), at(20), now)).toBe(false);
    expect(canEditIn(room("a"), at(9999), now)).toBe(true);
    expect(canUnsendIn(theirs("a"), at(9999), now)).toBe(true);
  });
  it("offers nothing that isn't known to work", () => {
    expect(rightsIn(theirs("a", { can: undefined }))).toMatchObject({ own: false, reply: false, react: false, photo: false, voice: false, file: false });
    expect(rightsIn(room("a"))).toMatchObject({ own: true, reply: true });
  });
  it("says beforehand which file won't go", () => {
    const r = rightsIn(theirs("a"));
    expect(fileProblem("Messenger", r, { name: "a.pdf", type: "application/pdf", size: 1000 })).toBeNull();
    expect(fileProblem("Messenger", r, { name: "a.pdf", type: "application/pdf", size: 60_000_000 })).toContain("25 MB");
    expect(fileProblem("Messenger", rightsIn(theirs("a", { can: { ...can, file: null } })), { name: "a.pdf", type: "application/pdf", size: 10 })).toContain("doesn't take");
    expect(fileProblem("Rooms", rightsIn(room("a")), { name: "a.pdf", type: "application/pdf", size: 1e12 })).toBeNull();
  });
});

describe("two chats read as one", () => {
  const m = (r: string, seq: number, min: number) => ({ id: `${r}${seq}`, room_id: r, seq, created_at: new Date(Date.UTC(2026, 11, 30, 10, min)).toISOString() }) as Message;
  const win = (messages: Message[], before = false, after = false): RoomWindow => ({ messages, hasMoreBefore: before, hasMoreAfter: after, version: 1 });
  it("is one room's own run when there's one", () => {
    const w = win([m("a", 1, 1)]);
    expect(lay([w])).toBe(w);
  });
  it("waits until both are there", () => expect(lay([win([m("a", 1, 1)]), undefined])).toBeUndefined());
  it("goes by time", () => {
    expect(lay([win([m("a", 1, 1), m("a", 2, 5)]), win([m("b", 9, 3)])])!.messages.map((x) => x.id)).toEqual(["a1", "b9", "a2"]);
  });
  it("shows no gap: what's older than the shorter one's start waits", () => {
    const w = lay([win([m("a", 1, 1), m("a", 2, 5)]), win([m("b", 9, 3)], true)])!;
    expect(w.messages.map((x) => x.id)).toEqual(["b9", "a2"]);
    expect(w.hasMoreBefore).toBe(true);
  });
});
