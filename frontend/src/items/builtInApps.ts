import { AlarmClock, CalendarDays, ClipboardList, FolderOpen, GraduationCap, House, Images, KeyRound, Lamp, LayoutGrid, Lightbulb, Mail, MapPin, MessageCircle, Navigation, Sparkles, SquareTerminal, Workflow, type LucideIcon } from "lucide-react";

// Plain data, no stores or API client: the Passwords page's own dock
// (passwords/ui/PromptlyNav.tsx) reads it too.

/** An app that can sit in the dock: a built-in one or an added Item Store app. */
export interface NavApp {
  id: string;
  name: string;
  icon: string;
  /** Its icon: white on the app's colour, or plain grey (``nav_app_icons``). */
  glyph: LucideIcon;
  to: string;
  /** A few plain words under the tile on the Apps page. */
  blurb?: string;
}

/** Apps that are part of Promptly itself (not file-backed items). */
export const BUILT_IN_APPS: NavApp[] = [
  { id: "rooms", name: "Rooms", icon: "/item-icons/rooms-192.png", glyph: MessageCircle, to: "/rooms", blurb: "Family messages" },
  { id: "calendar", name: "Calendar", icon: "/item-icons/calendar-192.png", glyph: CalendarDays, to: "/calendar", blurb: "Shared calendar" },
  { id: "maps", name: "Maps", icon: "/item-icons/maps-192.png", glyph: Navigation, to: "/maps", blurb: "Directions" },
  { id: "mail", name: "Mail", icon: "/item-icons/mail-192.png", glyph: Mail, to: "/mail", blurb: "Your email" },
  // Its own page: the route in App.tsx turns this into a full page load.
  { id: "passwords", name: "Passwords", icon: "/item-icons/passwords-192.png", glyph: KeyRound, to: "/passwords", blurb: "Logins, kept safe" },
  // Forms: a home page of your forms (each form is a file in Files).
  { id: "forms", name: "Forms", icon: "/item-icons/forms-192.png", glyph: ClipboardList, to: "/forms", blurb: "Sign-ups & surveys" },
  // Notes (Keep-style notes and lists).
  { id: "notes", name: "Notes", icon: "/item-icons/notes-192.png", glyph: Lightbulb, to: "/notes", blurb: "Notes & lists" },
  // Clock: timers, alarms and other places' time (frontend/src/clock).
  { id: "clock", name: "Clock", icon: "/item-icons/clock-192.png", glyph: AlarmClock, to: "/clock", blurb: "Timers & alarms" },
  // Study: an AI teacher for any subject you pick.
  { id: "study", name: "Study", icon: "/item-icons/study-192.png", glyph: GraduationCap, to: "/study", blurb: "Learn anything" },
  // Porch (shown only to people it's turned on for: useBuiltInApps)
  { id: "porch", name: "Porch", icon: "/item-icons/porch-192.png", glyph: House, to: "/porch", blurb: "Family news" },
  // Promptly Home (shown only once an admin has turned it on: useBuiltInApps)
  { id: "home", name: "Home", icon: "/item-icons/home-192.png", glyph: Lamp, to: "/home", blurb: "Lights & devices" },
];

/** Apps that are there only for some people. ``true`` means the server said
 *  yes; anything else (no, or not answered yet) hides the app. */
export interface AppGates {
  porch?: boolean;
  home?: boolean;
}

const GATED: (keyof AppGates)[] = ["porch", "home"];

export function visibleBuiltInApps(gates: AppGates): NavApp[] {
  return BUILT_IN_APPS.filter((a) => !GATED.includes(a.id as keyof AppGates) || gates[a.id as keyof AppGates] === true);
}

/** Promptly's own pages that behave like apps: in the dock and under All
 *  apps, but not on the Apps page (they can't be installed or taken away). */
export const CORE_APPS: NavApp[] = [
  { id: "chat", name: "Ask", icon: "", glyph: Sparkles, to: "/chat", blurb: "Promptly's AI, and your chats with it" },
  { id: "files", name: "Files", icon: "", glyph: FolderOpen, to: "/files", blurb: "Documents and folders" },
  { id: "photos", name: "Photos", icon: "", glyph: Images, to: "/photos", blurb: "Every picture" },
  { id: "workspaces", name: "Workspaces", icon: "", glyph: LayoutGrid, to: "/workspaces", blurb: "Projects with others" },
  { id: "places", name: "Places", icon: "", glyph: MapPin, to: "/places", blurb: "Everywhere you go" },
  { id: "automations", name: "AI tasks", icon: "", glyph: Workflow, to: "/automations", blurb: "Done for you, on time" },
  // Only while a computer of yours has it open.
  { id: "projects", name: "Projects", icon: "", glyph: SquareTerminal, to: "/projects", blurb: "On your own computer" },
];

/** Which of ``CORE_APPS`` this person has: pages they switched off in
 *  Settings, or may not use, are left out. */
export function visibleCoreApps(opts: { hidden?: readonly string[] | null; canAutomate: boolean; projects?: boolean }): NavApp[] {
  const hidden = new Set(opts.hidden ?? []);
  return CORE_APPS.filter((a) => {
    if (a.id === "projects") return opts.projects === true;
    if (a.id === "automations") return opts.canAutomate && !hidden.has("tasks");
    return !hidden.has(a.id);
  });
}

/** The order of All apps, and of what a new person's dock is filled from. */
const APP_ORDER = [
  "chat", "rooms", "calendar", "tasks", "mail", "notes", "files", "photos", "maps", "contacts", "recipes", "meals", "mealplan", "budget",
  "habits", "macros", "workout", "health", "trip", "study", "flashcards", "journal", "forms", "porch", "home", "passwords", "places", "workspaces", "automations", "projects",
];
export function inAppOrder<T extends { id: string }>(apps: T[]): T[] {
  const at = (id: string) => (APP_ORDER.includes(id) ? APP_ORDER.indexOf(id) : APP_ORDER.length);
  return [...apps].sort((a, b) => at(a.id) - at(b.id));
}

/** First in a saved list: "this is the whole dock". Without it the list is
 *  from before the dock, when Ask and Files had their own rows beside it. */
export const DOCK_MARK = "today";
const FIRST_DOCK = ["chat", "rooms", "calendar", "tasks", "notes", "photos", "files"];

/** The apps in the dock, in order, from ``settings.nav_apps``. */
export function dockIds(saved: readonly string[] | null | undefined): string[] {
  if (!saved) return FIRST_DOCK;
  if (saved[0] === DOCK_MARK) return saved.slice(1);
  return ["chat", ...saved.filter((id) => id !== "chat" && id !== "files"), "files"];
}

/** In a saved list: they took Rooms off the phone's bar themselves. */
const NO_ROOMS = "-rooms";

/** The apps of a phone's bar: as in the dock, but with Rooms always among the
 *  first two, because that's where the people are. A list from before it was
 *  there doesn't say they didn't want it; taking it off does. */
export function barApps(apps: NavApp[], pinned: readonly string[], all: readonly NavApp[]): NavApp[] {
  const rooms = all.find((a) => a.id === "rooms");
  if (!rooms || pinned.includes(NO_ROOMS) || apps.slice(0, 2).some((a) => a.id === "rooms")) return apps;
  const others = apps.filter((a) => a.id !== "rooms");
  return [...others.slice(0, 1), rooms, ...others.slice(1)];
}

/** How many of them there is room for, so that the bar has five places at
 *  most with the box and All apps, and the box can still say what it is. */
export const barFits = (width: number, live: boolean) => (width >= 390 && !live ? 3 : 2);

/** That list with an app put in the dock or taken off. */
export function toggled(pinned: readonly string[], id: string, on: boolean): string[] {
  const others = pinned.filter((k) => k !== id && k !== `-${id}`);
  return on ? [...others, id] : id === "rooms" ? [...others, NO_ROOMS] : others;
}
