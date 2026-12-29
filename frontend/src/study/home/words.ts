import type { Subject } from "@/api/study";

import { backOn } from "../lesson/says";

/* What stands under a subject's name. Pure, so it is tested on its own. */

/** What pressing Start on it would open, or null when there is nothing to start. */
export function nextOf(s: Subject): { title: string; kind: "lesson" | "review" | "sheet" } | null {
  if (s.kind === "sheet") return s.sheet?.left ? { title: s.title, kind: "sheet" } : s.due_count ? { title: s.title, kind: "review" } : null;
  if (s.status === "active" && (s.next_concept || s.next_capstone)) return { title: s.next_capstone?.title ?? s.next_concept!.title, kind: "lesson" };
  if ((s.status === "active" || s.status === "complete") && s.due_count) return { title: s.title, kind: "review" };
  return null;
}

export const questions = (n: number) => (n === 1 ? "One question" : `${n} questions`);

export function under(s: Subject, now = new Date()): string {
  if (s.status === "building") return s.kind === "sheet" ? "Reading your photo" : "Making your plan";
  if (s.status === "failed") return s.kind === "sheet" ? "The photo couldn't be read" : "The plan didn't work out. Open it to try again";
  if (s.kind === "sheet") return s.sheet?.left ? `${questions(s.sheet.left)} to go` : "All done";
  const next = nextOf(s);
  if (next?.kind === "lesson") return `Next: ${next.title}`;
  if (s.due_count) return s.due_count === 1 ? "Learned. One question is back" : `Learned. ${s.due_count} questions are back`;
  if (s.back_at) return `Learned. One question comes back ${backOn(s.back_at, now)}`;
  return "Learned";
}

/** Which one is in front: the one they put there, else the first with something to do. */
export function inFront(list: Subject[], chosen: string | null): Subject | null {
  const live = list.filter((s) => !s.archived);
  return live.find((s) => s.id === chosen && (nextOf(s) || s.status === "building")) ?? live.find((s) => nextOf(s)) ?? live.find((s) => s.status === "building") ?? null;
}

export function weekWords(days: boolean[]): string {
  const n = days.filter(Boolean).length;
  return n === 0 ? "This week starts whenever you like" : n === 1 ? "One day this week" : `${n} days this week`;
}
