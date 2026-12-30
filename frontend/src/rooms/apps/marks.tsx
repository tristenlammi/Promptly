/**
 * The small round mark of each app: the only place in the page that knows
 * one app from another. Simple line drawings of our own, not the companies'
 * logos. An app without one gets its first letter.
 */
import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/utils/cn";

const ART: Record<string, { colour: string; draw: ReactNode }> = {
  rooms: { colour: "#5b5fe0", draw: <path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5z" /> },
  messenger: { colour: "#a03bf5", draw: <path d="M13.5 3 5 14h6l-.5 7L19 10h-6z" /> },
  mail: { colour: "#C96A45", draw: <path d="M3 6.5h18v11H3zM3.5 7l8.5 6.5L20.5 7" /> },
};
const PLAIN = "#5b6472";

export function AppMark({ app, name, size = 34, className }: { app: string; name: string; size?: number; className?: string }) {
  const art = ART[app];
  return (
    <span className={cn("app-mark rm-mark", className)} style={{ width: size, height: size, "--mark": art?.colour ?? PLAIN } as CSSProperties} aria-hidden>
      {art ? (
        <svg viewBox="0 0 24 24" width={Math.round(size * 0.56)} height={Math.round(size * 0.56)} fill="none" stroke="currentColor" strokeWidth={size < 24 ? 2.6 : 2} strokeLinecap="round" strokeLinejoin="round">
          {art.draw}
        </svg>
      ) : (
        <b style={{ fontSize: size * 0.46 }}>{(name || "?").slice(0, 1).toUpperCase()}</b>
      )}
    </span>
  );
}
