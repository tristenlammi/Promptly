import type { AskPage } from "@/components/ask/context";

/** What Habits tells the Ask panel: `useAskPage(askHabits(fileId))`. */
export function askHabits(fileId: string, struggling?: string | null): AskPage {
  return {
    app: "habits",
    open: { name: "Habits", ref: { kind: "item", id: fileId } },
    ideas: ["Two more glasses of water", struggling ? `Why does ${struggling} keep slipping?` : "What's left today?", "I'm sick until Friday"],
  };
}
