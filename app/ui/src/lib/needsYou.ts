import type { Thread } from "@/protocol";

type Waiting = Pick<Thread, "status" | "waits_for">;

/**
 * Whether a conversation wants something of the person: its agent stopped until they answer, or
 * it came to rest (or works on) with a question, a plan or versions left open for them.
 */
export function needsYou(t: Waiting): boolean {
  return t.status === "needs_you" || (!!t.waits_for && t.status !== "failed");
}

/** What it is that waits, as a short sentence. */
export function waitingWords(t: Waiting): string {
  switch (t.status === "needs_you" ? null : t.waits_for) {
    case "question":
      return "It has a question for you.";
    case "plan":
      return "A plan is ready for you to start.";
    case "plan_limit":
      return "The plan has used what you allow one plan.";
    case "versions":
      return "Versions are ready for you to choose from.";
    default:
      return "The agent is waiting for you: it asks before going on.";
  }
}
