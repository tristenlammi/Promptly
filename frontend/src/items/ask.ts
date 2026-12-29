import type { AskPage } from "@/components/ask/context";

import { askContacts } from "./kinds/contacts/ask";
import { askHabits } from "./kinds/habits/ask";
import { askHealth } from "./kinds/health/ask";
import { askMacros } from "./kinds/meals/ask";

/** Worth asking in each app. One that ends in "…" goes in the box to finish. */
const IDEAS: Record<string, string[]> = {
  tasks: ["Plan my day", "What did I get done this week?", "Remind me to…"],
  budget: ["Am I on track this month?", "Where did my money go last month?", "I spent…"],
  mealplan: ["Plan this week's dinners", "Make the grocery list", "What can I make with…"],
  workout: ["What should I train today?", "Am I getting stronger?", "I just did…"],
  boardgames: ["What should we play tonight?", "Who wins the most?", "We played…"],
  flashcards: ["Which cards do I keep getting wrong?", "How much is due this week?", "Make cards about…"],
  journal: ["What was I happy about lately?", "How was my month?", "What could I write about today?"],
  trip: ["What's still to book?", "What should I pack?", "Plan a day in…"],
};

/** What an app's file tells the Ask panel. A part of it that says more (one
 *  person in Contacts) does so itself, and counts. */
export function askItem(doc: { file_id: string; kind: string; title: string }): AskPage {
  if (doc.kind === "contacts") return askContacts(doc.file_id);
  if (doc.kind === "habits") return askHabits(doc.file_id);
  if (doc.kind === "health") return askHealth(doc.file_id, undefined, doc.title);
  if (doc.kind === "meals") return askMacros(doc.file_id);
  return { app: doc.kind, open: { name: doc.title, ref: { kind: "item", id: doc.file_id } }, ideas: IDEAS[doc.kind] ?? [] };
}
