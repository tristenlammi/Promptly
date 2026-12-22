import { useEffect, useState } from "react";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { GrepMatch, WorkspaceRef } from "@/protocol";

export const GREP_LIMIT = 300;
const DEBOUNCE_MS = 300;

export interface GrepOptions {
  query: string;
  regex: boolean;
  caseSensitive: boolean;
}

export interface GrepState {
  status: "idle" | "loading" | "ready" | "error";
  matches: GrepMatch[];
  truncated: boolean;
  /** The engine's sentence, e.g. for a regular expression that does not parse. */
  error: string | null;
}

const IDLE: GrepState = { status: "idle", matches: [], truncated: false, error: null };

/** `files.grep` for the options, debounced; a search still running when they change is cancelled. */
export function useGrep(workspace: WorkspaceRef, { query, regex, caseSensitive }: GrepOptions): GrepState {
  const [state, setState] = useState<GrepState>(IDLE);
  const empty = query === "";
  useEffect(() => {
    if (empty) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      setState((s) => ({ ...s, status: "loading", error: null }));
      call("files.grep", { workspace, query, regex, case_sensitive: caseSensitive, limit: GREP_LIMIT }, { signal: ctl.signal }).then(
        (r) => setState({ status: "ready", matches: r.matches, truncated: r.truncated, error: null }),
        (e: unknown) => {
          if (ctl.signal.aborted) return;
          setState({ status: "error", matches: [], truncated: false, error: errorMessage(e) });
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [workspace, query, regex, caseSensitive, empty]);
  return empty ? IDLE : state;
}

/** Where the query occurs in a line, as [start, end) pairs (at most 20). Empty when it cannot be worked out here. */
export function markRanges(text: string, { query, regex, caseSensitive }: GrepOptions): [number, number][] {
  const out: [number, number][] = [];
  if (!query) return out;
  if (regex) {
    let re: RegExp;
    try {
      re = new RegExp(query, caseSensitive ? "g" : "gi");
    } catch {
      return out;
    }
    for (const m of text.matchAll(re)) {
      if (m[0].length > 0) out.push([m.index, m.index + m[0].length]);
      if (out.length >= 20) break;
    }
    return out;
  }
  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  let from = 0;
  while (out.length < 20) {
    const i = hay.indexOf(needle, from);
    if (i < 0) break;
    out.push([i, i + needle.length]);
    from = i + Math.max(1, needle.length);
  }
  return out;
}
