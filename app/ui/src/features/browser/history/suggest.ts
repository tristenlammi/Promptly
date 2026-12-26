import type { PpBookmark, PpWebTab } from "@/lib/shell";
import { APPS, appOf, PROMPTLY_ITSELF } from "../apps";
import type { Answer, Start } from "./api";

/*
 * What the address box offers: open tabs, bookmarks, the history and the Promptly apps, in one
 * list, and the rest of an address that is half typed. The shell has already picked the pages of
 * the history that fit (`web/history/index.rs`); the rules by which words fit are the same there.
 */

/** Something to choose in the list. */
export interface Suggestion {
  key: string;
  /** `go`: the address as it is typed or filled in. */
  kind: "go" | "search" | "tab" | "mark" | "history" | "app" | "note" | "file";
  title: string;
  url: string;
  /** What the box says while it is chosen. */
  fill: string;
  /** The tab that has it open already. */
  tab?: number;
  app?: string;
  /** It is in the history, and can be taken out. */
  page?: number;
  star?: boolean;
  /** Where a file is. */
  where?: string;
}

/** The part of an address that was filled in after what is typed. */
export interface Completion {
  rest: string;
  url: string;
}

export interface Around {
  tabs: PpWebTab[];
  active: number | null;
  marks: PpBookmark[];
  /** The apps in the Promptly folder. */
  apps: string[];
  server: string | null;
}

export const MOST = 8;

const ODD: Record<string, string> = { ł: "l", ø: "o", đ: "d", ı: "i" };

/** Small letters without their accents, one for one, so that places in it are places in the text. */
export function fold(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const small = c.toLowerCase()[0]!;
    out += c < "\x80" ? small : (ODD[small] ?? small.normalize("NFD")[0]!);
  }
  return out;
}

const HEAD = /^(https?:\/\/)?(www\.)?/i;

/** An address as people say it: without `https://www.`, and without a slash at its end. */
export const spoken = (url: string): string => {
  const bare = url.replace(HEAD, "").replace(/\/$/, "");
  try {
    return decodeURI(bare);
  } catch {
    return bare;
  }
};

/** Two addresses with the same key are one page to a person. */
export const keyOf = (url: string): string => url.replace(HEAD, "").replace(/#(?![/!]).*$/, "").replace(/\/(?=$|\?)/, "");

export const wordsOf = (text: string): string[] => {
  const words = fold(text).split(/\s+/).filter(Boolean).slice(0, 8);
  return words.length === 1 ? [words[0]!.replace(HEAD, "")].filter(Boolean) : words;
};

const letter = (c: string | undefined) => c !== undefined && /[a-z0-9\u0080-\uffff]/.test(c);

/** Where a word stands in a text. One or two letters count only where a word begins. */
function* places(word: string, text: string): Generator<[number, boolean]> {
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) {
    const begins = !letter(text[at - 1]);
    if (begins || word.length > 2) yield [at, begins];
  }
}

/** How well a page fits the words, from 0 (not at all) to 1. */
export function fits(words: string[], url: string, title: string): number {
  if (!words.length) return 0;
  const at = fold(url.replace(HEAD, ""));
  const host = at.search(/[/?#]|$/);
  const name = fold(title);
  let sum = 0;
  for (const w of words) {
    let best = 0;
    for (const [i, begins] of places(w, at)) best = Math.max(best, i === 0 ? 1 : begins ? (i < host ? 0.85 : 0.55) : i < host ? 0.4 : 0.2);
    for (const [i, begins] of places(w, name)) best = Math.max(best, i === 0 ? 0.85 : begins ? 0.75 : 0.3);
    if (!best) return 0;
    sum += best;
  }
  return sum / words.length;
}

/** A text in pieces, those that were typed marked. */
export function pieces(text: string, words: string[]): { text: string; hit: boolean }[] {
  const folded = fold(text);
  const hit = new Uint8Array(text.length);
  for (const w of words) for (const [at] of places(w, folded)) hit.fill(1, at, at + w.length);
  const out: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = out[out.length - 1];
    if (last && last.hit === !!hit[i]) last.text += text[i];
    else out.push({ text: text[i]!, hit: !!hit[i] });
  }
  return out;
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * The rest of the address somebody is typing, or null. Enter then goes there, so it is only for
 * what they go to themselves, and never where the text may be whole as it is: `192.168.1.1` is not
 * the beginning of `192.168.1.10`, nor `nas:80` of `nas:8080`.
 */
export function complete(text: string, starts: Start[], marks: PpBookmark[]): Completion | null {
  const head = HEAD.exec(text)?.[0] ?? "";
  const body = text.slice(head.length);
  const typed = fold(body);
  if (!typed || /[\s[?#]/.test(typed) || typed.endsWith("/")) return null;
  const deep = typed.includes("/");
  if (!deep) {
    const [name, port] = typed.split(":");
    if (port === undefined ? IPV4.test(name!) || name === "localhost" : port.length > 1) return null;
  }
  const all = new Map<string, Start & { mark?: boolean }>(starts.map((s) => [fold(s.text), s]));
  const scheme = /^https?:\/\//i.exec(head)?.[0].toLowerCase();
  for (const m of marks) {
    if (!m.url || !/^https?:/.test(m.url) || (scheme && !m.url.startsWith(scheme))) continue;
    if (deep && /[?#]/.test(m.url)) continue;
    const bare = m.url.replace(HEAD, "");
    const said = deep ? bare.replace(/\/$/, "") : bare.replace(/[/?#].*$/, "");
    const key = fold(said);
    if (!key.startsWith(typed)) continue;
    const had = all.get(key);
    const url = deep ? m.url : new URL(m.url).origin + "/";
    all.set(key, { visits: 0, typed: 0, ...had, text: said, url: had?.url ?? url, score: (had?.score ?? 0) + 1.5, mark: true });
  }
  // It is an address they know, as it stands.
  if (all.has(typed)) return null;
  const best = [...all.values()].filter((s) => s.mark || s.typed > 0 || s.visits >= 3).sort((a, b) => b.score - a.score)[0];
  if (!best) return null;
  const said = deep ? best.url.replace(HEAD, "") : best.text;
  if (!fold(said).startsWith(typed)) return null;
  return { rest: said.slice(body.length), url: best.url };
}

const used = { tab: 2.5, mark: 2, app: 3 };

/** Is it worth asking the person's server for? Not while an address is typed: that is nobody's business. */
export function askable(text: string): boolean {
  const t = text.trim();
  return t.length >= 3 && t.length <= 100 && !/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^\S*[./:\\@]\S*$/.test(t);
}

/** The person's notes and files, below the rest: three lines are theirs when there are that many. */
export function withOwn(list: Suggestion[], own: Suggestion[]): Suggestion[] {
  const had = new Set(list.map((s) => s.url));
  const add = own.filter((s) => !had.has(s.url)).slice(0, 3);
  return [...list.slice(0, MOST - add.length), ...add];
}

/** What the list says for a text. The first line is what Enter does. */
export function suggest(text: string, answer: Answer | null, around: Around, filled: Completion | null): Suggestion[] {
  const words = wordsOf(text);
  const found = new Map<string, Suggestion & { score: number }>();
  const add = (s: Suggestion, score: number) => {
    const had = found.get(s.key);
    if (!had) return void found.set(s.key, { ...s, score });
    // The same page from another side: it keeps what it was first, and knows more now.
    found.set(s.key, { ...s, ...had, title: had.title || s.title, page: had.page ?? s.page, star: had.star ?? s.star, score: Math.max(had.score, score) + 0.4 });
  };
  const app = (url: string, opened?: string | null) => {
    const own = appOf(url, around.server, opened);
    return own && own !== PROMPTLY_ITSELF ? own : null;
  };
  const key = (url: string, opened?: string | null) => {
    const own = app(url, opened);
    return own ? `app ${own}` : keyOf(url);
  };

  if (words.length) {
    for (const t of around.tabs) {
      if (t.id === around.active || !t.url) continue;
      const fit = fits(words, t.url, t.title);
      const own = app(t.url, t.app);
      if (fit) add({ key: key(t.url, t.app), kind: "tab", title: t.title, url: t.url, fill: spoken(t.url), tab: t.id, ...(own ? { app: own } : {}) }, fit * (1 + used.tab));
    }
    if (around.server)
      for (const a of APPS) {
        if (!around.apps.includes(a.id)) continue;
        const fit = fits(words, "", a.name);
        if (fit) add({ key: `app ${a.id}`, kind: "app", title: a.name, url: `${around.server}/${a.id}`, fill: a.name, app: a.id }, fit * (1 + used.app));
      }
    for (const m of around.marks) {
      if (!m.url || !/^https?:/.test(m.url)) continue;
      const fit = fits(words, m.url, m.title);
      if (fit) add({ key: key(m.url), kind: "mark", title: m.title, url: m.url, fill: spoken(m.url), star: true }, fit * (1 + used.mark));
    }
  }
  for (const p of answer?.pages ?? []) add({ key: key(p.url), kind: "history", title: p.title, url: p.url, fill: spoken(p.url), page: p.page }, p.score);

  const list: Suggestion[] = [];
  const url = filled?.url ?? answer?.typed;
  if (url) {
    const same = found.get(key(url));
    found.delete(key(url));
    list.push({ key: `go ${key(url)}`, kind: "go", title: same?.title ?? "", url, fill: text + (filled?.rest ?? ""), tab: same?.tab, page: same?.page, star: same?.star, ...(same?.app ? { app: same.app } : {}) });
  }
  const search = text.trim();
  if (search) list.push({ key: "search", kind: "search", title: search, url: "", fill: text });
  const rest = [...found.values()].sort((a, b) => b.score - a.score);
  for (const { score: _, ...s } of rest.slice(0, MOST - list.length)) list.push(s);
  return list;
}
