import type { Item } from "@/protocol";
import type { Row } from "./rows";

/**
 * The steps between a message and its answer, folded behind one line ("Working", then
 * "Worked"), so a thread reads as what was asked and what was answered.
 *
 * What is for the person never folds: their own messages, cards they answer, errors, and the
 * last thing the agent said before each of those. Those cards also end a stretch of work, so
 * everything stays in the order it happened. Work handed to a helper is a step like any other:
 * the line above the message box says who is working, the side panel shows it.
 */

/** Kinds that always stay in view and end a stretch of work. */
const STAYS: ReadonlySet<Item["kind"]["type"]> = new Set(["user_message", "question", "plan", "team_plan", "variants", "job_done", "error", "notice", "goal"]);

export function workKey(firstItemId: string): string {
  return `work:${firstItemId}`;
}

export interface WorkInput {
  /** The kind of an item, its type and (for a tool) which tool. */
  kindOf: (itemId: string) => Item["kind"] | undefined;
  /** Turns that are still going. */
  running: ReadonlySet<string>;
  /** Permission requests nobody has answered yet: they stay in view until somebody does. */
  waiting: ReadonlySet<string>;
}

const idsOf = (row: Row): readonly string[] => (row.type === "item" ? [row.itemId] : row.type === "explore" ? row.itemIds : []);

/**
 * The rows with a "work" line at the head of each stretch, and `fold` on the rows behind it.
 * Rows that fold are still in the list (find looks through them): `visibleRows` leaves them out.
 */
export function foldRows(rows: readonly Row[], { kindOf, running, waiting }: WorkInput): Row[] {
  const out: Row[] = [];
  let stretch: Row[] = [];

  const close = (latest = false) => {
    if (!stretch.length) return;
    const turnId = stretch[0]!.turnId;
    const live = running.has(turnId);
    const kind = (row: Row) => (row.type === "item" ? kindOf(row.itemId)?.type : undefined);
    const lastWords = stretch.findLastIndex((r) => kind(r) === "assistant_message");
    // Words that came in several pieces with nothing between them are one answer.
    let words = lastWords;
    while (words > 0 && kind(stretch[words - 1]!) === "assistant_message") words--;

    const folds = stretch.map((row, i) => {
      if (lastWords >= 0 && i >= words && i <= lastWords) return false;
      if (row.type !== "item") return true;
      if (waiting.has(row.itemId)) return false;
      // How far it has got, and helpers at work: worth seeing while the turn goes on.
      if (live && !row.superseded && (kind(row) === "todos" || kind(row) === "sub_agent")) return false;
      return true;
    });
    const n = folds.filter(Boolean).length;
    // One finished step is one line already.
    if (n === 0 || (n === 1 && !live)) {
      out.push(...stretch);
    } else {
      const head = stretch[0]!;
      const key = workKey(idsOf(head)[0] ?? "");
      const first = head.type !== "footer" && head.type !== "work" && head.first;
      out.push({ type: "work", key, turnId, itemIds: stretch.filter((_, i) => folds[i]).flatMap(idsOf), first, live: live && latest });
      stretch.forEach((row, i) => {
        const r = i === 0 && first && row.type !== "footer" ? { ...row, first: false } : row;
        out.push(folds[i] ? { ...r, fold: key } : r);
      });
    }
    stretch = [];
  };

  for (const row of rows) {
    const kind = row.type === "item" ? kindOf(row.itemId) : undefined;
    if (row.type === "footer" || (kind && STAYS.has(kind.type))) {
      close(row.type === "footer");
      out.push(row);
      continue;
    }
    if (stretch.length && stretch[0]!.turnId !== row.turnId) close();
    stretch.push(row);
  }
  close();
  return out;
}

/** The rows to draw: without what sits behind a closed work line. */
export function visibleRows(rows: readonly Row[], isOpen: (key: string) => boolean): Row[] {
  return rows.filter((r) => !r.fold || isOpen(r.fold));
}
