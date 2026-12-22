import { ChevronRight } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type Ref } from "react";
import { cn } from "@/lib/cn";
import { entryIcon } from "../icons";
import { toggleExpanded } from "../store";
import { VirtualRows } from "../VirtualRows";
import { MARK_STYLE, type GitMarks } from "./gitMarks";
import type { TreeRow } from "./useFileTree";

export const ROW_HEIGHT = 24;

interface Props {
  memoryKey: string;
  rows: TreeRow[];
  /** The file shown in the viewer. */
  activePath: string | null;
  marks: GitMarks;
  onOpen: (path: string) => void;
  scrollRef?: Ref<HTMLDivElement>;
}

/**
 * The tree: a flat, virtualised list of rows with the keyboard model of a tree view (arrows,
 * Left/Right to collapse and expand, Enter to open, type-ahead by name).
 */
export function FileTree({ memoryKey, rows, activePath, marks, onOpen, scrollRef }: Props) {
  const [cursorPath, setCursorPath] = useState<string | null>(null);
  const typed = useRef({ text: "", at: 0 });

  const indexOfPath = (p: string | null) => (p === null ? -1 : rows.findIndex((r) => r.kind === "entry" && r.entry.path === p));
  let cursor = indexOfPath(cursorPath);

  const isEntry = (i: number) => rows[i]?.kind === "entry";
  const step = (from: number, dir: 1 | -1) => {
    for (let i = from + dir; i >= 0 && i < rows.length; i += dir) if (isEntry(i)) return i;
    return from;
  };
  const move = (i: number) => {
    const r = rows[i];
    if (r?.kind === "entry") setCursorPath(r.entry.path);
  };

  const activate = (i: number) => {
    const r = rows[i];
    if (r?.kind !== "entry") return;
    setCursorPath(r.entry.path);
    if (r.entry.is_dir) toggleExpanded(memoryKey, r.entry.path);
    else onOpen(r.entry.path);
  };

  /** Focusing the tree puts the cursor on the open file, or the first entry. */
  const onFocus = () => {
    if (cursor >= 0) return;
    const open = indexOfPath(activePath);
    const first = rows.findIndex((_, i) => isEntry(i));
    move(open >= 0 ? open : first);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (cursor < 0) cursor = rows.findIndex((_, i) => isEntry(i));
    const cur = rows[cursor];
    const curEntry = cur?.kind === "entry" ? cur : null;
    let handled = true;
    switch (e.key) {
      case "ArrowDown":
        move(step(cursor, 1));
        break;
      case "ArrowUp":
        move(step(cursor, -1));
        break;
      case "Home":
        move(step(-1, 1));
        break;
      case "End":
        move(step(rows.length, -1));
        break;
      case "ArrowRight":
        if (curEntry?.entry.is_dir) {
          if (!curEntry.expanded) toggleExpanded(memoryKey, curEntry.entry.path, true);
          else if (isEntry(cursor + 1)) move(cursor + 1);
        }
        break;
      case "ArrowLeft":
        if (curEntry?.entry.is_dir && curEntry.expanded) toggleExpanded(memoryKey, curEntry.entry.path, false);
        else if (curEntry) {
          for (let i = cursor - 1; i >= 0; i--) {
            const r = rows[i];
            if (r?.kind === "entry" && r.depth < curEntry.depth) {
              move(i);
              break;
            }
          }
        }
        break;
      case "Enter":
      case " ":
        activate(cursor);
        break;
      default:
        if (e.key.length === 1 && e.key !== " ") {
          const now = Date.now();
          const t = typed.current;
          t.text = now - t.at > 700 ? e.key.toLowerCase() : t.text + e.key.toLowerCase();
          t.at = now;
          // A repeated first letter cycles through names; a longer word narrows the match.
          const start = t.text.length === 1 ? cursor + 1 : cursor;
          const n = rows.length;
          for (let k = 0; k < n; k++) {
            const i = (start + k) % n;
            const r = rows[i];
            if (r?.kind === "entry" && r.entry.name.toLowerCase().startsWith(t.text)) {
              move(i);
              break;
            }
          }
        } else handled = false;
    }
    if (handled) e.preventDefault();
  };

  return (
    <VirtualRows
      rows={rows}
      rowHeight={ROW_HEIGHT}
      cursor={cursor}
      idPrefix="ft"
      role="tree"
      label="Files"
      className="h-full"
      scrollRef={scrollRef}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      rowKey={(r) => (r.kind === "entry" ? r.entry.path : r.id)}
      renderRow={(r, i) => {
        if (r.kind === "note") {
          return (
            <div
              role="none"
              className={cn("flex h-full items-center truncate text-xs", r.tone === "error" ? "text-danger-text" : "text-fg-subtle")}
              style={{ paddingLeft: 8 + r.depth * 12 + 18 }}
            >
              <span className="truncate" title={r.text}>
                {r.text}
              </span>
            </div>
          );
        }
        const { entry, depth, expanded } = r;
        const mark = entry.is_dir ? undefined : marks.files.get(entry.path);
        const dirty = entry.is_dir && marks.dirs.has(entry.path);
        const style = mark ? MARK_STYLE[mark] : undefined;
        return (
          <div
            id={`ft-${i}`}
            role="treeitem"
            aria-level={depth + 1}
            aria-expanded={entry.is_dir ? expanded : undefined}
            aria-selected={activePath === entry.path}
            title={entry.path}
            data-cursor={cursor === i || undefined}
            onClick={() => activate(i)}
            className={cn(
              "flex h-full cursor-default items-center gap-1.5 pr-2 text-sm [&_svg]:size-3.5 [&_svg]:shrink-0",
              activePath === entry.path ? "bg-active text-fg" : "hover:bg-hover",
              cursor === i && "bg-hover shadow-[inset_2px_0_0_var(--accent)]",
              entry.ignored ? "text-fg-subtle opacity-70" : (style?.text ?? "text-fg-muted"),
            )}
            style={{ paddingLeft: 8 + depth * 12 }}
          >
            {entry.is_dir ? <ChevronRight className={cn("text-fg-subtle transition-transform", expanded && "rotate-90")} /> : <span className="w-3.5 shrink-0" />}
            <span className={cn(entry.is_dir ? "text-fg-subtle" : style?.text)}>{entryIcon(entry.name, entry.is_dir, expanded)}</span>
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
            {style ? (
              <span className={cn("text-2xs font-medium", style.text)} aria-label={style.label}>
                {style.letter}
              </span>
            ) : dirty ? (
              <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-label="contains changes" />
            ) : null}
          </div>
        );
      }}
    />
  );
}
