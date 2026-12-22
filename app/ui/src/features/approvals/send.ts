import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { create } from "zustand";
import { call, isEngineError } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { loadThreadDetail } from "@/stores";
import type { Answer, ApprovalDecision, Item } from "@/protocol";

interface SendState {
  pending: Record<string, true>;
  errors: Record<string, string>;
}

/** What is being sent and what failed, by request id, shared by a card and the bar. */
const useSendStore = create<SendState>(() => ({ pending: {}, errors: {} }));

function begin(id: string): boolean {
  if (useSendStore.getState().pending[id]) return false;
  useSendStore.setState((s) => {
    const errors = { ...s.errors };
    delete errors[id];
    return { pending: { ...s.pending, [id]: true }, errors };
  });
  return true;
}

function end(id: string, error?: string) {
  useSendStore.setState((s) => {
    const pending = { ...s.pending };
    delete pending[id];
    return { pending, errors: error ? { ...s.errors, [id]: error } : s.errors };
  });
}

async function send(item: Item, requestId: string, run: () => Promise<unknown>): Promise<boolean> {
  if (!begin(requestId)) return false;
  try {
    await run();
    end(requestId);
    return true;
  } catch (e) {
    end(requestId, errorMessage(e));
    // Answered somewhere else, or no longer open: show what the engine has now.
    if (isEngineError(e) && (e.code === "conflict" || e.code === "not_found")) void loadThreadDetail(item.thread_id);
    return false;
  }
}

/** Sends a decision once; a second call while it is on its way does nothing. */
export function sendDecision(item: Item, requestId: string, decision: ApprovalDecision): Promise<boolean> {
  return send(item, requestId, () => call("turns.approve", { thread_id: item.thread_id, request_id: requestId, decision }));
}

export function sendAnswers(item: Item, requestId: string, answers: Answer[]): Promise<boolean> {
  return send(item, requestId, () => call("turns.answer", { thread_id: item.thread_id, request_id: requestId, answers }));
}

export function useSending(requestId: string): { busy: boolean; error: string | null } {
  const busy = useSendStore((s) => !!s.pending[requestId]);
  const error = useSendStore((s) => s.errors[requestId] ?? null);
  return { busy, error };
}

/** How long a request just come up takes no answer: a click may have been on its way to what stood there. */
export const SETTLE_MS = 400;

/**
 * Whether a request has been on the screen long enough to be answered. One that comes up
 * under the pointer, or in the place of the one just answered, is not what a click or key
 * already under way was meant for. `since` says when it came up (0: long ago).
 */
export function useSettled(since: () => number): () => boolean {
  const at = useRef<number | null>(null);
  useEffect(() => {
    at.current ??= since();
    // Only when it came up counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return useCallback(() => at.current !== null && performance.now() - at.current >= SETTLE_MS, []);
}

/** Request ids whose card is on screen, so the bar knows when it must take the shortcuts. */
const mounted = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;

function bump() {
  version++;
  listeners.forEach((l) => l());
}

export function markCardMounted(requestId: string): () => void {
  mounted.set(requestId, (mounted.get(requestId) ?? 0) + 1);
  bump();
  return () => {
    const n = (mounted.get(requestId) ?? 1) - 1;
    if (n <= 0) mounted.delete(requestId);
    else mounted.set(requestId, n);
    bump();
  };
}

export function useCardMounted(requestId: string): boolean {
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => version,
  );
  return mounted.has(requestId);
}
