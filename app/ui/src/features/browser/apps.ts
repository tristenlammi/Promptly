import type { PpWebTab } from "@/lib/shell";

const PICTURES = import.meta.glob<string>("./apps/*.png", { eager: true, import: "default", query: "?url" });

/** The Promptly apps that can be opened in a tab, without Promptly around them. */
export const APPS: { id: string; name: string }[] = [
  { id: "rooms", name: "Rooms" },
  { id: "mail", name: "Mail" },
  { id: "calendar", name: "Calendar" },
  { id: "tasks", name: "Tasks & Reminders" },
  { id: "notes", name: "Notes" },
  { id: "files", name: "Files" },
  { id: "photos", name: "Photos" },
  { id: "porch", name: "Porch" },
  { id: "contacts", name: "Contacts" },
  { id: "maps", name: "Maps" },
  { id: "study", name: "Study" },
  { id: "budget", name: "Budget" },
  { id: "habits", name: "Habits" },
  { id: "journal", name: "Journal" },
  { id: "workout", name: "Workout" },
  { id: "health", name: "Body & Health" },
  { id: "meals", name: "Meals & Macros" },
  { id: "mealplan", name: "Meal Planner" },
  { id: "trip", name: "Trip Planner" },
  { id: "flashcards", name: "Flashcards" },
  { id: "boardgames", name: "Game Night" },
];

export const appPicture = (id: string): string | undefined => PICTURES[`./apps/${id}.png`];

/** Which app a page of the person's own server is: what it was opened as, or by its address. */
export function appOf(url: string | undefined, server: string | null | undefined, opened?: PpWebTab["app"]): string | null {
  if (!url || !server) return null;
  try {
    const at = new URL(url);
    if (at.origin !== server) return null;
    return opened ?? APPS.find((a) => a.id === at.pathname.split("/")[1])?.id ?? PROMPTLY_ITSELF;
  } catch {
    return null;
  }
}

export const PROMPTLY_ITSELF = "promptly";

/** An app's page that only says it is Promptly gets the name of the app. */
export const named = (tab: PpWebTab, server: string | null | undefined): PpWebTab => {
  const name = /^Promptly( |$)/.test(tab.title) && APPS.find((a) => a.id === appOf(tab.url, server, tab.app))?.name;
  return name ? { ...tab, title: name } : tab;
};
