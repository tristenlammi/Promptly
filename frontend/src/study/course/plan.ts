import type { Concept, Source, SubjectFull } from "@/api/study";

import { backOn, canWords } from "../lesson/says";

/* The plan as the course page shows it. Pure. */

export type RowState = "done" | "now" | "later";

export const isDone = (c: Pick<Concept, "state">) => c.state === "mastered" || c.state === "known";

export function rowState(s: Pick<SubjectFull, "next_concept">, c: Concept): RowState {
  return isDone(c) ? "done" : s.next_concept?.id === c.id ? "now" : "later";
}

/** What stands in an opened row. */
export function rowWords(c: Concept, state: RowState, now = new Date()): string {
  if (state === "done") {
    if (c.state === "known") return "You knew this already.";
    if (c.due) return "Learned. It's back as a quick question today.";
    return c.due_at ? `Learned. It comes back as a quick question ${backOn(c.due_at, now)}.` : "Learned.";
  }
  const about = canWords(c.can) || c.summary;
  if (c.origin === "gap" && c.reason) return `${about} A small step put in to help: ${c.reason}`.trim();
  return about || (state === "now" ? "About ten minutes." : "Comes after what's above it.");
}

/** What stands under a thing it's taught from. What couldn't be read is said before anything else. */
export function fromWords(x: Pick<Source, "read" | "note" | "pages">): string {
  if (x.note) return x.note;
  if (!x.read) return "This couldn't be read";
  return x.pages ? (x.pages === 1 ? "One page, read" : `${x.pages} pages, all read`) : "";
}

/** What came and what went between two plans, for the new rows to glow. */
export function fresh(before: SubjectFull | undefined, after: SubjectFull): string[] {
  if (!before) return [];
  const had = new Set(before.units.flatMap((u) => u.concepts.map((c) => c.id)));
  return after.units.flatMap((u) => u.concepts.map((c) => c.id)).filter((id) => !had.has(id));
}

export function gone(before: SubjectFull, after: SubjectFull): string[] {
  const has = new Set(after.units.flatMap((u) => u.concepts.map((c) => c.id)));
  return before.units.flatMap((u) => u.concepts.map((c) => c.id)).filter((id) => !has.has(id));
}
