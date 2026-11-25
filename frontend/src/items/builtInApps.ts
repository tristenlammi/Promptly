import { CalendarDays, ClipboardList, FolderGit2, GraduationCap, House, KeyRound, Lamp, Lightbulb, Mail, MessageCircle, Navigation, type LucideIcon } from "lucide-react";

// Plain data, no stores or API client: the Passwords page's copy of the
// sidebar (passwords/ui/PromptlyNav.tsx) reads it too.

/** An app that can sit in the sidebar: a built-in one or an added Item Store app. */
export interface NavApp {
  id: string;
  name: string;
  icon: string;
  /** The line icon used when the sidebar shows simple icons. */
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
  // Study: an AI teacher for any subject you pick.
  { id: "study", name: "Study", icon: "/item-icons/study-192.png", glyph: GraduationCap, to: "/study", blurb: "Learn anything" },
  // Porch (shown only to people it's turned on for: useBuiltInApps)
  { id: "porch", name: "Porch", icon: "/item-icons/porch-192.png", glyph: House, to: "/porch", blurb: "Family news" },
  // Promptly Home (shown only once an admin has turned it on: useBuiltInApps)
  { id: "home", name: "Home", icon: "/item-icons/home-192.png", glyph: Lamp, to: "/home", blurb: "Lights & devices" },
  // Projects (shown only to admins, and only once it is turned on: useBuiltInApps)
  { id: "projects", name: "Projects", icon: "/item-icons/projects.svg", glyph: FolderGit2, to: "/projects", blurb: "AI in your own folders" },
];

/** Apps that are there only for some people. ``true`` means the server said
 *  yes; anything else (no, or not answered yet) hides the app. */
export interface AppGates {
  porch?: boolean;
  home?: boolean;
  projects?: boolean;
}

const GATED: (keyof AppGates)[] = ["porch", "home", "projects"];

export function visibleBuiltInApps(gates: AppGates): NavApp[] {
  return BUILT_IN_APPS.filter((a) => !GATED.includes(a.id as keyof AppGates) || gates[a.id as keyof AppGates] === true);
}
