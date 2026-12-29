import type { AskPage } from "@/components/ask/context";

/** What Macros tells the Ask panel: `useAskPage(askMacros(fileId))`. */
export function askMacros(fileId: string): AskPage {
  return {
    app: "meals",
    open: { name: "Macros", ref: { kind: "item", id: fileId } },
    ideas: ["What can I still eat today?", "How did my week go?", "What's a dinner with lots of protein?"],
  };
}
