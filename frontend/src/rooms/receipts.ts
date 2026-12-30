/**
 * Sent → Delivered → Seen under your messages in a conversation, and
 * "mute for a while". Pure, so the unit tests run it without a browser.
 *
 * The server keeps, for each other person in a conversation, how far they've
 * read and how far the messages are known to have reached one of their
 * devices (`Room.receipts`, backend `rooms/receipts.py`). Space rooms have
 * none of this.
 */

export interface Receipt {
  read: number;
  delivered: number;
}

export type ReceiptState = "sent" | "delivered";

export interface ReceiptMark {
  /** Whose reading ends here (their picture and "Seen" stand under this message). */
  seenBy: string[];
  /** Everybody in the chat has read it. */
  all?: boolean;
  /** How far your latest message has got, while nobody has read it. */
  state?: ReceiptState;
}

interface Msg {
  id: string;
  seq: number;
  author_id: string | null;
  kind: string;
  deleted?: boolean;
}

/**
 * Where the marks go, by message id. Each person's picture stands under the
 * last of *your* messages they have read, once, whatever was said after it:
 * by Promptly, by somebody else or by them. Your latest message says Sent or
 * Delivered until somebody has seen it.
 */
export function receiptMarks(messages: Msg[], receipts: Record<string, Receipt> | undefined, meId: string): Record<string, ReceiptMark> {
  const out: Record<string, ReceiptMark> = {};
  if (!receipts) return out;
  const people = Object.keys(receipts);
  const mine = messages.filter((m) => m.kind === "user" && m.author_id === meId && !m.deleted);
  const latest = mine[mine.length - 1];
  if (!latest || !people.length) return out;

  for (const uid of people) {
    let at = mine.length - 1;
    while (at >= 0 && mine[at].seq > receipts[uid].read) at--;
    if (at >= 0) (out[mine[at].id] ??= { seenBy: [] }).seenBy.push(uid);
  }
  const seen = out[latest.id];
  if (!seen) out[latest.id] = { seenBy: [], state: people.some((u) => receipts[u].delivered >= latest.seq) ? "delivered" : "sent" };
  else if (seen.seenBy.length === people.length) seen.all = true;
  return out;
}

export const RECEIPT_WORD: Record<ReceiptState, string> = { sent: "Sent", delivered: "Delivered" };

/** As many faces as fit beside the word on a small phone. */
export const FACES = 6;

/** The word beside the faces. In a group it says so when that's everybody. */
export function seenWords(mark: ReceiptMark, group: boolean): string {
  const n = mark.seenBy.length;
  if (group && mark.all && n > 1) return "Seen by everyone";
  return n > FACES ? `Seen by ${n}` : "Seen";
}

// ---- muting for a while ---------------------------------------------------

export function isMuted(until: string | null | undefined, now: number = Date.now()): boolean {
  if (!until) return false;
  const t = Date.parse(until);
  return Number.isFinite(t) && t > now;
}

export interface MuteChoice {
  key: "1h" | "8h" | "tomorrow";
  label: string;
  until: string;
}

/** "Until tomorrow" is 8 in the morning by your own clock. */
export function muteChoices(now: Date = new Date()): MuteChoice[] {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 0, 0, 0);
  return [
    { key: "1h", label: "1 hour", until: new Date(now.getTime() + 3600_000).toISOString() },
    { key: "8h", label: "8 hours", until: new Date(now.getTime() + 8 * 3600_000).toISOString() },
    { key: "tomorrow", label: "Until tomorrow", until: tomorrow.toISOString() },
  ];
}

/** "Muted until 3:40 pm" / "Muted until Tue 8:00 am". */
export function mutedUntilLabel(until: string, now: Date = new Date()): string {
  const d = new Date(until);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const sameDay = d.toDateString() === now.toDateString();
  return `Muted until ${sameDay ? time : `${d.toLocaleDateString([], { weekday: "short" })} ${time}`}`;
}
