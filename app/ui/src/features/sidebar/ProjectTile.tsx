import { useState } from "react";
import { cn } from "@/lib/cn";
import type { Project } from "@/protocol";
import { useProjectIcon } from "./projectIcon";

/** Written out whole so Tailwind finds them. */
const FILLS = ["bg-tile-1", "bg-tile-2", "bg-tile-3", "bg-tile-4", "bg-tile-5", "bg-tile-6"];

/** The same colour for a project every time, from its id: renaming or moving it changes nothing. */
function fillOf(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return FILLS[h % FILLS.length]!;
}

/**
 * A project's mark, to find it by without reading: its own icon, which the app finds in its
 * files, or the first letter of its name on its own colour.
 */
export function ProjectTile({ project, size = "md", there = null }: { project: Pick<Project, "id" | "name" | "icon">; size?: "sm" | "md"; there?: string | null }) {
  const icon = useProjectIcon(project, there);
  // A file that is no picture the page can draw.
  const [broken, setBroken] = useState<string | null>(null);
  const shape = size === "md" ? "size-8 rounded-[9px] text-md" : "size-5 rounded-[6px] text-xs";
  if (icon && icon !== broken)
    return (
      // On a light plate in either theme: icons are drawn for a page or a home screen.
      <span aria-hidden data-project-tile="icon" className={cn("flex shrink-0 items-center justify-center overflow-hidden bg-white ring-1 ring-inset ring-black/10", shape)}>
        <img src={icon} alt="" draggable={false} className="size-full object-contain" onError={() => setBroken(icon)} />
      </span>
    );
  const letter = Array.from(project.name.replace(/^[^\p{L}\p{N}]+/u, ""))[0] ?? "?";
  return (
    <span aria-hidden data-project-tile className={cn("flex shrink-0 items-center justify-center font-semibold uppercase text-white", shape, fillOf(project.id))}>
      {letter}
    </span>
  );
}
