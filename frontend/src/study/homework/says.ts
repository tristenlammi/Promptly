import type { SheetQuestion } from "@/api/studySheets";

export interface QuestionSays {
  title: string;
  text: string;
  yes: boolean;
}

/** What is said under a homework question as it stands, or null while it's
 *  being answered. Pure: every case is tested in one place. */
export function questionSays(q: Pick<SheetQuestion, "done" | "tries" | "similar" | "shown" | "can_show" | "goes_left" | "checked" | "look">): QuestionSays | null {
  const s = q.similar;
  if (s && !s.done) {
    const t = s.tries[s.tries.length - 1];
    return t ? { title: t.outcome === "partial" ? "Nearly" : "Not yet", text: t.nudge || "Have another look at how the first one went.", yes: false } : null;
  }
  if (q.done === "own") return { title: "Yes, that was right already", text: "", yes: true };
  if (q.done === "alone" && q.look?.right) return { title: "You were right", text: q.look.say, yes: true };
  if (q.done === "alone") return { title: q.tries.length > 1 ? "Yes, that's it" : "Yes", text: "You worked it out yourself.", yes: true };
  if (q.done === "shown") {
    if (s?.right) return { title: "Yes, you can do it", text: "And that one was all yours.", yes: true };
    const how = [s?.reveal?.explain_md || s?.reveal?.model_answer_md, s?.reveal?.answer ? `The answer is ${s.reveal.answer}.` : ""].filter(Boolean).join("\n\n");
    return { title: "Here's how that one goes", text: [how, "One like it comes back in a few days."].filter(Boolean).join("\n\n"), yes: false };
  }
  const t = q.tries[q.tries.length - 1];
  if (!t) return null;
  const real = t.real ? "" : "\n\nHave a proper go, even if you're not sure.";
  if (q.look) return { title: q.look.right === null ? "Let's leave that one be" : "I looked again", text: q.look.say, yes: false };
  return { title: t.outcome === "partial" ? "Nearly" : "Not yet", text: (t.nudge || "Have another look.") + real, yes: false };
}
