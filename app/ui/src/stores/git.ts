import { useEffect } from "react";
import { create } from "zustand";
import { call } from "@/lib/engine";
import { errorMessage, isEngineError } from "@/lib/engine/types";
import type { GitStatus, WorkspaceRef } from "@/protocol";
import type { LoadStatus } from "./types";

/** A stable string for a workspace: "project:<id>" or "thread:<id>". */
export function workspaceKey(ws: WorkspaceRef): string {
  return ws.kind === "project" ? `project:${ws.project_id}` : `thread:${ws.thread_id}`;
}

export interface GitEntry {
  status: LoadStatus;
  error: string | null;
  /** The engine's code for rror (git_not_installed, git_not_a_repo, ...), or null. */
  errorCode: string | null;
  git: GitStatus | null;
  workspace: WorkspaceRef;
}

/** Git status per workspace, loaded on demand and kept current by `git.changed`. */
export const useGitStore = create<{ byWorkspace: Record<string, GitEntry> }>(() => ({ byWorkspace: {} }));

function setEntry(ws: WorkspaceRef, patch: Partial<GitEntry>) {
  const key = workspaceKey(ws);
  useGitStore.setState((s) => {
    const prev = s.byWorkspace[key] ?? { status: "idle" as LoadStatus, error: null, errorCode: null, git: null, workspace: ws };
    return { byWorkspace: { ...s.byWorkspace, [key]: { ...prev, ...patch } } };
  });
}

export async function loadGitStatus(ws: WorkspaceRef): Promise<void> {
  const prev = useGitStore.getState().byWorkspace[workspaceKey(ws)];
  setEntry(ws, { status: prev?.git ? "ready" : "loading", error: null, errorCode: null });
  try {
    const git = await call("git.status", { workspace: ws });
    setEntry(ws, { status: "ready", git, error: null, errorCode: null });
  } catch (e) {
    setEntry(ws, { status: "error", error: errorMessage(e), errorCode: isEngineError(e) ? e.code : null });
  }
}

/** Stores a status the engine sent (`git.changed`, or the answer of stage/commit/...). */
export function putGitStatus(git: GitStatus): void {
  setEntry(git.workspace, { status: "ready", git, error: null, errorCode: null });
}

export async function reloadGitStatuses(): Promise<void> {
  await Promise.all(Object.values(useGitStore.getState().byWorkspace).map((e) => loadGitStatus(e.workspace)));
}

/** The git status of a workspace (loads it the first time). */
export function useGitStatus(ws: WorkspaceRef | null | undefined): GitEntry | undefined {
  const key = ws ? workspaceKey(ws) : "";
  const entry = useGitStore((s) => (key ? s.byWorkspace[key] : undefined));
  const missing = !!ws && !entry;
  useEffect(() => {
    if (missing && ws) void loadGitStatus(ws);
    // `key` stands for `ws`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing, key]);
  return entry;
}
