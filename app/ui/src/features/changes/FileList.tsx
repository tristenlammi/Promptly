import { useVirtualizer } from "@tanstack/react-virtual";
import { Check, ChevronRight, Folder } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { cn } from "@/lib/cn";
import type { ChangeKind } from "@/protocol";
import type { ListEntry } from "./tree";

const ROW = 24;

const kindMark: Record<ChangeKind, { letter: string; className: string; label: string }> = {
  added: { letter: "A", className: "text-success-text", label: "added" },
  modified: { letter: "M", className: "text-warning-text", label: "modified" },
  deleted: { letter: "D", className: "text-danger-text", label: "deleted" },
  renamed: { letter: "R", className: "text-info-text", label: "renamed" },
};

export function ChangeMark({ kind, className }: { kind: ChangeKind; className?: string }) {
  const m = kindMark[kind];
  return (
    <span title={m.label} aria-label={m.label} className={cn("w-3 shrink-0 text-center font-mono text-2xs font-semibold", m.className, className)}>
      {m.letter}
    </span>
  );
}

export function Counts({ added, removed, className }: { added: number; removed: number; className?: string }) {
  return (
    <span className={cn("flex shrink-0 gap-1 font-mono text-2xs tabular-nums", className)}>
      {added ? <span className="text-diff-add-fg">+{added}</span> : null}
      {removed ? <span className="text-diff-del-fg">−{removed}</span> : null}
    </span>
  );
}

/**
 * The changed files: a tree or a flat list, driven by the keyboard (j/k or arrows to move,
 * Enter to open, ←/→ to fold folders, v to mark viewed, / to filter).
 */
export function FileList({
  entries,
  mode,
  active,
  onActive,
  onOpen,
  onToggleDir,
  collapsedDirs,
  isViewed,
  onToggleViewed,
  onFocusFilter,
  className,
}: {
  entries: ListEntry[];
  mode: "flat" | "tree";
  /** The highlighted entry's path. */
  active: string | null;
  onActive: (path: string) => void;
  onOpen: (path: string) => void;
  onToggleDir: (path: string, open?: boolean) => void;
  collapsedDirs: ReadonlySet<string>;
  isViewed: (path: string) => boolean;
  onToggleViewed: (path: string) => void;
  onFocusFilter: () => void;
  className?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW,
    overscan: 12,
    initialRect: { width: 300, height: 400 },
  });
  const activeIndex = entries.findIndex((e) => e.path === active && (e.type === "file" || mode === "tree"));

  useEffect(() => {
    if (activeIndex >= 0) v.scrollToIndex(activeIndex, { align: "auto" });
  }, [activeIndex, v]);

  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const go = (i: number) => {
      e.preventDefault();
      const x = entries[Math.max(0, Math.min(entries.length - 1, i))];
      if (x) onActive(x.path);
    };
    const cur = entries[activeIndex];
    switch (e.key) {
      case "ArrowDown":
      case "j":
        go(activeIndex < 0 ? 0 : activeIndex + 1);
        break;
      case "ArrowUp":
      case "k":
        go(activeIndex < 0 ? 0 : activeIndex - 1);
        break;
      case "Home":
        go(0);
        break;
      case "End":
        go(entries.length - 1);
        break;
      case "Enter":
        e.preventDefault();
        if (cur?.type === "file") onOpen(cur.path);
        else if (cur?.type === "dir") onToggleDir(cur.path);
        break;
      case "ArrowRight":
      case "l":
        if (cur?.type === "dir") {
          e.preventDefault();
          if (collapsedDirs.has(cur.path)) onToggleDir(cur.path, true);
          else go(activeIndex + 1);
        }
        break;
      case "ArrowLeft":
      case "h":
        if (!cur) break;
        e.preventDefault();
        if (cur.type === "dir" && !collapsedDirs.has(cur.path)) onToggleDir(cur.path, false);
        else {
          // To the folder that holds it.
          for (let i = activeIndex - 1; i >= 0; i--) {
            const x = entries[i]!;
            if (x.type === "dir" && x.depth < cur.depth) {
              onActive(x.path);
              break;
            }
          }
        }
        break;
      case "v":
        if (cur?.type === "file") {
          e.preventDefault();
          onToggleViewed(cur.path);
        }
        break;
      case "/":
        e.preventDefault();
        onFocusFilter();
        break;
    }
  };

  return (
    <div
      ref={scrollRef}
      role={mode === "tree" ? "tree" : "listbox"}
      aria-label="Changed files"
      tabIndex={0}
      onKeyDown={onKey}
      aria-activedescendant={activeIndex >= 0 ? `chg-entry-${activeIndex}` : undefined}
      className={cn("relative overflow-auto focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent-border focus-visible:ring-inset", className)}
    >
      <div style={{ height: v.getTotalSize() }} className="relative">
        {v.getVirtualItems().map((vi) => {
          const e = entries[vi.index]!;
          const isActive = vi.index === activeIndex;
          const pad = 6 + e.depth * 12;
          const common = {
            id: `chg-entry-${vi.index}`,
            "data-path": e.path,
            "aria-selected": isActive,
            style: { transform: `translateY(${vi.start}px)`, height: ROW, paddingLeft: pad },
            className: cn(
              "absolute left-0 top-0 flex w-full cursor-default select-none items-center gap-1.5 pr-2 text-sm",
              isActive ? "bg-active text-fg" : "text-fg-muted hover:bg-hover",
            ),
          };
          if (e.type === "dir") {
            const open = !collapsedDirs.has(e.path);
            return (
              <div
                key={`d:${e.path}`}
                {...common}
                role="treeitem"
                aria-expanded={open}
                aria-level={e.depth + 1}
                onClick={() => {
                  onActive(e.path);
                  onToggleDir(e.path);
                }}
              >
                <ChevronRight className={cn("size-3 shrink-0 text-fg-subtle transition-transform", open && "rotate-90")} />
                <Folder className="size-3.5 shrink-0 text-fg-subtle" />
                <span className="min-w-0 flex-1 truncate">{e.name}</span>
                <Counts added={e.added} removed={e.removed} className="opacity-70" />
              </div>
            );
          }
          const viewed = isViewed(e.path);
          return (
            <div
              key={`f:${e.path}`}
              {...common}
              role={mode === "tree" ? "treeitem" : "option"}
              aria-level={mode === "tree" ? e.depth + 1 : undefined}
              onClick={() => {
                onActive(e.path);
                onOpen(e.path);
              }}
              title={e.file.old_path ? `${e.file.old_path} → ${e.path}` : e.path}
            >
              {mode === "tree" ? <span className="w-3 shrink-0" /> : null}
              <ChangeMark kind={e.file.change} />
              <span className={cn("min-w-0 truncate", e.file.change === "deleted" && "line-through decoration-fg-subtle", viewed && "text-fg-subtle")}>{e.name}</span>
              {mode === "flat" && e.dir ? <span className="min-w-0 flex-1 truncate text-xs text-fg-subtle">{e.dir}</span> : <span className="flex-1" />}
              {viewed ? <Check className="size-3 shrink-0 text-success-text" aria-label="viewed" /> : null}
              {e.file.binary ? <span className="text-2xs text-fg-subtle">bin</span> : <Counts added={e.file.added} removed={e.file.removed} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
