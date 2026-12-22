import { X } from "lucide-react";
import { cn } from "@/lib/cn";
import { entryIcon } from "../icons";
import { baseName } from "../paths";

interface Props {
  tabs: string[];
  active: string | null;
  dirty: (path: string) => boolean;
  onSelect: (path: string) => void;
  onClose: (path: string) => void;
}

/** The open files. A dot instead of the close mark says there are unsaved changes. */
export function TabBar({ tabs, active, dirty, onSelect, onClose }: Props) {
  const names = tabs.map(baseName);
  return (
    <div role="tablist" aria-label="Open files" className="flex shrink-0 overflow-x-auto border-b border-border bg-sidebar [scrollbar-width:thin]">
      {tabs.map((path, i) => {
        const isActive = path === active;
        const isDirty = dirty(path);
        const name = names[i] ?? path;
        // Two open files with the same name show their folder too.
        const clash = names.filter((n) => n === name).length > 1;
        return (
          <div
            key={path}
            role="tab"
            aria-selected={isActive}
            tabIndex={isActive ? 0 : -1}
            title={path}
            onClick={() => onSelect(path)}
            onAuxClick={(e) => {
              if (e.button === 1) onClose(path);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                onSelect(path);
                e.preventDefault();
              } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
                if (next) onSelect(next);
                e.preventDefault();
              }
            }}
            className={cn(
              "group/tab flex h-8 max-w-[11rem] shrink-0 cursor-default items-center gap-1.5 border-r border-border-subtle pl-2.5 pr-1 text-sm focus-ring [&_svg]:size-3.5 [&_svg]:shrink-0",
              isActive ? "bg-canvas text-fg shadow-[inset_0_-2px_0_var(--accent)]" : "text-fg-muted hover:bg-hover",
            )}
          >
            <span className="text-fg-subtle">{entryIcon(name, false)}</span>
            <span className="min-w-0 truncate">
              {name}
              {clash ? <span className="ml-1 text-xs text-fg-subtle">{path.slice(0, path.length - name.length - 1).split("/").pop()}</span> : null}
            </span>
            <button
              type="button"
              aria-label={isDirty ? `Close ${name} (unsaved changes)` : `Close ${name}`}
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation();
                onClose(path);
              }}
              className="flex size-5 shrink-0 items-center justify-center rounded-sm text-fg-subtle hover:bg-active hover:text-fg"
            >
              {isDirty ? (
                <>
                  <span className="size-2 rounded-full bg-warning group-hover/tab:hidden" aria-hidden />
                  <X className="hidden group-hover/tab:block" />
                </>
              ) : (
                <X className={cn("touch-shown", !isActive && "opacity-0 group-hover/tab:opacity-100")} />
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}
