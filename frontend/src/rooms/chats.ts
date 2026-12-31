/**
 * The one list: everybody and every group you talk with, as the page draws
 * them. Worked out from the bootstrap (which knows rooms, groups and people
 * apart); pure, so the unit tests run it without a browser.
 */
import type { CallLineMeta } from "@/api/dmCalls";
import type { ChatMode } from "@/api/roomApps";
import { groupLineOf, type Bootstrap, type Message, type MessageWhat, type Room, type RoomPreview, type RoomUser, type Space } from "@/api/rooms";
import { callLineWords } from "@/rtc/call/words";

import { appOf, begun, isOutside, modeOf, OWN, several, togetherWith } from "./apps/model";
import { dmTitle, effectiveNotify, groupTitle, shortName, userName } from "./cache";
import { plainSnippet } from "./format";

export interface Chat {
  /** The room that opens: a conversation, or a group's own chat. */
  id: string;
  room: Room;
  group: Space | null;
  /** A group's topics, in their order (the chat itself isn't one). */
  topics: Room[];
  /** Its voice rooms, in their order: none while calls are off for you. */
  voice: Room[];
  title: string;
  /** New messages you want to hear about, and those in what you've muted. */
  unread: number;
  quiet: number;
  muted: boolean;
  pinned: boolean;
  /** When something was last said, anywhere in it. */
  at: string | null;
  /** Where the latest thing was said (a topic, maybe). */
  last: Room | null;
  /** The same for one person's chats of several apps, whichever is open. */
  key: string;
  /** All that is read together here: more than one when somebody's chats of
   *  several apps are one. */
  rooms: Room[];
  /** Which apps it is of, as you have them showing. */
  apps: string[];
  level: ChatMode;
}

export function mainRoom(group: Space): Room | undefined {
  return group.rooms.find((r) => r.id === group.main_room_id) ?? group.rooms.find((r) => r.kind !== "voice");
}

export function topicsOf(group: Space): Room[] {
  const main = mainRoom(group);
  return inOrder(group.rooms.filter((r) => r.id !== main?.id && r.kind !== "voice"));
}

const inOrder = (rooms: Room[]): Room[] => rooms.sort((a, b) => a.position - b.position);

/** Where a group talks. Not chats: nobody writes in one, so nothing in them is
 *  ever new. */
export function voiceRoomsOf(b: Bootstrap | undefined, group: Space): Room[] {
  return b?.voice_available === true ? inOrder(group.rooms.filter((r) => r.kind === "voice")) : [];
}

/** More than the one chat in it: then its places have a list of their own. */
export function hasPlaces(chat: Pick<Chat, "topics" | "voice"> | null | undefined): boolean {
  return !!chat && chat.topics.length + chat.voice.length > 0;
}

function countOf(b: Bootstrap | undefined, room: Room, group: Space | null): { loud: number; quiet: number } {
  if (modeOf(b, room) !== "show") return { loud: 0, quiet: room.unread };
  const level = effectiveNotify(room, group);
  if (level === "all") return { loud: room.unread, quiet: 0 };
  if (level === "mentions") return { loud: group ? room.mentions : room.unread, quiet: Math.max(0, group ? room.unread - room.mentions : 0) };
  return { loud: 0, quiet: room.unread };
}

function later(a: Room | null, b: Room): Room {
  if (!a?.last_message_at) return b;
  return b.last_message_at && b.last_message_at > a.last_message_at ? b : a;
}

export function groupChat(b: Bootstrap | undefined, group: Space): Chat | null {
  const room = mainRoom(group);
  if (!room) return null;
  const topics = topicsOf(group);
  let unread = 0;
  let quiet = 0;
  const muted = effectiveNotify(room, group) === "none";
  let last: Room = room;
  for (const r of [room, ...topics]) {
    const n = countOf(b, r, group);
    unread += n.loud;
    quiet += n.quiet;
    last = later(last, r);
  }
  return { id: room.id, room, group, topics, voice: voiceRoomsOf(b, group), title: groupTitle(b, group), unread, quiet, muted, pinned: !!room.pinned_at, at: last.last_message_at, last, key: room.id, rooms: [room], apps: [OWN], level: levelOf(b, room, muted) };
}

/** A muted chat of Rooms is quiet too, once there is a Quiet to put it in. (One
 *  that's muted in its own app isn't: only you put things in Quiet.) */
function levelOf(b: Bootstrap | undefined, room: Room, muted: boolean): ChatMode {
  const mode = modeOf(b, room);
  return mode === "show" && muted && !isOutside(room) && several(b) ? "quiet" : mode;
}

/** A chat with one person (or an old one with a few), here or at another app.
 *  Their chats of several apps are one, without those of a hidden app; ``room``
 *  is the one you'd write in. */
export function dmChat(b: Bootstrap, room: Room, open = false): Chat {
  const muted = (r: Room) => effectiveNotify(r, null) === "none";
  const whole = togetherWith(b, room);
  const seen = whole.length < 2 ? whole : whole.filter((r) => modeOf(b, r) !== "hide" || (open && r.id === room.id));
  const rooms = seen.length ? seen : [room];
  const last = rooms.reduce((a, r) => (later(a, r) === r ? r : a));
  // Put away together with their other chats: Rooms' own has no mode to say so.
  const levels = rooms.map((r) => (whole.length > 1 && !isOutside(r) && r.hidden ? "hide" : levelOf(b, r, muted(r))));
  let unread = 0;
  let quiet = 0;
  for (const r of rooms) {
    const n = countOf(b, r, null);
    unread += n.loud;
    quiet += n.quiet;
  }
  const here = open || rooms.length < 2 ? room : last;
  // The name you have for them comes first.
  const named = rooms.find((r) => !isOutside(r)) ?? here;
  return {
    id: here.id, room: here, group: null, topics: [], voice: [], title: dmTitle(b, named), unread, quiet, muted: rooms.every(muted), pinned: rooms.some((r) => !!r.pinned_at), at: last.last_message_at, last,
    key: b.apps?.joins[room.id] && whole.length > 1 ? b.apps.joins[room.id] : room.id, rooms, apps: rooms.map(appOf), level: levels.includes("show") ? "show" : levels.includes("quiet") ? "quiet" : "hide",
  };
}

function people(b: Bootstrap): Chat[] {
  const had = new Set<string>();
  return b.dms.map((r) => dmChat(b, r)).filter((c) => !had.has(c.key) && !!had.add(c.key));
}

/** Every chat of yours, newest first. */
export function allChats(b: Bootstrap | undefined): Chat[] {
  if (!b) return [];
  const out = [...b.spaces.map((s) => groupChat(b, s)).filter((c): c is Chat => !!c), ...people(b)];
  return out.sort((x, y) => (y.at ?? "").localeCompare(x.at ?? "") || x.title.localeCompare(y.title));
}

/** What stands in the list: the ones kept at the top (in the order they were
 *  put there), then the rest. Left out: hidden ones, and conversations nobody
 *  has said anything in, unless it's the one that's open. With other apps
 *  here the quiet ones stand apart. */
export function chatList(b: Bootstrap | undefined, openId?: string | null): { pinned: Chat[]; rest: Chat[]; quiet: Chat[] } {
  const shown = allChats(b).filter((c) => isOpen(c, openId) || (c.level !== "hide" && !c.room.hidden && (c.group || c.rooms.some(begun))));
  const all = shown.filter((c) => c.pinned || c.level !== "quiet");
  return {
    quiet: shown.filter((c) => !all.includes(c)),
    pinned: all.filter((c) => c.pinned).sort((x, y) => (x.room.pinned_at ?? "").localeCompare(y.room.pinned_at ?? "")),
    rest: all.filter((c) => !c.pinned),
  };
}

export function chatOf(b: Bootstrap | undefined, roomId: string | null | undefined): Chat | null {
  if (!b || !roomId) return null;
  const group = b.spaces.find((s) => s.rooms.some((r) => r.id === roomId));
  if (group) return groupChat(b, group);
  const dm = b.dms.find((r) => r.id === roomId);
  return dm ? dmChat(b, dm, true) : null;
}

/** Is it this one that's open: itself, a topic or a voice room of it, the person at another app? */
export function isOpen(c: Chat, openId: string | null | undefined): boolean {
  return !!openId && (c.id === openId || c.topics.some((t) => t.id === openId) || c.voice.some((v) => v.id === openId) || c.rooms.some((r) => r.id === openId));
}

/** The people in a chat besides you, in the order they joined. */
export function othersIn(b: Bootstrap | undefined, chat: Chat | null): string[] {
  const ids = chat?.group ? chat.group.member_ids : chat?.room.members ?? [];
  return ids.filter((id) => id !== b?.me.id);
}

export function isManager(chat: Chat | null): boolean {
  return chat?.group?.role === "owner" || chat?.group?.role === "admin";
}

// ---- words ----------------------------------------------------------------

const plural = (n: number, one: string, many: string) => (n === 1 ? `A ${one}` : `${n} ${many}`);

/** "A photo", "3 photos", "Voice message": a message that isn't just words. */
export function whatWords(w: MessageWhat): string {
  switch (w.type) {
    case "photo":
      return plural(w.count, "photo", "photos");
    case "video":
      return plural(w.count, "video", "videos");
    case "media":
      return `${w.count} photos and videos`;
    case "file":
      return plural(w.count, "file", "files");
    case "voice":
      return "Voice message";
    case "poll":
      return "A poll";
    case "plan":
      return "A plan";
    case "place":
      return "A place";
    case "live":
      return "Sharing where they are";
    case "gif":
      return "A GIF";
    case "share":
      return "Something shared";
    case "call":
      return "Call";
  }
}

/** What a loaded message is besides its words: the page's own copy of the
 *  server's ``core.what_is``. */
export function whatOf(m: Pick<Message, "meta" | "attachments">): MessageWhat | null {
  const meta = m.meta ?? {};
  for (const [key, type] of [["poll", "poll"], ["voice", "voice"], ["place", "place"], ["live", "live"], ["gif", "gif"], ["event_id", "plan"], ["share", "share"], ["call", "call"]] as const) if (meta[key]) return { type, count: 1 };
  const files = m.attachments ?? [];
  if (!files.length) return null;
  const photos = files.filter((a) => a.mime.startsWith("image/")).length;
  const videos = files.filter((a) => a.mime.startsWith("video/")).length;
  const type = photos === files.length ? "photo" : videos === files.length ? "video" : photos + videos === files.length ? "media" : "file";
  return { type, count: files.length, thumb_url: files.find((a) => a.thumb_url)?.thumb_url ?? null };
}

/** The words of a quote or a preview, without who said them. */
export function saidWords(m: { body: string; deleted?: boolean; what?: MessageWhat | null }, mine = false, max = 140): string {
  if (m.deleted) return "Message taken back";
  const w = m.what;
  if (w?.type === "live") return mine ? "Sharing where you are" : "Sharing where they are";
  const words = plainSnippet(m.body, max);
  if (w && (w.type === "poll" || w.type === "plan" || w.type === "share" || w.type === "place" || w.type === "call")) return words || whatWords(w);
  return words || (w ? whatWords(w) : "");
}

/** "Ann added Bob and you", with the names you use. */
export function groupLineWords(b: Bootstrap | undefined, m: { body: string; meta?: Record<string, unknown> | null }): string {
  const line = groupLineOf(m);
  if (!line) return m.body;
  const me = b?.me.id;
  const by = line.by === me ? "You" : shortName(b?.users, line.by);
  const who = nameList(line.people.map((id) => (id === me ? "you" : shortName(b?.users, id))));
  switch (line.act) {
    case "started":
      return `${by} started the group`;
    case "added":
      return `${by} added ${who}${line.text === "history" ? ", who can see earlier messages" : ""}`;
    case "left":
      return `${by} left`;
    case "removed":
      return `${by} took ${who} out of the group`;
    case "renamed":
      return line.text ? `${by} named it ${line.text}` : `${by} took the name off`;
    case "picture":
      return `${by} changed the picture`;
    case "topic":
      return `${by} made the topic ${line.text}`;
    case "voice":
      return `${by} made the voice room ${line.text}`;
    default:
      return m.body;
  }
}

export function nameList(names: string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export interface PreviewWords {
  /** The topic it was said in, when it wasn't in the chat itself. */
  topic: string | null;
  /** Who said it: only in a group, or when it was you. */
  who: string | null;
  text: string;
}

export function previewWords(b: Bootstrap | undefined, chat: Chat): PreviewWords | null {
  const p: RoomPreview | null | undefined = chat.last?.preview;
  if (!p) return null;
  const topic = chat.last && chat.last.id !== chat.id ? chat.last.name : null;
  if (p.kind === "system") {
    // A call in your own words: who rang sees "No answer", not "Missed call".
    const call = p.meta?.call as CallLineMeta | undefined;
    const said = call && b ? callLineWords(call, b.me.id, b.users, !!chat.group).text : null;
    if (call) return { topic, who: null, text: said ? (chat.group ? said : said.replace(/^(Missed .*call) from .*$/, "$1")) : plainSnippet(p.body) };
    return { topic, who: null, text: groupLineWords(b, { body: p.body, meta: p.meta }) };
  }
  const mine = !!p.author_id && p.author_id === b?.me.id && p.kind === "user";
  const text = saidWords(p, mine);
  const others = chat.group || chat.last?.group ? 2 : (chat.last?.members?.length ?? 2) - 1;
  const who = p.kind === "promptly" ? "Promptly" : mine ? "You" : others > 1 ? shortName(b?.users, p.author_id) : null;
  return { topic, who: p.what?.type === "live" ? (mine ? null : who) : who, text };
}

/** Names a picker or a header shows for a chat's people: "Dad, Ann, Milo". */
export function peopleWords(b: Bootstrap | undefined, chat: Chat): string {
  const others = othersIn(b, chat).map((id) => shortName(b?.users, id));
  if (!others.length) return "Just you";
  return others.join(", ");
}

export interface FoundChat {
  chat: Chat;
  /** Its own name matches, or only a topic, or only somebody in it. */
  by: "name" | "topic" | "person";
  /** Under the name: who is in it, or why it is here. */
  words?: string;
}

const starts = (hay: string, w: string) => hay.split(/[\s,.'’()/-]+/).some((part) => part.startsWith(w)) || hay.startsWith(w);

/** The chats a search finds, by what of them matches: their own name first
 *  (the start of a word before the middle of one, people before groups), then
 *  a topic, then groups with somebody in them who's called that. */
export function findChats(b: Bootstrap, words: string[]): FoundChat[] {
  const out: (FoundChat & { rank: number })[] = [];
  if (!words.length) return out;
  for (const chat of allChats(b)) {
    if (chat.level === "hide" || !(chat.group || chat.rooms.some((r) => r.last_seq > 0))) continue;
    const many = !!chat.group || chat.rooms.some((r) => r.group) || othersIn(b, chat).length > 1;
    const called = (id: string) => `${userName(b.users, id)} ${b.users[id]?.username ?? ""}`.toLowerCase();
    const others = [...new Set(chat.rooms.flatMap((r) => (chat.group ? othersIn(b, chat) : r.members ?? [])))].filter((id) => id !== b.me.id);
    // A group without a name goes by its people: that is not its own name.
    const own = (many ? (chat.group?.name ?? chat.room.name) : `${chat.title} ${others.map(called).join(" ")}`).toLowerCase();
    if (words.every((w) => own.includes(w))) {
      out.push({ chat, by: "name", rank: (words.every((w) => starts(own, w)) ? 0 : 2) + (many ? 1 : 0), words: many && chat.group ? peopleWords(b, chat) : undefined });
      continue;
    }
    if (!many) continue;
    const topics = chat.topics.filter((t) => words.some((w) => t.name.toLowerCase().includes(w)));
    const hay = `${own} ${topics.map((t) => t.name.toLowerCase()).join(" ")}`;
    const left = words.filter((w) => !hay.includes(w));
    if (!left.length) {
      out.push({ chat, by: "topic", rank: 4, words: nameList(topics.map((t) => t.name)) });
      continue;
    }
    const them = others.filter((id) => left.every((w) => called(id).includes(w)));
    if (!them.length) continue;
    const names = them.slice(0, 3).map((id) => userName(b.users, id));
    out.push({ chat, by: "person", rank: them.some((id) => left.every((w) => starts(called(id), w))) ? 5 : 6, words: `${nameList(names)} ${names.length === 1 ? "is" : "are"} in it` });
  }
  return out.sort((x, y) => x.rank - y.rank);
}

/** Does what somebody typed find this person, by any name they have for you? */
export function personMatches(u: RoomUser, words: string[]): boolean {
  const hay = `${u.name ?? ""} ${u.short ?? ""} ${u.username}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}
