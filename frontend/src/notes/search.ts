/** Finding notes on this device: every word you typed is somewhere in the
 *  note. What it looks for is marked in the results. */
import { docText, type Note, type NoteLabel } from "./types";
import { isQuestion } from "./when";

/** Words that only hold a question together. */
const GLUE = new Set(
  "a an and are at be can could did do does for from had has have how i in is it its me mine my of on or our please s should tell that the their there this to us was we were what whats when where which who whose why will with would you your".split(" "),
);

/** What to look for: a question's own words, or everything typed. */
export function wordsOf(q: string): string[] {
  const all = q.toLowerCase().replace(/[’']/g, "'").split(/[\s,;:!?"()]+/).map((w) => w.replace(/'s$|^'+|'+$/g, "")).filter(Boolean);
  if (!isQuestion(q)) return [...new Set(all)];
  const own = all.filter((w) => !GLUE.has(w));
  return [...new Set(own.length ? own : all)];
}

export function textOf(n: Note): string {
  return [n.title, n.body_text ?? (n.body_doc ? docText(n.body_doc, n.items) : n.snippet ?? ""), ...n.items.map((i) => i.text), ...n.labels.map((l) => l.name)].join("\n");
}

export function finds(n: Note, words: string[]): boolean {
  const text = textOf(n).toLowerCase();
  return words.every((w) => text.includes(w));
}

/** The words in the title first, then the newest. */
export function byMatch(words: string[]) {
  const inTitle = (n: Note) => Number(words.length > 0 && words.every((w) => n.title.toLowerCase().includes(w)));
  return (a: Note, b: Note) => inTitle(b) - inTitle(a) || b.updated_at.localeCompare(a.updated_at);
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A text cut where the words are: every second part is a match. */
export function marked(text: string, words: string[]): string[] {
  const own = words.filter((w) => w.length > 1 || words.length === 1);
  return own.length ? text.split(new RegExp(`(${own.map(esc).sort((a, b) => b.length - a.length).join("|")})`, "gi")) : [text];
}

/** The part of a long text where the first word is. */
export function around(text: string, words: string[], room = 220): string {
  const low = text.toLowerCase();
  const at = Math.min(...words.map((w) => low.indexOf(w)).filter((i) => i >= 0));
  if (!Number.isFinite(at) || at < room / 2) return text;
  const from = low.lastIndexOf("\n", at);
  const start = from >= 0 && at - from < room / 2 ? from + 1 : low.indexOf(" ", at - room / 3) + 1;
  return `…${text.slice(start)}`;
}

/** A label in a link: its tag id, or its name while it's new on this device. */
export const labelKey = (l: Pick<NoteLabel, "id" | "name">) => l.id || `~${l.name.toLowerCase()}`;
/** Does ``key`` (from a link) name this label? A ``~name`` link made while the
 *  label was new still finds it once the server has given it an id. */
export const isLabel = (l: Pick<NoteLabel, "id" | "name">, key: string | null | undefined) =>
  !!key && (labelKey(l) === key || (key.startsWith("~") && l.name.toLowerCase() === key.slice(1)));
export const hasLabel = (n: Note, key: string | null | undefined) => !!key && n.labels.some((l) => isLabel(l, key));
