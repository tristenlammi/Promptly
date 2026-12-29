import type { ServerDraft } from "./api";

/** How an email you write begins. */
export interface Start {
  account_id: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  html?: string;
  reply_to?: string;
  forward_of?: string;
  thread_key?: string;
  /** Who a reply goes to, as people call them. */
  name?: string;
  /** Who's behind an address, by address in small letters. */
  names?: Record<string, string>;
  /** What the sent email will include below what you write. */
  quoting?: string;
  /** A reply to mail sent to one of your aliases goes out from that alias. */
  from_alias?: string;
  from_alias_note?: string;
  /** One you were writing before, here or on another device. */
  draft?: ServerDraft;
}

/** Writing now: where it's drawn can change (in the email, a window) without starting again. */
export interface Writing {
  key: string;
  start: Start;
  host: HTMLDivElement;
}

/** The one it answers, or its own: replying twice to one email goes on with the first. */
export const answersOf = (s: Start): string | null => s.draft?.reply_to ?? s.draft?.forward_of ?? s.reply_to ?? s.forward_of ?? null;

const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function asParagraphs(text: string): string {
  return text.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p).replaceAll("\n", "<br>")}</p>`).join("");
}

export function addresses(raw: string): string[] {
  return raw.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
}

export const fromServer = (d: ServerDraft): Start => ({
  draft: d, account_id: d.account_id, to: d.to, names: d.names, name: d.names?.[addresses(d.to)[0]?.toLowerCase() ?? ""], cc: d.cc, bcc: d.bcc, subject: d.subject, html: d.html,
  reply_to: d.reply_to ?? undefined, forward_of: d.forward_of ?? undefined, thread_key: d.thread_key || undefined, from_alias: d.from_alias || undefined,
  quoting: d.reply_to ? "The email you're answering goes below this." : d.forward_of ? "The email you're forwarding goes below this." : undefined,
});

/** A polite nudge for someone who hasn't answered: yours to change, and to send. */
export function nudge(name: string): string {
  const first = name.includes("@") ? "" : name.split(/\s+/)[0];
  return asParagraphs(`Hi${first ? ` ${first}` : ""},\n\nHave you had a chance to look at this? No hurry, I just want to make sure it reached you.`);
}
