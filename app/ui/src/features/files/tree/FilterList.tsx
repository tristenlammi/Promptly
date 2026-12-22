import { useEffect, useState } from "react";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { cn } from "@/lib/cn";
import type { FileEntry, WorkspaceRef } from "@/protocol";
import { entryIcon } from "../icons";
import { parentOf } from "../paths";
import { VirtualRows } from "../VirtualRows";
import { MARK_STYLE, type GitMarks } from "./gitMarks";
import { ROW_HEIGHT } from "./FileTree";

const DEBOUNCE_MS = 160;
const SEARCH_LIMIT = 100;

export interface SearchState {
  status: "idle" | "loading" | "ready" | "error";
  entries: FileEntry[];
  error: string | null;
}

/**
 * `files.search` (fuzzy on the path) for what is typed in the filter box: debounced, and a
 * search that is still running when the text changes is cancelled.
 */
export function useFileSearch(workspace: WorkspaceRef, query: string): SearchState {
  const q = query.trim();
  const [state, setState] = useState<SearchState & { forQuery: string }>({ status: "idle", entries: [], error: null, forQuery: "" });
  useEffect(() => {
    if (!q) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      setState((s) => ({ ...s, status: "loading", forQuery: q }));
      call("files.search", { workspace, query: q, limit: SEARCH_LIMIT, include_dirs: false }, { signal: ctl.signal }).then(
        (r) => setState({ status: "ready", entries: r.entries, error: null, forQuery: q }),
        (e: unknown) => {
          if (ctl.signal.aborted) return;
          setState({ status: "error", entries: [], error: errorMessage(e), forQuery: q });
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q, workspace]);
  if (!q) return { status: "idle", entries: [], error: null };
  return state;
}

interface Props {
  entries: FileEntry[];
  cursor: number;
  activePath: string | null;
  marks: GitMarks;
  onOpen: (path: string) => void;
  onCursor: (i: number) => void;
}

/** The fuzzy results: file name, then its folder dimmed. The cursor is driven from the filter box. */
export function FilterList({ entries, cursor, activePath, marks, onOpen, onCursor }: Props) {
  return (
    <VirtualRows
      rows={entries}
      rowHeight={ROW_HEIGHT}
      cursor={cursor}
      idPrefix="fs"
      role="listbox"
      label="Matching files"
      className="h-full"
      rowKey={(e) => e.path}
      renderRow={(e, i) => {
        const dir = parentOf(e.path);
        const mark = marks.files.get(e.path);
        const style = mark ? MARK_STYLE[mark] : undefined;
        return (
          <div
            id={`fs-${i}`}
            role="option"
            aria-selected={activePath === e.path}
            title={e.path}
            onClick={() => {
              onCursor(i);
              if (!e.is_dir) onOpen(e.path);
            }}
            className={cn(
              "flex h-full cursor-default items-center gap-1.5 px-2 text-sm [&_svg]:size-3.5 [&_svg]:shrink-0",
              activePath === e.path ? "bg-active" : "hover:bg-hover",
              cursor === i && "bg-hover shadow-[inset_2px_0_0_var(--accent)]",
              style?.text ?? "text-fg-muted",
            )}
          >
            <span className="text-fg-subtle">{entryIcon(e.name, e.is_dir)}</span>
            <span className="shrink-0 truncate">{e.name}</span>
            {dir ? <span className="min-w-0 flex-1 truncate text-xs text-fg-subtle">{dir}</span> : <span className="flex-1" />}
            {style ? <span className={cn("text-2xs font-medium", style.text)}>{style.letter}</span> : null}
          </div>
        );
      }}
    />
  );
}
