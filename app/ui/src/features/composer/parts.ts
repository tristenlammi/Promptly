import type { InputPart } from "@/protocol";
import { pickedText, type PickedElement } from "./elements";
import { snippetText, type TerminalSnippet } from "./snippets";

/**
 * What the composer holds besides its text, and how a draft becomes the `InputPart`s of
 * `turns.start`. The text is the truth for mentions: a mention is live while its `@path` token
 * is in the text, so editing around it keeps it and deleting the token drops it.
 */

/** A file or folder of the workspace the person pointed at with `@`. */
export interface Mention {
  path: string;
  isDir: boolean;
}

/** A picture or a document on its way to (or saved by) `turns.attach`. */
export interface Attachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  status: "reading" | "uploading" | "ready" | "error";
  /** 0..1 while reading the file; the upload itself has no progress to report. */
  progress: number;
  /** Where the engine saved it (set when ready). */
  path?: string;
  /** An object URL for the thumbnail, while the page lives. */
  previewUrl?: string;
  error?: string;
}

/** A picture goes to the agent as a picture; anything else as an attached file. */
export function isPicture(a: Pick<Attachment, "mime">): boolean {
  return a.mime.startsWith("image/");
}

export function mentionToken(path: string): string {
  return `@${path}`;
}

const AFTER_TOKEN = /[\s.,;:!?)\]}'"]/;

/** Where `@path` occurs in `text` as a whole token, from `from` on, or -1. */
function findToken(text: string, path: string, from: number): number {
  const token = mentionToken(path);
  let i = text.indexOf(token, from);
  while (i >= 0) {
    const before = i === 0 ? " " : text[i - 1]!;
    const after = text[i + token.length];
    if (/\s/.test(before) && (after === undefined || AFTER_TOKEN.test(after))) return i;
    i = text.indexOf(token, i + 1);
  }
  return -1;
}

/** The mentions whose token is still in the text, in the order given. */
export function liveMentions(text: string, mentions: Mention[]): Mention[] {
  return mentions.filter((m) => findToken(text, m.path, 0) >= 0);
}

/** The text with every `@path` token of that mention taken out (and one space after it). */
export function removeMentionFromText(text: string, path: string): string {
  let out = text;
  let i = findToken(out, path, 0);
  while (i >= 0) {
    let end = i + mentionToken(path).length;
    if (out[end] === " ") end++;
    out = out.slice(0, i) + out.slice(end);
    i = findToken(out, path, i);
  }
  return out;
}

/**
 * The parts to send: the text split around its mentions, in order (so "fix @a.ts please" is
 * text, mention, text), then the pictures and documents that finished uploading. Leading and trailing blank
 * space goes; text that is only blank between two mentions is dropped.
 */
export function buildParts(
  text: string,
  mentions: Mention[],
  attachments: Attachment[] = [],
  elements: PickedElement[] = [],
  snippets: TerminalSnippet[] = [],
): InputPart[] {
  const trimmed = text.trim();
  const parts: InputPart[] = [];
  const live = liveMentions(trimmed, mentions)
    .map((m) => m.path)
    .sort((a, b) => b.length - a.length);
  let pos = 0;
  while (pos < trimmed.length) {
    let best = -1;
    let bestPath = "";
    for (const path of live) {
      const i = findToken(trimmed, path, pos);
      if (i >= 0 && (best < 0 || i < best)) {
        best = i;
        bestPath = path;
      }
    }
    if (best < 0) break;
    const before = trimmed.slice(pos, best);
    if (before.trim()) parts.push({ type: "text", text: before });
    parts.push({ type: "mention", path: bestPath });
    pos = best + mentionToken(bestPath).length;
  }
  const rest = trimmed.slice(pos);
  if (rest.trim()) parts.push({ type: "text", text: rest });
  for (const a of attachments) {
    if (a.status !== "ready" || !a.path) continue;
    if (isPicture(a)) parts.push({ type: "image", path: a.path, mime: a.mime });
    else parts.push({ type: "file", path: a.path, name: a.name });
  }
  // Elements picked in the preview go as text of their own, after what the person wrote.
  for (const e of elements) parts.push({ type: "text", text: pickedText(e) });
  for (const s of snippets) parts.push({ type: "text", text: snippetText(s) });
  return parts;
}

/** What the person wrote, back as composer text (`@path` for mentions; pictures left out). */
export function partsToText(parts: InputPart[]): { text: string; mentions: Mention[] } {
  const mentions: Mention[] = [];
  let text = "";
  for (const p of parts) {
    if (p.type === "text") text += p.text;
    else if (p.type === "mention") {
      if (text && !/\s$/.test(text)) text += " ";
      text += mentionToken(p.path);
      if (!mentions.some((m) => m.path === p.path)) mentions.push({ path: p.path, isDir: false });
    }
  }
  return { text, mentions };
}

/** An open `@` or `/` list: what was typed after the sign, and where the token starts. */
export interface Trigger {
  kind: "mention" | "slash";
  query: string;
  /** Index of the `@` or `/`. */
  start: number;
  /** The caret. */
  end: number;
}

/** The `@word` or leading `/word` the caret is in, if any. */
export function findTrigger(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  const slash = /^\/([^\s/]*)$/.exec(before);
  if (slash) return { kind: "slash", query: slash[1] ?? "", start: 0, end: caret };
  const at = /(^|\s)@([^\s@]*)$/.exec(before);
  if (at) {
    const query = at[2] ?? "";
    return { kind: "mention", query, start: caret - query.length - 1, end: caret };
  }
  return null;
}

/**
 * Replaces the trigger's token (and the rest of the word the caret is in) with `insert`.
 * Returns the new text and where the caret goes.
 */
export function replaceTrigger(text: string, trigger: Trigger, insert: string): { text: string; caret: number } {
  let end = trigger.end;
  while (end < text.length && !/\s/.test(text[end]!)) end++;
  let after = text.slice(end);
  if (insert.endsWith(" ") && after.startsWith(" ")) after = after.slice(1);
  const glue = after.startsWith(" ") || insert.endsWith(" ") ? "" : " ";
  const next = text.slice(0, trigger.start) + insert + glue + after;
  return { text: next, caret: trigger.start + insert.length + glue.length };
}

/** A short one-line preview of a message, for the queued chips. */
export function preview(text: string, max = 60): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}
