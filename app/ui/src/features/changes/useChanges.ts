import { useCallback, useEffect, useRef, useState } from "react";
import { call, on } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { DiffResult, FileDiff, WorkspaceRef } from "@/protocol";
import { useConnectionStore, workspaceKey } from "@/stores";
import { diffRequest, type ResolvedScope } from "./scope";
import { splitLines } from "@/components/ui/diff/rows";

/** A file's own diff, fetched when it is opened or scrolled into view. */
export interface PatchEntry {
  status: "loading" | "ready" | "error";
  diff: FileDiff | null;
  error: string | null;
  /** The workspace moved since it was fetched: fetch again when next shown. */
  stale: boolean;
}

/** A file's text on the new side, read to open the folds between hunks. */
export interface FileTextEntry {
  status: "loading" | "ready" | "unavailable";
  lines: string[] | null;
  reason: string | null;
}

interface State {
  key: string;
  status: "loading" | "ready" | "error";
  error: string | null;
  files: FileDiff[] | null;
  patches: Record<string, PatchEntry>;
  texts: Record<string, FileTextEntry>;
  refreshing: boolean;
}

/** Fetches at most this many patches at once; the rest wait for the next pass. */
const MAX_PARALLEL_PATCHES = 6;
/** Refresh at most this often while the workspace keeps changing. */
const EVENT_DEBOUNCE_MS = 300;

type Diffable = Extract<ResolvedScope, { source: "checkpoints" | "git" }>;

async function fetchDiff(scope: Diffable, threadId: string, workspace: WorkspaceRef, path: string | null, summaryOnly: boolean): Promise<DiffResult> {
  const req = diffRequest(scope, threadId, workspace, { path, summaryOnly });
  return req.method === "checkpoints.diff" ? call("checkpoints.diff", req.params) : call("git.diff", req.params);
}

function initial(key: string): State {
  return { key, status: "loading", error: null, files: null, patches: {}, texts: {}, refreshing: false };
}

/**
 * The changes of one scope: the list first (`summary_only`), then each file's patch on demand.
 * Follows the workspace: when files change on disk, a turn ends or the connection comes back,
 * only the list is fetched again and the patches already fetched are marked stale (fetched again
 * when next shown), so nothing re-downloads every patch on each event.
 */
export function useChanges(opts: {
  threadId: string;
  scope: ResolvedScope;
  workspace: WorkspaceRef;
  /** Another name for the same folder (the project's, when the thread works in it). */
  alsoWorkspace: WorkspaceRef | null;
  runningTurnId: string | null;
}) {
  const { threadId, scope, workspace, alsoWorkspace, runningTurnId } = opts;
  const [state, setState] = useState<State>(() => initial(scope.key));
  const stateRef = useRef(state);
  stateRef.current = state;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const gen = useRef(0);
  const inflight = useRef(new Set<string>());

  // A different scope starts over (render-time reset, so nothing stale is drawn).
  if (state.key !== scope.key) {
    const next = initial(scope.key);
    stateRef.current = next;
    setState(next);
  }

  const loadSummary = useCallback(
    async (refresh: boolean) => {
      const s = scopeRef.current;
      if (s.source === "none") return;
      const g = gen.current;
      const key = s.key;
      if (refresh) setState((st) => (st.key === key ? { ...st, refreshing: true } : st));
      try {
        const res = await fetchDiff(s, threadId, workspace, null, true);
        if (g !== gen.current) return;
        setState((st) => {
          if (st.key !== key) return st;
          const present = new Set(res.files.map((f) => f.path));
          const patches: Record<string, PatchEntry> = {};
          for (const [p, e] of Object.entries(st.patches)) if (present.has(p)) patches[p] = refresh ? { ...e, stale: true } : e;
          const texts: Record<string, FileTextEntry> = {};
          for (const [p, e] of Object.entries(st.texts)) if (present.has(p) && !refresh) texts[p] = e;
          return { ...st, status: "ready", error: null, files: res.files, patches, texts, refreshing: false };
        });
      } catch (e) {
        if (g !== gen.current) return;
        setState((st) =>
          st.key !== key ? st : st.files && refresh ? { ...st, refreshing: false } : { ...st, status: "error", error: errorMessage(e), refreshing: false },
        );
      }
    },
    [threadId, workspace],
  );

  useEffect(() => {
    gen.current++;
    inflight.current.clear();
    if (scope.source !== "none") void loadSummary(false);
  }, [scope.key, scope.source, loadSummary]);

  const refresh = useCallback(() => {
    void loadSummary(true);
  }, [loadSummary]);

  // The workspace moved on disk or in git.
  const keys = [workspaceKey(workspace), alsoWorkspace ? workspaceKey(alsoWorkspace) : ""].join("|");
  useEffect(() => {
    if (!scope.live) return;
    const mine = new Set(keys.split("|").filter(Boolean));
    let timer: ReturnType<typeof setTimeout> | null = null;
    const kick = (ws: WorkspaceRef) => {
      if (!mine.has(workspaceKey(ws))) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void loadSummary(true);
      }, EVENT_DEBOUNCE_MS);
    };
    const offFiles = on("files.changed", (d) => kick(d.workspace));
    const offGit = on("git.changed", (d) => kick(d.workspace));
    return () => {
      offFiles();
      offGit();
      if (timer) clearTimeout(timer);
    };
  }, [scope.live, keys, loadSummary]);

  // A turn ended.
  const lastRunning = useRef(runningTurnId);
  useEffect(() => {
    if (lastRunning.current && !runningTurnId) void loadSummary(true);
    lastRunning.current = runningTurnId;
  }, [runningTurnId, loadSummary]);

  // The connection came back (events in between were lost).
  const conn = useConnectionStore((s) => s.state.status);
  const lastConn = useRef(conn);
  useEffect(() => {
    if (lastConn.current !== "open" && conn === "open") void loadSummary(true);
    lastConn.current = conn;
  }, [conn, loadSummary]);

  const fetchPatch = useCallback(
    async (path: string): Promise<FileDiff | null> => {
      const s = scopeRef.current;
      if (s.source === "none") return null;
      const g = gen.current;
      const key = s.key;
      inflight.current.add(path);
      setState((st) =>
        st.key !== key
          ? st
          : { ...st, patches: { ...st.patches, [path]: { status: st.patches[path]?.diff ? "ready" : "loading", diff: st.patches[path]?.diff ?? null, error: null, stale: !!st.patches[path]?.stale } } },
      );
      try {
        const res = await fetchDiff(s, threadId, workspace, path, false);
        const diff = res.files.find((f) => f.path === path) ?? res.files[0] ?? null;
        if (g === gen.current)
          setState((st) => (st.key !== key ? st : { ...st, patches: { ...st.patches, [path]: { status: "ready", diff, error: null, stale: false } } }));
        return diff;
      } catch (e) {
        if (g === gen.current)
          setState((st) =>
            st.key !== key ? st : { ...st, patches: { ...st.patches, [path]: { status: "error", diff: null, error: errorMessage(e), stale: false } } },
          );
        return null;
      } finally {
        if (g === gen.current) inflight.current.delete(path);
      }
    },
    [threadId, workspace],
  );

  /** Fetches the patches of these files if they are missing or stale (a few at a time). */
  const ensurePatches = useCallback(
    (paths: string[]) => {
      for (const p of paths) {
        if (inflight.current.size >= MAX_PARALLEL_PATCHES) return;
        if (inflight.current.has(p)) continue;
        const e = stateRef.current.patches[p];
        if (e && !e.stale) continue;
        void fetchPatch(p);
      }
    },
    [fetchPatch],
  );

  /**
   * Reads a file's text so the folds can open. `verifyFrom`: for a diff whose new side is a saved
   * point, the file is read only if it has not changed since that saved point.
   */
  const loadFileText = useCallback(
    async (path: string, verifyFrom: string | null) => {
      const s = scopeRef.current;
      const key = s.key;
      const g = gen.current;
      const put = (e: FileTextEntry) => {
        if (g === gen.current) setState((st) => (st.key !== key ? st : { ...st, texts: { ...st.texts, [path]: e } }));
      };
      put({ status: "loading", lines: null, reason: null });
      try {
        if (verifyFrom) {
          const moved = await call("checkpoints.diff", {
            thread_id: threadId,
            from: { kind: "checkpoint", id: verifyFrom },
            to: { kind: "working" },
            path,
            summary_only: true,
          });
          if (moved.files.length) {
            put({ status: "unavailable", lines: null, reason: "The file has changed since then, so the lines around the changes can't be shown." });
            return;
          }
        }
        const r = await call("files.read", { workspace, path });
        if (r.text == null || r.truncated) {
          put({ status: "unavailable", lines: null, reason: "The file is too large to show the lines around the changes." });
          return;
        }
        put({ status: "ready", lines: splitLines(r.text), reason: null });
      } catch (e) {
        put({ status: "unavailable", lines: null, reason: errorMessage(e) });
      }
    },
    [threadId, workspace],
  );

  return {
    status: state.key === scope.key ? state.status : "loading",
    error: state.error,
    files: state.key === scope.key ? state.files : null,
    patches: state.patches,
    texts: state.texts,
    refreshing: state.refreshing,
    refresh,
    ensurePatches,
    fetchPatch,
    loadFileText,
  };
}

export type ChangesData = ReturnType<typeof useChanges>;
