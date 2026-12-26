/**
 * The windows of the desktop app. The first one has the switch at the top ("Multi"); a side can
 * also be in a window of its own, with a copy of this page in it (`apart.rs` in the shell). A side
 * is in one window at a time, and what only one page may do is asked here.
 */
import { usePromptlyStore } from "@/features/promptly/store";

export type SideName = "promptly" | "browser" | "projects";

/** The side this window is for, or null in the one with the switch. */
export const only = (): SideName | null => window.__PP_ONLY__ ?? null;

/** Is that side in this window? */
export function holds(side: SideName): boolean {
  const own = only();
  return own ? own === side : !usePromptlyStore.getState().state?.apart?.includes(side);
}

const NAME = "pp.windows";
type Said = { ask: string; thread: string } | { yes: string };
let line: BroadcastChannel | null | undefined;
const channel = () => (line ??= typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(NAME));

/** Answers the first window, which sends the notifications, when the person is looking at a
 *  thread in this one. */
export function answerLooking(looking: (thread: string) => boolean): () => void {
  const c = channel();
  if (!c) return () => {};
  const on = (e: MessageEvent<Said>) => {
    if ("ask" in e.data && looking(e.data.thread)) c.postMessage({ yes: e.data.ask } satisfies Said);
  };
  c.addEventListener("message", on);
  return () => c.removeEventListener("message", on);
}

/** Is the person looking at this thread in one of the other windows? */
export function lookedAtElsewhere(thread: string): Promise<boolean> {
  const c = channel();
  if (!c || !usePromptlyStore.getState().state?.apart?.length) return Promise.resolve(false);
  return new Promise((done) => {
    const ask = `${Date.now()}-${Math.random()}`;
    const end = (yes: boolean) => {
      clearTimeout(late);
      c.removeEventListener("message", on);
      done(yes);
    };
    const on = (e: MessageEvent<Said>) => "yes" in e.data && e.data.yes === ask && end(true);
    const late = setTimeout(() => end(false), 250);
    c.addEventListener("message", on);
    c.postMessage({ ask, thread } satisfies Said);
  });
}

export const useHolds = (side: SideName): boolean => usePromptlyStore((s) => (only() ? only() === side : !s.state?.apart?.includes(side)));
