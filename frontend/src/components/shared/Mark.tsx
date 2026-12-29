import type { ComponentType, CSSProperties } from "react";

import { cn } from "@/utils/cn";

const TILES = ["var(--tile-1)", "var(--tile-2)", "var(--tile-3)", "var(--tile-4)", "var(--tile-5)", "var(--tile-6)"];

/** The same colour for the same name, everywhere and always. */
export function tileColour(name: string): string {
  let h = 7;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return TILES[h % TILES.length];
}

/**
 * A small coloured square that says which app or thing this is: an app's
 * icon in its own colour, or the first letter of something without one. This
 * is the only place where an app shows its colour.
 *
 *   <Mark icon={CalendarDays} colour={app.colour} size={22} />
 *   <Mark name="Shop site" />
 */
export function Mark({ icon: Icon, name = "", colour, size = 30, className }: { icon?: ComponentType<{ className?: string }>; name?: string; colour?: string; size?: number; className?: string }) {
  return (
    <span aria-hidden className={cn("ui-mark", className)} style={{ "--mark": `${size}px`, "--c": colour ?? tileColour(name) } as CSSProperties}>
      {Icon ? <Icon /> : (/[\p{L}\p{N}]/u.exec(name)?.[0] ?? "").toUpperCase()}
    </span>
  );
}
