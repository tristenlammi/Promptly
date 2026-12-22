import { File, Folder, Slash, Sparkles, Users } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Spinner } from "@/components/ui";
import { cn } from "@/lib/cn";

/** One row of the `@` or `/` list. */
export interface Suggestion {
  id: string;
  label: string;
  detail?: string;
  /** What to type after it, shown faintly beside the label ("[path]"). */
  hint?: string;
  /** A short word at the far end (where a skill comes from). */
  meta?: string;
  /** Heading of the run of rows it belongs to. */
  group?: string;
  kind: "file" | "folder" | "command" | "skill" | "helper";
}

const ICONS: Record<Suggestion["kind"], ReactNode> = {
  file: <File />,
  folder: <Folder />,
  command: <Slash />,
  skill: <Sparkles />,
  helper: <Users />,
};

/**
 * The list that opens above the message box for `@` and `/`. Focus stays in the text field,
 * which points at the active row with `aria-activedescendant`. Arrow keys and Enter are handled by the field.
 */
export function SuggestionMenu({
  id,
  label,
  items,
  active,
  loading,
  empty,
  onPick,
  onHover,
}: {
  id: string;
  label: string;
  items: Suggestion[];
  active: number;
  loading?: boolean;
  /** What to say when there is nothing. */
  empty: string;
  onPick: (i: number) => void;
  onHover: (i: number) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  let lastGroup: string | undefined;
  return (
    <div
      className="absolute inset-x-0 bottom-full z-30 mb-1.5 overflow-hidden rounded-lg border border-border bg-overlay shadow-lg animate-pop-in"
      onMouseDown={(e) => e.preventDefault()}
    >
      <div ref={listRef} id={id} role="listbox" aria-label={label} className="max-h-64 overflow-x-hidden overflow-y-auto p-1">
        {items.map((s, i) => {
          const heading = s.group && s.group !== lastGroup ? s.group : null;
          lastGroup = s.group;
          return (
            <div key={s.id}>
              {heading ? (
                <div className="px-2 pb-1 pt-1.5 text-2xs font-medium uppercase tracking-wide text-fg-subtle">{heading}</div>
              ) : null}
              <div
                id={`${id}-${i}`}
                data-index={i}
                role="option"
                aria-selected={i === active}
                onMouseMove={() => i !== active && onHover(i)}
                onClick={() => onPick(i)}
                className={cn(
                  "flex h-7 cursor-default select-none items-center gap-2 rounded-sm px-2 text-sm",
                  "[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-fg-subtle",
                  i === active && "bg-hover",
                )}
              >
                {ICONS[s.kind]}
                <span
                  className={cn(
                    "min-w-0 shrink truncate",
                    s.kind === "file" || s.kind === "folder" ? "font-mono text-xs" : "shrink-0 text-fg",
                  )}
                >
                  {s.label}
                </span>
                {s.hint ? <span className="shrink-0 font-mono text-2xs text-fg-subtle">{s.hint}</span> : null}
                {s.detail ? <span className="min-w-0 flex-1 truncate text-xs text-fg-subtle">{s.detail}</span> : <span className="flex-1" />}
                {s.meta ? <span className="shrink-0 rounded-xs bg-subtle px-1 text-2xs text-fg-subtle">{s.meta}</span> : null}
              </div>
            </div>
          );
        })}
        {!items.length ? (
          <div className="flex h-7 items-center gap-2 px-2 text-xs text-fg-subtle" role="status">
            {loading ? <Spinner size="xs" label="Searching" /> : null}
            {loading ? "Searching…" : empty}
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-3 border-t border-border-subtle px-2.5 py-1 text-2xs text-fg-subtle">
        <span>↑↓ to move</span>
        <span>Enter or Tab to pick</span>
        <span>Esc to close</span>
      </div>
    </div>
  );
}
