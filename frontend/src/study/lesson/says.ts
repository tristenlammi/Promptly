import type { Step } from "@/api/study";

/*
 * What stands above the feedback, and what it says. Calm words: nothing here
 * tells anybody they failed. Pure, so every case is tested in one place.
 */

export interface Says {
  title: string;
  text: string;
  /** A tick in front. */
  yes: boolean;
}

const cap = (s: string) => s.trim();

/** After a first go that wasn't it: a nudge, and another go. */
export function nudgeWords(step: Pick<Step, "tries" | "kind">): Says | null {
  const t = step.tries[step.tries.length - 1];
  if (!t) return null;
  const partly = t.outcome === "partial";
  const title = partly ? (step.kind === "explain_back" || step.kind === "scenario" ? "Half of it is there" : "Nearly") : "Not yet";
  return { title, text: cap(t.nudge) || "Have another look.", yes: false };
}

/** Once the step is closed. */
export function closedWords(step: Pick<Step, "grade" | "tries" | "kind" | "void" | "objection" | "reveal" | "answer">): Says {
  const looked = step.objection?.state === "done" ? step.objection : null;
  if (looked && looked.agreed === true) return { title: "You were right", text: looked.say, yes: true };
  if (step.void) return { title: "This one doesn't count", text: looked?.say || "The question had a mistake in it. That's not on you.", yes: false };
  const g = step.grade;
  if (!g) return { title: "Done", text: "", yes: true };
  const text = [looked ? looked.say : "", cap(g.feedback_md ?? "")].filter(Boolean).join("\n\n");
  if (step.kind === "do_it") return { title: g.outcome === "correct" ? "Lovely" : "Good that you did it", text: text || "It comes back, and it gets easier each time.", yes: true };
  if (step.answer?.dont_know) return { title: "Here it is", text, yes: false };
  if (g.outcome === "correct") {
    const again = step.tries.length > 0;
    const words = step.kind === "explain_back" || step.kind === "scenario" || step.kind === "capstone";
    return { title: again ? "Yes, that's it" : words ? "Yes, it's all there" : "Yes", text, yes: true };
  }
  if (step.kind === "predict") return { title: "Good guess. Here's what happens", text, yes: false };
  if (g.outcome === "partial") return { title: step.tries.length ? "Most of it is there" : "Nearly", text, yes: false };
  return { title: "Here's how it goes", text, yes: false };
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "today", "tomorrow", "on Friday", "in 3 weeks", "in 2 months": when something comes back. */
export function backOn(iso: string, now: Date = new Date()): string {
  const day = (d: Date) => Math.floor((d.getTime() - d.getTimezoneOffset() * 60_000) / 86_400_000);
  const when = new Date(iso);
  const n = day(when) - day(now);
  if (n <= 0) return "today";
  if (n === 1) return "tomorrow";
  if (n < 7) return `on ${DAYS[when.getDay()]}`;
  if (n < 11) return "in a week";
  if (n < 45) return `in ${Math.round(n / 7)} weeks`;
  return `in ${Math.round(n / 30)} months`;
}

/** "add fractions" → "You can add fractions." */
export function canWords(can: string): string {
  const c = can.trim().replace(/[.!]+$/, "");
  if (!c) return "";
  return /^you\b/i.test(c) ? `${c}.` : `You can ${c.charAt(0).toLowerCase()}${c.slice(1)}.`;
}
