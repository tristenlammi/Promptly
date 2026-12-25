import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";

import { projectsIsItsOwnApp } from "@/rtc/voice/androidApp";
import { cn } from "@/utils/cn";

import { useOpenComputers } from "./computers";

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

/** The switch between Promptly and Projects, as the Promptly desktop app has it at its top. */
export function SidesSwitch({ side, className }: { side: Side; className?: string }) {
  const navigate = useNavigate();
  const one = (to: Side, label: string, mark: ReactNode) => (
    <button
      type="button"
      aria-pressed={side === to}
      onClick={() => {
        if (side !== to) navigate(to === "projects" ? "/projects" : "/chat");
      }}
      className={cn(
        "inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium transition [@media(pointer:coarse)]:h-9",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]",
        side === to ? "bg-[var(--surface)] text-[var(--text)] shadow-sm" : "text-[var(--text-muted)] hover:text-[var(--text)]"
      )}
    >
      {mark}
      {label}
    </button>
  );
  return (
    <div role="group" aria-label="Promptly or Projects" className={cn("flex items-center gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--hover)] p-0.5", className)}>
      {one("promptly", "Promptly", <PromptlyMark />)}
      {one("projects", "Projects", <ProjectsMark />)}
    </div>
  );
}

/** In Promptly's sidebar: there only while one of the person's computers has its projects open to them,
 *  and not on a phone where P Projects is an app of its own. */
export function SidebarSides() {
  const { computers } = useOpenComputers();
  if (computers.length === 0 || projectsIsItsOwnApp()) return null;
  return (
    <div className="px-3 pb-3">
      <SidesSwitch side="promptly" />
    </div>
  );
}
