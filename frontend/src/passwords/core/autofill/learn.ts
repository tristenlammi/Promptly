// Learning a sign-in page from someone signing in on it (DECISIONS D155). Runs only on a page
// the vault has a login for. It remembers which boxes a person typed in, never what: the
// values stay in the page, and leave it only the way a password to save does (capture.ts).
import type { Field, FillableElement, FormInfo } from "./classify";
import type { SiteRule } from "../model";
import { selectorFor } from "./rules";

/** Longest selector a rule may have (rules.ts, validRule). */
const MAX_SELECTOR = 300;
/** More than this many looks at one page isn't someone signing in. */
export const MAX_LOOKS = 6;

export type LearntBoxes = { username?: string; password?: string };
export type Lesson = {
  form: FormInfo;
  boxes: LearntBoxes;
  /** No box here was a password box, so the second is only a guess: it takes both the
   *  username and the password being right to believe it. */
  guess: boolean;
};

type Typed = { masked: boolean; byPage: boolean; length: number };

const isText = (el: Element): el is HTMLInputElement => el.tagName === "INPUT" && !["hidden", "checkbox", "radio", "submit", "button", "file", "range", "color", "search"].includes((el as HTMLInputElement).type);

export class TypingWatch {
  private typed = new Map<Element, Typed>();
  private key: Element | null = null;
  private fresh = false;
  private looks = 0;

  constructor(private doc: Document) {}

  /** A real key went down in this box. Pages can't make one. */
  keydown(el: Element | null, key: string): void {
    this.key = key.length === 1 || key === "Dead" || key === "Process" || key === "Unidentified" ? el : null;
  }

  /** The box's text changed. A page can do that too, and the browser calls the event trusted
   *  (execCommand), so text counts only after a key of its own, or as a paste. */
  input(el: Element, inputType: string | undefined, data: string | null | undefined): void {
    if (!isText(el)) return;
    const key = this.key === el;
    this.key = null;
    this.fresh = true;
    if (!el.value) return void this.typed.delete(el);
    const t = this.typed.get(el) ?? { masked: false, byPage: false, length: 0 };
    this.typed.set(el, t);
    const grew = el.value.length - t.length;
    t.length = el.value.length;
    // Before the box is turned into plain text by a "show password" button.
    if (el.type === "password") t.masked = true;
    if (!inputType) t.byPage = true;
    else if (inputType.startsWith("delete") || inputType === "insertFromPaste" || inputType === "insertFromDrop" || inputType === "insertCompositionText") return;
    else if (!key || grew > 2 || (data?.length ?? 0) > 2) t.byPage = true;
  }

  /** Anything typed in the password box here? A press outside a form counts only then. */
  get password(): boolean {
    return [...this.typed].some(([el, t]) => t.masked && el.isConnected);
  }

  /** The boxes to learn, once someone signs in. ``known``: we can fill this one already.
   *  ``clear``: the fill's own check, since a box it would refuse is no use.
   *  ``alone``: a page that says it's a sign-in may teach us its username box by itself. */
  lesson(known: (el: Element) => boolean, clear: (el: Element) => boolean, alone: () => boolean): Lesson | null {
    if (!this.fresh || this.looks >= MAX_LOOKS) return null;
    const live = [...this.typed].filter(([el]) => el.isConnected).sort(([a], [b]) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    if (live.some(([, t]) => t.byPage && t.masked)) return null;
    const masked = live.filter(([, t]) => t.masked).map(([el]) => el);
    const plain = live.filter(([, t]) => !t.masked && !t.byPage).map(([el]) => el);
    const shown = [...this.doc.querySelectorAll("input[type=password]")].filter((el) => el.getClientRects().length > 0);
    // Two password boxes are a password being changed or chosen.
    if (masked.length > 1 || shown.some((el) => masked.length && el !== masked[0]) || shown.length > 1) return null;
    let user: Element | undefined;
    let pass: Element | undefined;
    if (masked.length) {
      pass = masked[0];
      user = plain.filter((el) => el.compareDocumentPosition(pass!) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
    } else if (shown.length) return null;
    else if (plain.length === 2) [user, pass] = plain;
    else if (plain.length === 1 && alone()) user = plain[0];
    const main = pass ?? user;
    if (!main || known(main)) return null;
    const boxes: LearntBoxes = {};
    const fields: Field[] = [];
    const add = (el: Element | undefined, role: "username" | "password") => {
      if (!el || !clear(el)) return;
      const selector = this.selector(el);
      if (selector) boxes[role] = selector;
      fields.push({ el: el as FillableElement, role, score: 100 });
    };
    add(user, "username");
    add(pass, "password");
    if (!fields.some((f) => f.el === main)) return null;
    this.fresh = false;
    this.looks++;
    return { form: { kind: pass ? (user ? "signin" : "password-next") : "email-first", fields, container: null, submit: null }, boxes, guess: !!pass && !masked.length };
  }

  /** One that finds this box and no other. None for a box in a shadow root. */
  private selector(el: Element): string | undefined {
    // A "show password" button may have made it a text box just now. It won't be one next time.
    const s = this.typed.get(el)?.masked ? selectorFor(el).replace(/\[type="text"\]$/, '[type="password"]') : selectorFor(el);
    try {
      return s.length <= MAX_SELECTOR && this.doc.querySelector(s.replace(/\[type="password"\]$/, "")) === el ? s : undefined;
    } catch {
      return undefined;
    }
  }
}

/** What someone typed, against the logins saved for this very host and port. The password has to be
 *  exactly one of theirs, or nothing's learnt; a username that isn't leaves only the password box.
 *  ``before``: the username step, a page or a moment earlier, and the box it was in. */
export function lessonFor(logins: { username?: string; password?: string }[], typed: { username?: string; password?: string; boxes: LearntBoxes; guess: boolean }, before?: { username: string; box?: string }): LearntBoxes | null {
  if (!typed.password) return null;
  const right = logins.filter((l) => l.password && l.password === typed.password);
  const both = typed.username ? right.find((l) => l.username === typed.username) : undefined;
  if (!right.length || (typed.guess && !both)) return null;
  const out: LearntBoxes = {};
  if (typed.boxes.password) out.password = typed.boxes.password;
  if (both && typed.boxes.username) out.username = typed.boxes.username;
  else if (before?.box && (typed.username ?? before.username) === before.username && right.some((l) => l.username === before.username)) out.username = before.box;
  return out.password || out.username ? out : null;
}

export type Miss = { host: string; count: number; last: string };
export const MAX_MISSES = 50;

const validBox = (s: unknown): string | undefined => (typeof s === "string" && s.length > 0 && s.length <= MAX_SELECTOR ? s : undefined);

/** What a page sent, down to the two selectors it may hold. */
export function cleanBoxes(b: unknown): LearntBoxes {
  const x = (b && typeof b === "object" ? b : {}) as Record<string, unknown>;
  return { ...(validBox(x.username) ? { username: validBox(x.username) } : {}), ...(validBox(x.password) ? { password: validBox(x.password) } : {}) };
}

/** The rule after a lesson, or null if it says nothing new. A step not seen this time keeps the box
 *  it had: a sign-in over two pages is learnt one page at a time. */
export function withLesson(had: SiteRule | undefined, host: string, boxes: LearntBoxes): SiteRule | null {
  const username = boxes.username ?? had?.username;
  const password = boxes.password ?? had?.password;
  if (had && had.username === username && had.password === password) return null;
  return { host, ...(username ? { username } : {}), ...(password ? { password } : {}), learnt: true };
}

/** Sites where neither filling nor learning worked, the latest first. */
export function withMiss(list: Miss[], host: string, now = new Date()): Miss[] {
  const had = list.find((m) => m.host === host);
  return [{ host, count: (had?.count ?? 0) + 1, last: now.toISOString().slice(0, 10) }, ...list.filter((m) => m !== had)].slice(0, MAX_MISSES);
}
