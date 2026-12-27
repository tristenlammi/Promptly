import { levelAllows, turnNotice, type NoticeKind } from "@/app/desktop";
import { parseHash } from "@/app/router";
import type { EngineClient } from "@/lib/engine";
import { isBrowserChat } from "@/lib/browserChat";
import { needsYou, waitingWords } from "@/lib/needsYou";
import { getShell } from "@/lib/shell";
import { only } from "@/lib/windows";
import type { Thread } from "@/protocol";
import { useSettingsStore } from "@/stores";
import { useThere } from "./store";

/** Is the person looking at this thread of that computer now? */
function lookedAt(computer: string, thread: string): boolean {
  if (!document.hasFocus() || document.hidden) return false;
  const at = parseHash(location.hash);
  const open = useThere.getState().open;
  return at.name === "there" && at.computer === computer && open?.computer === computer && open.thread === thread;
}

/** What `startDesktop` does for this computer's threads, for those of another one. */
export function noticesOf(computer: string, engine: EngineClient): () => void {
  // The first window does it for all of them.
  if (only()) return () => {};
  const here = () => useThere.getState().computers.find((c) => c.id === computer);
  const notify = (id: string, title: string, body: string, kind: NoticeKind) => {
    const c = here();
    const t = c?.threads[id];
    if (!c || !t || isBrowserChat(t) || !useSettingsStore.getState().settings?.notifications) return;
    if (!levelAllows(c.projects.find((p) => p.id === t.project_id)?.setup?.notify, kind)) return;
    const thread = t.side_of ?? t.helper?.of ?? id;
    if (!lookedAt(computer, thread)) void getShell()?.notify(`${title} · ${c.name}`, body, thread).catch(() => {});
  };
  const ended = new Set<string>();
  const waiting = new Map<string, boolean>();
  const offs = [
    engine.on("thread.turn", ({ thread_id, turn }) => {
      if (turn.status === "running" || ended.has(turn.id)) return;
      ended.add(turn.id);
      const thread = here()?.threads[thread_id];
      if (turn.status === "completed" && thread?.waits_for) return;
      const n = turnNotice(thread, turn);
      if (n) notify(thread_id, n.title, n.body, turn.status === "failed" ? "needs_you" : "news");
    }),
    engine.on("thread.updated", (t: Thread) => {
      const was = waiting.get(t.id);
      waiting.set(t.id, needsYou(t));
      // What waited before this one was listening is in the list already.
      if (needsYou(t) && was === false) setTimeout(() => notify(t.id, t.title, waitingWords(t), "needs_you"));
    }),
  ];
  return () => offs.forEach((off) => off());
}
