import { useCallback, useEffect, useState } from "react";
import { call } from "@/lib/engine";
import type { SlashCommand } from "@/protocol";

/** How long a thread's list is believed before the next `/` asks again. */
const FRESH_MS = 20_000;

const cache = new Map<string, { at: number; commands: SlashCommand[] }>();
const asking = new Map<string, Promise<void>>();

/** For tests. */
export function resetThreadCommands(): void {
  cache.clear();
  asking.clear();
}

/**
 * What can be typed after `/` in this thread: the agent's commands and skills as they are in
 * the thread's folder (a project has skills of its own). `fallback` is what the agent offers
 * in no particular folder, shown until the thread's own list arrives. `refresh` asks again
 * when the list is old, so a skill written a moment ago turns up.
 */
export function useThreadCommands(threadId: string, fallback: SlashCommand[]): { commands: SlashCommand[]; refresh: () => void } {
  const [, bump] = useState(0);

  const refresh = useCallback(() => {
    const have = cache.get(threadId);
    if ((have && Date.now() - have.at < FRESH_MS) || asking.has(threadId)) return;
    const p = call("threads.commands", { thread_id: threadId })
      .then((r) => {
        cache.set(threadId, { at: Date.now(), commands: r.commands });
      })
      .catch(() => {
        // The fallback stays; the next `/` asks again.
      })
      .finally(() => {
        asking.delete(threadId);
        bump((n) => n + 1);
      });
    asking.set(threadId, p);
  }, [threadId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { commands: cache.get(threadId)?.commands ?? fallback, refresh };
}
