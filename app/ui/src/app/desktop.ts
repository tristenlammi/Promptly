import type { EngineClient } from "@/lib/engine/types";
import { needsYou, waitingWords } from "@/lib/needsYou";
import { getShell, type PpShell } from "@/lib/shell";
import type { NotifyLevel, Thread, Turn } from "@/protocol";
import { useProjectsStore } from "@/stores/projects";
import { useSettingsStore } from "@/stores/settings";
import { useThreadsStore } from "@/stores/threads";
import { isBrowserChat } from "@/lib/browserChat";
import { openChat, watching } from "@/features/browser/chat/chats";
import { computerOfThread } from "@/features/there/store";
import { usePromptlyStore } from "@/features/promptly/store";
import { answerLooking, lookedAtElsewhere, only } from "@/lib/windows";
import { navigate, parseHash } from "./router";

/**
 * What the app does with the desktop around it: a system notification when a turn ends,
 * fails or needs the person while they are looking elsewhere, the taskbar/tray badge, and
 * opening the thread a notification was clicked for. In a browser tab (no shell) nothing.
 */

/** Threads that count for the badge: unread, or waiting for the person. */
export function badgeCount(threads: Iterable<Thread>): number {
  let n = 0;
  // A side chat's answer is read where it was asked; only its waiting for a yes counts.
  // Nor is a chat beside the browser's pages one of the projects'.
  for (const t of threads) if (!t.archived && !isBrowserChat(t) && ((t.unread && !t.side_of && !t.helper) || needsYou(t))) n++;
  return n;
}

/** True when the person is not looking at this thread now. */
function lookingElsewhere(threadId: string): boolean {
  if (typeof document !== "undefined" && (!document.hasFocus() || document.hidden)) return true;
  const r = parseHash(window.location.hash);
  return !(r.name === "thread" && r.threadId === threadId);
}

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

/** What a notification says for a finished turn, or null when it is not worth one. */
export function turnNotice(thread: Thread | undefined, turn: Turn): { title: string; body: string } | null {
  const title = thread?.title || "A thread";
  if (turn.status === "completed") return { title, body: thread?.preview ? clip(thread.preview, 200) : "The agent finished." };
  if (turn.status === "failed") return { title, body: turn.error ? `It stopped: ${clip(turn.error, 180)}` : "The turn failed." };
  // Interrupted: the person did that.
  return null;
}

/** What a notification is about: something that waits for the person or failed, or only news. */
export type NoticeKind = "needs_you" | "news";

/** Whether a project's level lets a notification of this kind through. */
export function levelAllows(level: NotifyLevel | null | undefined, kind: NoticeKind): boolean {
  if (level === "off") return false;
  if (level === "needs_you") return kind === "needs_you";
  return true;
}

/** Wires notifications, the badge and `pp-shell:open-thread`. Returns the function that stops it. */
export function startDesktop(engine: EngineClient, shell: PpShell | null = getShell()): () => void {
  if (!shell) return () => {};
  const offs: Array<() => void> = [];

  // Is the person looking at it in this window? A chat of the browser is looked at beside its tabs.
  const lookedAt = (id: string) => (isBrowserChat(useThreadsStore.getState().byId[id]) ? watching(id) : !lookingElsewhere(id));

  // A notification was clicked.
  const onOpen = (e: WindowEventMap["pp-shell:open-thread"]) => {
    const id = e.detail?.threadId;
    if (typeof id !== "string" || !id) return;
    if (isBrowserChat(useThreadsStore.getState().byId[id])) void openChat(id);
    else {
      const there = useThreadsStore.getState().byId[id] ? null : computerOfThread(id);
      navigate(there ? { name: "there", computer: there, at: { thread: id } } : { name: "thread", threadId: id });
    }
  };
  window.addEventListener("pp-shell:open-thread", onOpen);
  offs.push(() => window.removeEventListener("pp-shell:open-thread", onOpen));

  // The first window is there for as long as the app runs, and does the rest for all of them.
  if (only()) {
    offs.push(answerLooking(lookedAt));
    return () => offs.forEach((off) => off());
  }

  const notify = (id: string, title: string, body: string, kind: NoticeKind) => {
    if (!useSettingsStore.getState().settings?.notifications) return;
    // A side chat is looked at, and opened, through the thread it belongs to.
    const t = useThreadsStore.getState().byId[id];
    // Each project says how much it may interrupt.
    const project = useProjectsStore.getState().projects.find((p) => p.id === t?.project_id);
    if (!levelAllows(project?.setup?.notify, kind)) return;
    const threadId = t?.side_of ?? t?.helper?.of ?? id;
    if (lookedAt(threadId)) return;
    // Too many at once are refused by the shell: not worth an error.
    const say = () => shell.notify(title, body, threadId).catch(() => {});
    if (!usePromptlyStore.getState().state?.apart?.length) return void say();
    void lookedAtElsewhere(threadId).then((seen) => void (seen || say()));
  };

  // A turn ended (each turn sends its end once).
  const ended = new Set<string>();
  offs.push(
    engine.on("thread.turn", ({ thread_id, turn }) => {
      if (turn.status === "running" || ended.has(turn.id)) return;
      ended.add(turn.id);
      if (ended.size > 500) ended.delete(ended.values().next().value!);
      const thread = useThreadsStore.getState().byId[thread_id];
      // One that ended with something open for the person was told of as that.
      if (turn.status === "completed" && thread?.waits_for) return;
      const n = turnNotice(thread, turn);
      if (n) notify(thread_id, n.title, n.body, turn.status === "failed" ? "needs_you" : "news");
    }),
  );

  // A thread started waiting for the person.
  const waiting = new Set<string>();
  offs.push(
    engine.on("thread.updated", (t) => {
      if (t.status !== "needs_you") {
        waiting.delete(t.id);
        return;
      }
      if (waiting.has(t.id)) return;
      waiting.add(t.id);
      notify(t.id, t.title, "The agent is waiting for you: it asks before going on.", "needs_you");
    }),
  );

  // Something was left open for the person. Read from the list, which knows what was open before.
  offs.push(
    useThreadsStore.subscribe((s, before) => {
      if (s.byId === before.byId) return;
      for (const t of Object.values(s.byId)) {
        const was = before.byId[t.id];
        if (was && was !== t && t.waits_for && t.waits_for !== was.waits_for && t.status !== "needs_you" && !t.archived) notify(t.id, t.title, waitingWords(t), "needs_you");
      }
    }),
  );

  // The badge follows the thread list.
  let last = -1;
  const setBadge = () => {
    const n = badgeCount(Object.values(useThreadsStore.getState().byId));
    if (n === last) return;
    last = n;
    shell.setBadge(n).catch(() => {});
  };
  setBadge();
  offs.push(useThreadsStore.subscribe(setBadge));

  return () => offs.forEach((off) => off());
}
