import type { AskPage } from "@/components/ask/context";

/** What Habits tells the Ask panel: `useAskPage(askHabits(fileId))`. */
export function askHabits(fileId: string): AskPage {
  return {
    app: "habits",
    open: { name: "Habits", ref: { kind: "item", id: fileId } },
    ideas: ["What's left today?", "How was my week?", "Add a small new habit"],
  };
}
