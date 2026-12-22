import { useEffect, useState } from "react";
import { call } from "@/lib/engine";
import { errorMessage, isEngineError } from "@/lib/engine/types";
import type { FileEntry } from "@/protocol";

export const MENTION_DEBOUNCE_MS = 120;
const LIMIT = 30;

export interface MentionSearch {
  entries: FileEntry[];
  loading: boolean;
  error: string | null;
}

/**
 * Files and folders of the thread's workspace matching `query` (`files.search`), while
 * `active`. Waits for typing to pause; a newer query cancels the one in flight.
 */
export function useMentionSearch(threadId: string, query: string | null): MentionSearch {
  const [state, setState] = useState<MentionSearch & { query: string | null }>({ entries: [], loading: false, error: null, query: null });

  useEffect(() => {
    if (query === null) return;
    const ctrl = new AbortController();
    setState((s) => ({ ...s, loading: true, error: null }));
    const timer = setTimeout(() => {
      call(
        "files.search",
        { workspace: { kind: "thread", thread_id: threadId }, query, limit: LIMIT, include_dirs: true },
        { signal: ctrl.signal, timeoutMs: 10_000 },
      ).then(
        (res) => setState({ entries: res.entries, loading: false, error: null, query }),
        (e) => {
          if (ctrl.signal.aborted || (isEngineError(e) && e.code === "aborted")) return;
          setState({ entries: [], loading: false, error: errorMessage(e), query });
        },
      );
    }, MENTION_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [threadId, query]);

  if (query === null) return { entries: [], loading: false, error: null };
  return { entries: state.entries, loading: state.loading, error: state.error };
}
