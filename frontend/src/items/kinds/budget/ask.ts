import type { AskPage } from "@/components/ask/context";

/** What Budget tells the Ask panel: which budget is open, nothing in it. */
export function askBudget(fileId: string): AskPage {
  return {
    app: "budget",
    open: { name: "Budget", ref: { kind: "item", id: fileId } },
    ideas: ["Where could we save a bit?", "What changed since last month?", "Can we afford a week away in March?"],
  };
}
