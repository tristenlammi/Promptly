import { useAskPage, type AskPage } from "@/components/ask/context";

/** What Study tells the Ask panel: which subject is open (never what's in it;
 *  the server reads that, for its owner only), and what is worth asking.
 *  Inside a lesson the teacher is Study's own, and this isn't used. */
export function studyPage(open: { id: string; name: string } | null): AskPage {
  if (!open) return { app: "study", ideas: ["Teach me something new", "What am I forgetting?"] };
  return { app: "study", open: { name: open.name, ref: { kind: "study", id: open.id } }, ideas: [`Quiz me on ${open.name}`.slice(0, 60), "What am I forgetting?", "Teach me something new"] };
}

export function useStudyAsk(open: { id: string; name: string } | null): void {
  useAskPage(studyPage(open));
}
