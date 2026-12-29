import { useAskPage, type AskPage } from "@/components/ask/context";

import { displayTitle, type Note } from "./types";

/** What Notes tells the Ask panel: which note is open (never its words; the
 *  server reads it, after checking you may), and what is worth asking. */
export function notesPage({ note, shopping }: { note: Pick<Note, "id" | "kind" | "title" | "snippet" | "body_text" | "items" | "shopping"> | null; shopping: boolean }): AskPage {
  if (!note) return { app: "notes", ideas: [shopping ? "What's on the shopping list?" : "Start a shopping list", "What did I write this week?"] };
  return {
    app: "notes",
    open: { name: displayTitle(note), ref: { kind: "note", id: note.id } },
    ideas: note.shopping
      ? ["Add what we need for pancakes", "What have we got left to buy?"]
      : note.kind === "list"
        ? ["What's left on this list?", "Add something to this list", "Remind me about this tomorrow"]
        : ["Say this shorter", "What do I have to do here?", "Remind me about this tomorrow"],
  };
}

export function useNotesAsk(now: Parameters<typeof notesPage>[0]): void {
  useAskPage(notesPage(now));
}
