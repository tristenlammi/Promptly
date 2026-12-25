import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";

import { cn } from "@/utils/cn";

import { useOpenComputers } from "./computers";
import { hasPhoneBrowser, lastPlace, openPhoneBrowser, useStrip, useSwitchOn } from "./phoneBrowser";

type Side = "promptly" | "projects";

/** Promptly's mark, "P", and Projects', a P with ">" cut out of it: the drawings of their icons. */
function PromptlyMark() {
  return (
    <svg aria-hidden viewBox="0 0 512 512" className="h-3.5 w-3.5 shrink-0">
      <rect width="512" height="512" rx="119" fill="#D97757" />
      <rect x="158" y="112" width="64" height="288" rx="20" fill="#fff" />
      <path fillRule="evenodd" d="M222 124h50a90 90 0 0 1 0 180h-50v-36h50a54 54 0 0 0 0-108h-50z" fill="#fff" />
    </svg>
  );
}

export function ProjectsMark({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 512 512" className={cn("shrink-0", className)}>
      <rect width="512" height="512" rx="119" fill="#D97757" />
      <path d="M164 92h104a122 122 0 0 1 0 244h-32v42a46 46 0 0 1-92 0V112a20 20 0 0 1 20-20z" fill="#fff" />
      <path d="M236 164l50 50-50 50" fill="none" stroke="#D97757" strokeWidth={46} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function BrowserMark() {
  return (
    <svg aria-hidden viewBox="0 0 512 512" className="h-3.5 w-3.5 shrink-0">
      <rect width="512" height="512" rx="119" fill="#D97757" />
      <g fill="none" stroke="#fff" strokeWidth={34}>
        <circle cx="256" cy="256" r="143" />
        <ellipse cx="256" cy="256" rx="60" ry="143" />
        <path d="M113 256h286" />
      </g>
    </svg>
  );
}

/** The switch between Promptly and Projects, as the Promptly desktop app has it at its top. In
 *  the Android app its browser is there too. */
export function SidesSwitch({ side, projects = true, className }: { side: Side; projects?: boolean; className?: string }) {
  const navigate = useNavigate();
  const browser = useSwitchOn();
  const phone = hasPhoneBrowser();
  const one = (to: Side | "browser", label: string, mark: ReactNode) => (
    <button
      type="button"
      aria-pressed={side === to}
      onClick={() => {
        if (to === "browser") openPhoneBrowser(side, projects);
        else if (side !== to) navigate(to === "projects" ? "/projects" : lastPlace());
      }}
      className={cn(
        "inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium",
        // In the Android app it is drawn 36px high, and takes a finger over the 48px of its strip.
        phone ? "relative h-[30px] before:absolute before:inset-x-0 before:-inset-y-[9px] before:content-['']" : "h-7 transition [@media(pointer:coarse)]:h-9",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]",
        side === to ? "bg-[var(--surface)] text-[var(--text)] shadow-sm dark:bg-[#433D35]" : "text-[var(--text-muted)] [@media(hover:hover)]:hover:text-[var(--text)]"
      )}
    >
      {mark}
      {label}
    </button>
  );
  return (
    <div role="group" aria-label={browser ? "Promptly, Projects or Browser" : "Promptly or Projects"} className={cn("flex items-center gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-0.5 dark:bg-[var(--bg)]", className)}>
      {one("promptly", "Promptly", <PromptlyMark />)}
      {projects && one("projects", "Projects", <ProjectsMark />)}
      {browser && one("browser", "Browser", <BrowserMark />)}
    </div>
  );
}

/** In Promptly's sidebar: there while one of the person's computers has its projects open to them,
 *  and in the Android app on the pages without the strip on top. */
export function SidebarSides() {
  const { computers } = useOpenComputers();
  const strip = useStrip();
  const on = useSwitchOn();
  if (strip || (computers.length === 0 && !on)) return null;
  return (
    <div className="px-3 pb-3">
      <SidesSwitch side="promptly" projects={computers.length > 0} />
    </div>
  );
}
