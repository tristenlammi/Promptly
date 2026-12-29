import type { AskPage } from "@/components/ask/context";

/** What Contacts tells the Ask panel: `useAskPage(askContacts(fileId, person))`. */
export function askContacts(fileId: string, person?: { id: string; name: string } | null): AskPage {
  if (person)
    return {
      app: "contacts",
      open: { name: person.name, ref: { kind: "contact", id: person.id } },
      ideas: ["When did we last talk?", "Remind me before their birthday", "What do we have planned?"],
    };
  return {
    app: "contacts",
    open: { name: "Contacts", ref: { kind: "item", id: fileId } },
    ideas: ["Whose birthday is next?", "Who haven't I spoken to in a while?", "Add someone new"],
  };
}
