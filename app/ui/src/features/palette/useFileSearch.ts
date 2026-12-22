import { useEffect, useState } from "react";
import { call, errorMessage } from "@/lib/engine";
import type { FileEntry, WorkspaceRef } from "@/protocol";

/** Wait this long after the last keystroke before asking the engine. */
export const FILE_SEARCH_DEBOUNCE_MS = 120;
/** At most this many files are listed. */
export const FILE_LIMIT = 50;

interface Held extends FileSearch {
  forKey: string;
}

export interface FileSearch {
  entries: FileEntry[];
  /** A search is under way (the previous entries stay on screen meanwhile). */
  loading: boolean;
  error: string | null;
}

/**
 * `files.search` for quick-open: debounced, and the previous search is aborted when the text
 * changes. The entries of the last finished search stay until a newer one finishes, so the
 * list does not flash empty while typing.
 */
export function useFileSearch(workspace: WorkspaceRef | null, text: string, enabled: boolean): FileSearch {
  const key = workspace ? (workspace.kind === "thread" ? `t:${workspace.thread_id}` : `p:${workspace.project_id}`) : "";
  const [held, setState] = useState<Held>({ entries: [], loading: false, error: null, forKey: key });

  useEffect(() => {
    if (!enabled || !workspace) return;
    const ctl = new AbortController();
    setState((s) => (s.loading ? s : { ...s, loading: true }));
    const timer = setTimeout(() => {
      call("files.search", { workspace, query: text, limit: FILE_LIMIT, include_dirs: false }, { signal: ctl.signal })
        .then((r) => {
          if (!ctl.signal.aborted) setState({ entries: r.entries.filter((e) => !e.is_dir), loading: false, error: null, forKey: key });
        })
        .catch((e: unknown) => {
          if (ctl.signal.aborted) return;
          setState((s) => ({ ...s, loading: false, error: errorMessage(e) }));
        });
    }, text ? FILE_SEARCH_DEBOUNCE_MS : 0);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
    // `workspace` is identified by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, text, enabled]);

  return held.forKey === key ? held : { entries: [], loading: enabled && !!workspace, error: null };
}
