import type { NavApp } from "@/items/builtInApps";

import type { AskPage } from "./context";

/** Pages that aren't an app in the dock. */
const NAMES: Record<string, string> = {
  today: "Today",
  chat: "Chats",
  files: "Files",
  photos: "Photos",
  workspaces: "Workspaces",
  places: "Places",
  automations: "AI tasks",
  people: "this person",
  apps: "Apps",
  settings: "Settings",
  trash: "Trash",
  search: "Search",
  rooms: "Rooms",
  porch: "the Porch",
  passwords: "Passwords",
};

/** What the line above the box names. */
export function nameOf(page: AskPage, apps: NavApp[]): string {
  return page.open?.name || NAMES[page.app] || apps.find((a) => a.id === page.app)?.name || "this page";
}

/** On a page the panel can't see. */
export function closedLine(app: string): string {
  if (app === "projects") return "Projects has its own Ask, for the code. Anything else you can ask here.";
  if (app === "passwords") return "I can't see your passwords, and that's how it stays. Anything else you can ask here.";
  return `What people write in ${NAMES[app] ?? "here"} is private, so I can't see it. Anything else you can ask here.`;
}

/** For pages that don't say what is worth asking there. */
const IDEAS: Record<string, string[]> = {
  today: ["What's still to do today?", "What does tomorrow look like?", "Plan my evening"],
  notes: ["Find the note about…", "Make a packing list for…", "What did I write down this week?"],
  calendar: ["When am I free this week?", "What's on this weekend?", "Move something to another day…"],
  mail: ["Is there anything I need to answer?", "What came in today?", "Find an email about…"],
  files: ["Find a file about…", "What did I work on last?", "Tidy up this folder"],
  photos: ["Find photos of…", "Show me last summer", "Make an album of…"],
  maps: ["What's good to eat near here?", "How long is the drive to…"],
  places: ["Where was I last weekend?", "Which places did I save?"],
  home: ["Is anything still on?", "Turn off all the lights"],
  forms: ["Make a sign-up form for…", "Who has answered?"],
  study: ["What could I learn next?"],
  automations: ["What runs on its own now?"],
};
const ELSEWHERE = ["What's still to do today?", "When am I free this week?"];

/** Up to three. One that ends in "…" is put in the box to finish; the others
 *  are asked at once. */
export function ideasFor(page: AskPage | null): string[] {
  if (page?.closed || !page) return ELSEWHERE;
  return (page.ideas ?? IDEAS[page.app] ?? (page.open ? [] : ELSEWHERE)).slice(0, 3);
}

export const toFinish = (idea: string) => /(…|\.\.\.)$/.test(idea);
