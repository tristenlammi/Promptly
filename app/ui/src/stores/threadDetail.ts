import { useEffect } from "react";
import { create } from "zustand";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Item, QueuedMessage, Thread, ThreadItemDeltaEvent, Turn } from "@/protocol";
import { applyDelta, applyItem, applyQueued, applyThread, applyTurn, fromSnapshot, type TimelineState } from "./timeline";
import { upsertThread } from "./threads";
import type { LoadStatus } from "./types";

/**
 * Open threads: the thread, its turns and its items. Loaded with `threads.get` when first
 * shown, then kept current by the `thread.*` events (see sync.ts). Events for a thread that is
 * still loading are dropped: the snapshot that is on its way already has them.
 */
export interface DetailEntry {
  status: LoadStatus;
  error: string | null;
  data: TimelineState | null;
}

export interface ThreadDetailStore {
  details: Record<string, DetailEntry>;
}

export const useThreadDetailStore = create<ThreadDetailStore>(() => ({ details: {} }));

const EMPTY: string[] = [];

function setEntry(id: string, fn: (e: DetailEntry | undefined) => DetailEntry | undefined) {
  useThreadDetailStore.setState((s) => {
    const prev = s.details[id];
    const next = fn(prev);
    if (next === prev || !next) return s;
    return { details: { ...s.details, [id]: next } };
  });
}

export async function loadThreadDetail(threadId: string): Promise<void> {
  setEntry(threadId, (e) => ({ status: e?.data ? "ready" : "loading", error: null, data: e?.data ?? null }));
  if (!useThreadDetailStore.getState().details[threadId]?.data) loadingIds.add(threadId);
  try {
    const res = await call("threads.get", { thread_id: threadId });
    loadingIds.delete(threadId);
    setEntry(threadId, () => ({ status: "ready", error: null, data: fromSnapshot(res) }));
    upsertThread(res.thread);
  } catch (e) {
    loadingIds.delete(threadId);
    setEntry(threadId, (prev) => ({ status: "error", error: errorMessage(e), data: prev?.data ?? null }));
  }
}

/** Threads whose first snapshot is on its way (their events are dropped meanwhile). */
const loadingIds = new Set<string>();

/** Reloads every open thread (after a reconnect). */
export async function reloadThreadDetails(): Promise<void> {
  await Promise.all(Object.keys(useThreadDetailStore.getState().details).map((id) => loadThreadDetail(id)));
}

/** Forgets a thread's detail (when it is deleted). */
export function dropThreadDetail(threadId: string): void {
  useThreadDetailStore.setState((s) => {
    if (!(threadId in s.details)) return s;
    const details = { ...s.details };
    delete details[threadId];
    return { details };
  });
}

/** One event for a thread's timeline, in the order they arrived. */
export type TimelineEvent =
  | { type: "item"; threadId: string; item: Item }
  | { type: "delta"; threadId: string; delta: ThreadItemDeltaEvent }
  | { type: "turn"; threadId: string; turn: Turn }
  | { type: "thread"; threadId: string; thread: Thread }
  | { type: "queued"; threadId: string; queued: QueuedMessage[] };

/** Applies a batch of events in one store update. */
export function applyTimelineEvents(events: TimelineEvent[]): void {
  if (!events.length) return;
  useThreadDetailStore.setState((s) => {
    let details = s.details;
    for (const ev of events) {
      if (loadingIds.has(ev.threadId)) continue;
      const entry = details[ev.threadId];
      if (!entry?.data) continue;
      let data = entry.data;
      if (ev.type === "item") data = applyItem(data, ev.item);
      else if (ev.type === "delta") data = applyDelta(data, ev.delta);
      else if (ev.type === "turn") data = applyTurn(data, ev.turn);
      else if (ev.type === "queued") data = applyQueued(data, ev.queued);
      else data = applyThread(data, ev.thread);
      if (data !== entry.data) {
        if (details === s.details) details = { ...details };
        details[ev.threadId] = { ...entry, data };
      }
    }
    return details === s.details ? s : { details };
  });
}

/** Loads the thread when first used; returns its load state. */
export function useThreadDetail(threadId: string | null | undefined): { status: LoadStatus; error: string | null } {
  const status = useThreadDetailStore((s) => (threadId ? (s.details[threadId]?.status ?? "idle") : "idle"));
  const error = useThreadDetailStore((s) => (threadId ? (s.details[threadId]?.error ?? null) : null));
  useEffect(() => {
    if (threadId && status === "idle") void loadThreadDetail(threadId);
  }, [threadId, status]);
  return { status, error };
}

/** The thread itself, as the detail has it (fresher than the list). */
export function useThread(threadId: string | null | undefined): Thread | undefined {
  return useThreadDetailStore((s) => (threadId ? s.details[threadId]?.data?.thread : undefined));
}

/** Top-level item ids in seq order. Same array until an item is added. */
export function useRootItemIds(threadId: string): string[] {
  return useThreadDetailStore((s) => s.details[threadId]?.data?.rootIds ?? EMPTY);
}

/** Every item id in seq order (sub-agent children included). */
export function useItemIds(threadId: string): string[] {
  return useThreadDetailStore((s) => s.details[threadId]?.data?.itemIds ?? EMPTY);
}

/** A sub-agent's child item ids. */
export function useChildItemIds(threadId: string, parentId: string): string[] {
  return useThreadDetailStore((s) => s.details[threadId]?.data?.childIds[parentId] ?? EMPTY);
}

/** One item. Re-renders only when that item changes (a delta to it, or its completion). */
export function useItem(threadId: string, itemId: string): Item | undefined {
  return useThreadDetailStore((s) => s.details[threadId]?.data?.items[itemId]);
}

export function useTurn(threadId: string, turnId: string | null | undefined): Turn | undefined {
  return useThreadDetailStore((s) => (turnId ? s.details[threadId]?.data?.turns[turnId] : undefined));
}

/** Turn ids by start time. */
export function useTurnIds(threadId: string): string[] {
  return useThreadDetailStore((s) => s.details[threadId]?.data?.turnIds ?? EMPTY);
}

const NO_QUEUED: QueuedMessage[] = [];

/** The thread's messages waiting to start (held ones too), oldest first. */
export function useQueuedMessages(threadId: string): QueuedMessage[] {
  return useThreadDetailStore((s) => s.details[threadId]?.data?.queued ?? NO_QUEUED);
}

/** Fetches a thread again if it is loaded (after `thread.reset`: turns were taken back). */
export function refetchThreadDetail(threadId: string): void {
  if (useThreadDetailStore.getState().details[threadId]) void loadThreadDetail(threadId);
}

/** The turn that is running now, if any. */
export function useRunningTurn(threadId: string): Turn | undefined {
  return useThreadDetailStore((s) => {
    const d = s.details[threadId]?.data;
    if (!d) return undefined;
    for (let i = d.turnIds.length - 1; i >= 0; i--) {
      const t = d.turns[d.turnIds[i]!];
      if (t?.status === "running") return t;
    }
    return undefined;
  });
}
