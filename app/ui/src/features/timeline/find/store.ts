import { create } from "zustand";

/**
 * The find bar of each thread: open or not, what is looked for, and which hit is the current
 * one. Kept per thread for the session, so coming back to a thread finds the bar as it was.
 */
export interface FindState {
  open: boolean;
  query: string;
  /** The current hit, counted from 0. */
  index: number;
  /** Goes up each time the bar is asked for, so it takes the keyboard again. */
  focusSignal: number;
}

const CLOSED: FindState = { open: false, query: "", index: 0, focusSignal: 0 };

const useFindStore = create<{ threads: Record<string, FindState> }>(() => ({ threads: {} }));

export function useFind(threadId: string): FindState {
  return useFindStore((s) => s.threads[threadId] ?? CLOSED);
}

function patch(threadId: string, change: (f: FindState) => FindState): void {
  useFindStore.setState((s) => ({ threads: { ...s.threads, [threadId]: change(s.threads[threadId] ?? CLOSED) } }));
}

export function openFind(threadId: string): void {
  patch(threadId, (f) => ({ ...f, open: true, focusSignal: f.focusSignal + 1 }));
}

export function closeFind(threadId: string): void {
  patch(threadId, (f) => ({ ...f, open: false }));
}

/** New words: the search starts again from the first hit. */
export function setFindQuery(threadId: string, query: string): void {
  patch(threadId, (f) => ({ ...f, query, index: 0 }));
}

export function setFindIndex(threadId: string, index: number): void {
  patch(threadId, (f) => ({ ...f, index }));
}

/** Forgets every thread's bar (tests). */
export function resetFind(): void {
  useFindStore.setState({ threads: {} });
}
