import type { AskPage } from "@/components/ask/context";

/** What Notes tells the Ask panel: `useAskPage(askNotes(note))`. */
export function askNotes(note?: { id: string; title: string; list?: boolean } | null): AskPage {
  if (!note) return { app: "notes", ideas: ["What's on my shopping list?", "Find the note about the wifi", "Make a packing list"] };
  return {
    app: "notes",
    open: { name: note.title.trim() || (note.list ? "Untitled list" : "Untitled note"), ref: { kind: "note", id: note.id } },
    ideas: note.list ? ["What's still left?", "Sort this by aisle", "Add what I usually forget"] : ["Make this shorter", "Turn this into a list", "What do I still need to do here?"],
  };
}
