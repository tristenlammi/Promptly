import { cn } from "@/lib/cn";
import type { Project } from "@/protocol";

/** Written out whole so Tailwind finds them. */
const FILLS = ["bg-tile-1", "bg-tile-2", "bg-tile-3", "bg-tile-4", "bg-tile-5", "bg-tile-6"];

/** The same colour for a project every time, from its id: renaming or moving it changes nothing. */
function fillOf(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return FILLS[h % FILLS.length]!;
}

/** A project's mark: the first letter of its name on its own colour, to find it by without reading. */
export function ProjectTile({ project, size = "md" }: { project: Pick<Project, "id" | "name">; size?: "sm" | "md" }) {
  const letter = Array.from(project.name.replace(/^[^\p{L}\p{N}]+/u, ""))[0] ?? "?";
  return (
    <span
      aria-hidden
      data-project-tile
      className={cn(
        "flex shrink-0 items-center justify-center font-semibold uppercase text-white",
        size === "md" ? "size-8 rounded-lg text-md" : "size-5 rounded-md text-xs",
        fillOf(project.id),
      )}
    >
      {letter}
    </span>
  );
}
