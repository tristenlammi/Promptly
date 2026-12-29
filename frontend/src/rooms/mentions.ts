/**
 * "@Dad": how a mention looks to you. What's stored and sent is always the
 * sign-in name (``@bob``), the same for everybody; your page writes the name
 * you have for them over it, in the message and in the box you type in.
 */
import type { RoomUser } from "@/api/rooms";

export interface Tag {
  /** What's stored: the sign-in name. */
  username: string;
  /** What you see and type. */
  shown: string;
}

/** One name each: the short one, or the longer when two people share it. */
export function tagsFor(people: RoomUser[]): Tag[] {
  const taken = new Map<string, number>();
  const count = (n: string) => taken.set(n.toLowerCase(), (taken.get(n.toLowerCase()) ?? 0) + 1);
  for (const p of people) {
    count(p.short || p.name || p.username);
    if (p.name && p.name !== p.short) count(p.name);
  }
  const free = (n: string | undefined) => !!n && taken.get(n.toLowerCase()) === 1 && !["promptly", "everyone", "here"].includes(n.toLowerCase());
  // A sign-in name always means that person, also when somebody else goes by it.
  const signIns = new Map(people.map((p) => [p.username.toLowerCase(), p.id]));
  const theirs = (n: string, p: RoomUser) => (signIns.get(n.toLowerCase()) ?? p.id) === p.id;
  return people.map((p) => ({ username: p.username, shown: [p.short, p.name].find((n) => free(n) && theirs(n!, p)) ?? p.username }));
}

/**
 * Will Promptly be asked? Exactly the server's rule (``core._MENTION``), read
 * from the words as they go out: what it will see is said before you send, so
 * this may never miss one.
 */
export const asksPromptly = (sent: string) => /(^|[^\p{L}\p{N}_@])@promptly(?=[.-]*(?:[^\w.-]|$))/iu.test(sent);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function swap(text: string, pairs: [from: string, to: string][]): string {
  const real = pairs.filter(([a, b]) => a !== b);
  if (!real.length || !text.includes("@")) return text;
  const to = new Map(real.map(([a, b]) => [a.toLowerCase(), b]));
  const re = new RegExp(`(^|[\\s(])@(${[...to.keys()].sort((a, b) => b.length - a.length).map(escape).join("|")})(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, "giu");
  return text.replace(re, (_m, before: string, name: string) => `${before}@${to.get(name.toLowerCase())}`);
}

/** "@Dad" to "@bob", as it goes out. */
export const toSent = (text: string, tags: Tag[]) => swap(text, tags.map((t) => [t.shown, t.username]));
/** And back, to change a message of yours. */
export const toShown = (text: string, tags: Tag[]) => swap(text, tags.map((t) => [t.username, t.shown]));
