import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Thread } from "@/protocol";
import { BROWSER_PROJECT, isBrowserChat } from "@/lib/browserChat";
import { needsYou } from "@/lib/needsYou";
import type { LoadStatus } from "./types";

/**
 * The thread list: every thread loaded so far, by id. Lists are loaded per project (or for
 * all) on demand and kept up to date by `thread.updated` / `thread.deleted`.
 */
export interface ThreadsStore {
  byId: Record<string, Thread>;
  /** Per list key (see {@link listKey}): whether it has been loaded. */
  lists: Record<string, { status: LoadStatus; error: string | null }>;
}

export const useThreadsStore = create<ThreadsStore>(() => ({ byId: {}, lists: {} }));

/** "p:<project id>" or "all", plus ":archived" when archived threads are included. */
export function listKey(projectId: string | null | undefined, includeArchived = false): string {
  return `${projectId ? `p:${projectId}` : "all"}${includeArchived ? ":archived" : ""}`;
}

function parseKey(key: string): { projectId: string | null; includeArchived: boolean } {
  const includeArchived = key.endsWith(":archived");
  const base = includeArchived ? key.slice(0, -":archived".length) : key;
  return { projectId: base.startsWith("p:") ? base.slice(2) : null, includeArchived };
}

export async function loadThreads(projectId?: string | null, includeArchived = false): Promise<void> {
  const key = listKey(projectId, includeArchived);
  useThreadsStore.setState((s) => ({
    lists: { ...s.lists, [key]: { status: s.lists[key]?.status === "ready" ? "ready" : "loading", error: null } },
  }));
  try {
    const { threads } = await call("threads.list", { project_id: projectId ?? null, include_archived: includeArchived });
    useThreadsStore.setState((s) => {
      const byId = { ...s.byId };
      // Drop threads of this scope that are gone, keep the rest.
      for (const t of Object.values(byId)) {
        const inScope = (!projectId || t.project_id === projectId) && (includeArchived || !t.archived);
        if (inScope) delete byId[t.id];
      }
      for (const t of threads) byId[t.id] = t;
      return { byId, lists: { ...s.lists, [key]: { status: "ready", error: null } } };
    });
  } catch (e) {
    useThreadsStore.setState((s) => ({ lists: { ...s.lists, [key]: { status: "error", error: errorMessage(e) } } }));
  }
}

/** Reloads every list loaded so far (after a reconnect). */
export async function reloadThreadLists(): Promise<void> {
  const keys = Object.keys(useThreadsStore.getState().lists);
  await Promise.all(
    keys.map((k) => {
      const { projectId, includeArchived } = parseKey(k);
      return loadThreads(projectId, includeArchived);
    }),
  );
}

export function upsertThread(t: Thread): void {
  useThreadsStore.setState((s) => ({ byId: { ...s.byId, [t.id]: t } }));
}

export function removeThread(id: string): void {
  useThreadsStore.setState((s) => {
    if (!(id in s.byId)) return s;
    const byId = { ...s.byId };
    delete byId[id];
    return { byId };
  });
}

export interface UseThreadsOptions {
  includeArchived?: boolean;
  /**
   * Also list helpers' own threads (`thread.helper`), for a list that draws them under the
   * thread they work for. Left out otherwise: a helper's run is not a thread of its own to
   * most of the app.
   */
  includeHelpers?: boolean;
}

/** Threads as a list shows them, newest activity first. */
export function asListed(all: Thread[], projectId: string | null, includeArchived: boolean, includeHelpers: boolean): Thread[] {
  // A helper waiting for a yes makes the thread it works for wait for one. What a thread
  // left open for the person counts as well, though its agent has come to rest.
  const waiting = new Set(all.filter((t) => t.helper && needsYou(t)).map((t) => t.helper!.of));
  return (
    all
      // A side chat and a helper's run belong to their thread's view, not to any list
      // (but the one that asks for helpers, to draw them under their thread).
      // So does a chat of the browser side, to its tabs.
      .filter((t) => (projectId === BROWSER_PROJECT || !isBrowserChat(t)) && !t.side_of && (includeHelpers || !t.helper) && (!projectId || t.project_id === projectId) && (includeArchived || !t.archived))
      .map((t) => (needsYou(t) || (!t.helper && waiting.has(t.id) && t.status !== "failed") ? { ...t, status: "needs_you" as const } : t))
      .sort((a, b) => b.updated_at - a.updated_at)
  );
}

/**
 * The threads of a project (or of all when `projectId` is null), newest activity first.
 * Loads the list the first time it is asked for.
 */
export function useThreads(
  projectId: string | null | undefined,
  { includeArchived = false, includeHelpers = false }: UseThreadsOptions = {},
): { threads: Thread[]; status: LoadStatus; error: string | null } {
  const key = listKey(projectId, includeArchived);
  const list = useThreadsStore((s) => s.lists[key]);
  const byId = useThreadsStore((s) => s.byId);
  useEffect(() => {
    if (!list) void loadThreads(projectId, includeArchived);
  }, [list, projectId, includeArchived]);
  const threads = useMemo(() => asListed(Object.values(byId), projectId ?? null, includeArchived, includeHelpers), [byId, projectId, includeArchived, includeHelpers]);
  return { threads, status: list?.status ?? "loading", error: list?.error ?? null };
}

/** The side chat of a thread, if it has one (the newest, should there be more). */
export function useSideThread(parentId: string | null | undefined): Thread | undefined {
  return useThreadsStore((s) => {
    if (!parentId) return undefined;
    let found: Thread | undefined;
    for (const t of Object.values(s.byId)) {
      if (t.side_of === parentId && (!found || t.created_at > found.created_at)) found = t;
    }
    return found;
  });
}

/** The helpers' threads that work (or worked) for a thread, newest first. */
export function useHelperThreads(parentId: string | null | undefined): Thread[] {
  const byId = useThreadsStore((s) => s.byId);
  return useMemo(
    () =>
      parentId
        ? Object.values(byId)
            .filter((t) => t.helper?.of === parentId)
            .sort((a, b) => b.updated_at - a.updated_at)
        : [],
    [byId, parentId],
  );
}

/** One thread from the list, if loaded (the detail store has it too, once opened). */
export function useThreadSummary(id: string | null | undefined): Thread | undefined {
  return useThreadsStore((s) => (id ? s.byId[id] : undefined));
}
