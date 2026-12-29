// What the dock is drawn with, in the main app (Dock.tsx) and on the Passwords
// page (passwords/ui/PromptlyNav.tsx), which runs none of the main app's
// stores, API client or router. So: props in, markup out. Keep it that way
// (passwords/tests/bundle-check.mjs fails if that page reaches the main app).
import type { ReactNode } from "react";

import { Count } from "@/components/shared/Count";
import { Mark } from "@/components/shared/Mark";
import { APP_COLOURS } from "@/items/appColours";
import type { NavApp } from "@/items/builtInApps";
import { badgeLabel } from "@/lib/countBadge";

import "./frame.css";

export type DockIcons = "color" | "line";

/** A window too low for names under the icons. */
export const isLow = () => window.innerHeight < 560;

/** A window with too little height for a dock beside the page. */
export const isTight = () => window.innerHeight < 480;

/** Names that are too long to stand under an icon. */
const SHORT: Record<string, string> = { tasks: "Tasks", health: "Health", meals: "Macros", trip: "Trips", boardgames: "Games" };
export const shortName = (app: Pick<NavApp, "id" | "name">) => SHORT[app.id] ?? app.name;

/** What a screen reader calls it: "Mail, 3 unread". */
export const dockLabel = (app: Pick<NavApp, "id" | "name">, n = 0) => (n > 0 ? `${app.name}, ${badgeLabel(app.id, n)}` : app.name);

/** An app's icon: white on its own colour, or plain grey. */
export function AppFace({ app, icons = "color", size = 44, n }: { app: Pick<NavApp, "id" | "name" | "glyph">; icons?: DockIcons; size?: number; n?: number }) {
  const Icon = app.glyph;
  return (
    <span className="dk-face" data-plain={icons === "line" || undefined}>
      {icons === "line" ? <Icon className="h-[21px] w-[21px]" aria-hidden /> : <Mark icon={Icon} name={app.name} colour={APP_COLOURS[app.id]} size={size} />}
      <Count n={n} corner />
    </span>
  );
}

/** A grey button of the dock itself: the board, all apps. */
export function PlainFace({ children, n }: { children: ReactNode; n?: number }) {
  return (
    <span className="dk-face" data-plain>
      {children}
      <Count n={n} corner />
    </span>
  );
}
