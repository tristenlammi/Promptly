/**
 * Rooms with other chat apps in it: which app a chat is of, how loud it is,
 * what can be done in it. Pure, so the unit tests run it without a browser.
 * Without another app (``b.apps`` null, or nothing connected) every answer is
 * the one Rooms always gave.
 */
import type { ChatApp, ChatMode, FileRight } from "@/api/roomApps";
import type { Bootstrap, Message, Room } from "@/api/rooms";

/** Rooms' own chats, among the apps. */
export const OWN = "rooms";

export const isOutside = (room: Pick<Room, "kind">) => room.kind === "bridge";
export const appOf = (room: Room): string => (isOutside(room) ? (room.app ?? OWN) : OWN);

/** The apps you have connected (or once did, with their chats kept here). */
export function connected(b: Bootstrap | undefined): ChatApp[] {
  return b?.apps?.apps.filter((a) => a.account) ?? [];
}

export const several = (b: Bootstrap | undefined) => connected(b).length > 0;

export function appName(b: Bootstrap | undefined, app: string): string {
  return app === OWN ? "Rooms" : (b?.apps?.apps.find((a) => a.id === app)?.name ?? "Another app");
}

export function appMode(b: Bootstrap | undefined, app: string): ChatMode {
  if (!several(b)) return "show";
  return app === OWN ? b!.apps!.rooms_mode : (b!.apps!.apps.find((a) => a.id === app)?.account?.mode ?? "show");
}

/** How loud a chat would be if its app were shown. Nothing is in Quiet unless
 *  you put it there. */
export function ownMode(room: Room): ChatMode {
  return (isOutside(room) && room.own_mode) || "show";
}

/** Has anything been said in it? Many of another app's chats start empty. */
export const begun = (room: Room): boolean => (isOutside(room) ? !!room.last_message_at : room.last_seq > 0);

/** Show, quiet or hide, as it works out: a hidden app hides all of it, else a
 *  chat's own choice beats its app's. (The server says the same:
 *  ``bridges/modes.py``.) */
export function modeOf(b: Bootstrap | undefined, room: Room): ChatMode {
  const app = appMode(b, appOf(room));
  if (app === "hide" || !isOutside(room)) return app;
  return room.own_mode ?? app;
}

/** Something new waits in a hidden app that you'd have heard of: a grey dot. */
export function waitsIn(b: Bootstrap, app: string): boolean {
  if (appMode(b, app) !== "hide") return false;
  if (app !== OWN) return b.dms.some((r) => appOf(r) === app && r.unread > 0 && ownMode(r) === "show" && !r.muted);
  return b.dms.some((r) => !isOutside(r) && r.unread > 0 && r.notify !== "none") || b.spaces.some((s) => s.notify !== "none" && s.rooms.some((r) => r.unread > 0 && r.notify !== "none"));
}

/** Every room that is the same person as this one, itself included. */
export function togetherWith(b: Bootstrap, room: Room): Room[] {
  const joins = b.apps?.joins;
  const key = joins?.[room.id];
  if (!key || !several(b)) return [room];
  return b.dms.filter((r) => joins[r.id] === key);
}

// ---- what can be done ------------------------------------------------------

export interface Rights {
  /** One of Rooms' own: polls, plans, places, @promptly, everything. */
  own: boolean;
  reply: boolean;
  react: boolean;
  photo: FileRight | boolean;
  video: FileRight | boolean;
  voice: boolean;
  file: FileRight | boolean;
  typing: boolean;
  textMax: number | null;
}

const ALL: Rights = { own: true, reply: true, react: true, photo: true, video: true, voice: true, file: true, typing: true, textMax: null };

/** What isn't known to work isn't offered. */
export function rightsIn(room: Room): Rights {
  if (!isOutside(room)) return ALL;
  const c = room.can;
  if (!c) return { own: false, reply: false, react: false, photo: false, video: false, voice: false, file: false, typing: false, textMax: null };
  return { own: false, reply: c.reply, react: c.react, photo: c.photo ?? false, video: c.video ?? false, voice: !!(c.voice ?? c.audio), file: c.file ?? false, typing: c.typing, textMax: c.text_max || null };
}

const within = (m: Pick<Message, "created_at">, seconds: number, now: number) => !seconds || now - Date.parse(m.created_at) < seconds * 1000;

export function canEditIn(room: Room, m: Message, now = Date.now()): boolean {
  return !isOutside(room) || (!!room.can?.edit && within(m, room.can.edit_for, now));
}

export function canUnsendIn(room: Room, m: Message, now = Date.now()): boolean {
  return !isOutside(room) || (!!room.can?.unsend && within(m, room.can.unsend_for, now));
}

/** Why a file can't go to this chat, or null. The server checks it again. */
export function fileProblem(app: string, r: Rights, file: { name: string; type: string; size: number }): string | null {
  if (r.own) return null;
  const type = file.type.split(";")[0].toLowerCase();
  const takes = (f: FileRight | boolean): f is FileRight => typeof f === "object" && (f.types.includes(type) || f.types.includes("*/*") || f.types.includes(`${type.split("/")[0]}/*`));
  const as = type.startsWith("image/") && typeof r.photo === "object" ? r.photo : takes(r.video) && type.startsWith("video/") ? r.video : takes(r.file) ? r.file : null;
  if (!as) return `${app} doesn't take this kind of file: ${file.name}`;
  return as.max && file.size > as.max ? `${app} takes files up to ${Math.floor(as.max / 1_000_000)} MB. ${file.name} is bigger.` : null;
}
