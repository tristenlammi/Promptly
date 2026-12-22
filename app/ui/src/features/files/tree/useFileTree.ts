import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { call, isEngineError } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { useIsOnline } from "@/stores";
import type { FileEntry, WorkspaceRef } from "@/protocol";
import { useFilesChanged } from "../live";
import { parentOf } from "../paths";
import { toggleExpanded } from "../store";

/** What the engine lists at most per folder. */
export const LIST_LIMIT_LABEL = "5,000";

export interface DirState {
  status: "loading" | "ready" | "error";
  entries: FileEntry[];
  truncated: boolean;
  error: string | null;
  /** The folder is not there any more. */
  gone: boolean;
}

export type TreeRow =
  | { kind: "entry"; entry: FileEntry; depth: number; expanded: boolean }
  | { kind: "note"; id: string; depth: number; tone: "muted" | "error"; text: string };

const FLUSH_MS = 120;

/**
 * The lazily loaded tree of one workspace: one `files.list` per folder that is opened, kept
 * current by `files.changed`, rebuilt when the connection returns. Folders that were listed
 * and are then collapsed keep their listing, so opening them again is instant.
 */
export function useFileTree(workspace: WorkspaceRef, memoryKey: string, expanded: string[]) {
  const [dirs, setDirs] = useState<Record<string, DirState>>({});
  const asked = useRef(new Set<string>());
  const seq = useRef<Record<string, number>>({});
  const online = useIsOnline();
  const wsRef = useRef(workspace);
  wsRef.current = workspace;

  const load = useCallback(
    (path: string) => {
      asked.current.add(path);
      const n = (seq.current[path] ?? 0) + 1;
      seq.current[path] = n;
      setDirs((d) => {
        const prev = d[path];
        if (prev && prev.status !== "error") return d;
        return { ...d, [path]: { status: "loading", entries: [], truncated: false, error: null, gone: false } };
      });
      call("files.list", { workspace: wsRef.current, path }).then(
        (r) => {
          if (seq.current[path] !== n) return;
          setDirs((d) => ({
            ...d,
            [path]: { status: "ready", entries: r.entries, truncated: !!r.truncated, error: null, gone: false },
          }));
        },
        (e: unknown) => {
          if (seq.current[path] !== n) return;
          const gone = isEngineError(e) && e.code === "not_found";
          if (gone && path !== "") {
            asked.current.delete(path);
            toggleExpanded(memoryKey, path, false);
          }
          setDirs((d) => ({
            ...d,
            [path]: { status: "error", entries: d[path]?.entries ?? [], truncated: false, error: errorMessage(e), gone },
          }));
        },
      );
    },
    [memoryKey],
  );

  // Make sure the top and every opened folder has been asked for.
  useEffect(() => {
    if (!online) return;
    for (const p of ["", ...expanded]) if (!asked.current.has(p)) load(p);
  }, [expanded, online, load]);

  // Look again at everything already listed.
  const reloadAll = useCallback(() => {
    for (const p of [...asked.current]) load(p);
  }, [load]);

  const pending = useRef<{ all: boolean; paths: Set<string> }>({ all: false, paths: new Set() });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = useCallback(() => {
    timer.current = null;
    const { all, paths } = pending.current;
    pending.current = { all: false, paths: new Set() };
    if (all) return reloadAll();
    const targets = new Set<string>();
    for (const p of paths) {
      targets.add(parentOf(p));
      targets.add(p);
    }
    for (const t of targets) if (asked.current.has(t)) load(t);
  }, [load, reloadAll]);

  useFilesChanged(workspace, (paths) => {
    if (paths.length === 0) pending.current.all = true;
    else for (const p of paths) pending.current.paths.add(p);
    timer.current ??= setTimeout(flush, FLUSH_MS);
  });
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  // The connection came back: nothing was replayed, so look again.
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && !wasOnline.current) reloadAll();
    wasOnline.current = online;
  }, [online, reloadAll]);

  const rows = useMemo(() => flatten(dirs, new Set(expanded)), [dirs, expanded]);
  return { dirs, rows, reload: reloadAll, root: dirs[""] };
}

function flatten(dirs: Record<string, DirState>, open: Set<string>): TreeRow[] {
  const out: TreeRow[] = [];
  const walk = (path: string, depth: number) => {
    const d = dirs[path];
    if (!d || (d.status === "loading" && d.entries.length === 0)) {
      if (depth > 0) out.push({ kind: "note", id: `${path}/#loading`, depth, tone: "muted", text: "Loading…" });
      return;
    }
    if (d.status === "error" && d.entries.length === 0) {
      if (depth > 0) out.push({ kind: "note", id: `${path}/#error`, depth, tone: "error", text: d.error ?? "Couldn't list this folder." });
      return;
    }
    for (const entry of d.entries) {
      const isOpen = entry.is_dir && open.has(entry.path);
      out.push({ kind: "entry", entry, depth, expanded: isOpen });
      if (isOpen) walk(entry.path, depth + 1);
    }
    if (d.status === "ready" && d.entries.length === 0 && depth > 0) {
      out.push({ kind: "note", id: `${path}/#empty`, depth, tone: "muted", text: "Empty folder" });
    }
    if (d.truncated) {
      out.push({
        kind: "note",
        id: `${path}/#truncated`,
        depth,
        tone: "muted",
        text: `Showing the first ${LIST_LIMIT_LABEL}; the rest of this folder is not listed.`,
      });
    }
  };
  walk("", 0);
  return out;
}
