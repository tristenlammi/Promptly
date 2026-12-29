import { useMemo } from "react";
import { useCurrentProjectId, useCurrentThreadId } from "@/app/context";
import { setLayout } from "@/app/layout";
import { navigate } from "@/app/router";
import { toast } from "@/components/ui";
import { useRegisterCommands } from "@/lib/commands";
import { useShortcut } from "@/lib/keys";
import type { Thread } from "@/protocol";
import { useOrganising, useProjects, useThreads, useUiSetting } from "@/stores";
import { useThreadsStore } from "@/stores/threads";
import { computerOfThread, threadsOf, useListed, useOpenThere } from "@/features/there/store";
import { openPalette } from "@/features/palette/openState";
import { buildRows, NO_FILTERS, projectStanding, threadOrder } from "./model";
import { SIDEBAR_ACTIONS } from "./shortcuts";

/** To a chat, on this computer or on the one it is on. */
export function goToThread(t: Thread | undefined): void {
  if (!t) return;
  const there = t.id in useThreadsStore.getState().byId ? null : computerOfThread(t.id);
  navigate(there ? { name: "there", computer: there, at: { thread: t.id } } : { name: "thread", threadId: t.id });
}

/** The next or the previous chat of the list, round and round. */
export function stepThread(order: Thread[], delta: 1 | -1, threadId: string | null, projectId: string | null): void {
  if (order.length === 0) return;
  let at = order.findIndex((t) => t.id === threadId);
  // A chat that is folded away counts as its project's row.
  if (at < 0) at = order.findIndex((t) => t.project_id === projectId);
  goToThread(order[at < 0 ? (delta === 1 ? 0 : order.length - 1) : (at + delta + order.length) % order.length]);
}

/** The next chat that waits for the person. */
export function goToWaiting(waiting: Thread[], threadId: string | null): void {
  if (waiting.length === 0) {
    toast("Nothing is waiting on you");
    return;
  }
  const at = waiting.findIndex((t) => t.id === threadId);
  goToThread(waiting[(at + 1) % waiting.length]);
}

/** Everything that waits, here and on the other computers that are on, latest first. */
export function useWaiting(): Thread[] {
  const { threads } = useThreads(null, { includeArchived: true, includeHelpers: true });
  const computers = useListed();
  return useMemo(
    () => [...projectStanding(threads, null).waiting, ...computers.flatMap((c) => (c.standing === "on" ? projectStanding(threadsOf(c), null).waiting : []))],
    [threads, computers],
  );
}

const NONE: Record<string, boolean> = {};

let wanted = false;
/** Whether the list was brought back to search in it. Asked once, as it comes. */
export function searchWanted(): boolean {
  const was = wanted;
  wanted = false;
  return was;
}

/**
 * The list's shortcuts while the list itself is put away. They go through the chats in the
 * order it would show them in; the search brings it back.
 */
export function ListKeys() {
  const { projects } = useProjects();
  const { threads } = useThreads(null, { includeArchived: true, includeHelpers: true });
  const organising = useOrganising();
  const open = useUiSetting<Record<string, boolean>>("sidebar.open", NONE);
  const waiting = useWaiting();
  const threadHere = useCurrentThreadId();
  const projectHere = useCurrentProjectId();
  const there = useOpenThere();
  const threadId = there?.thread ?? threadHere;
  const projectId = there?.project ?? projectHere;

  const step = (delta: 1 | -1) => stepThread(threadOrder(buildRows({ projects, threads, filters: NO_FILTERS, open, organising })), delta, threadId, projectId);
  const search = () => {
    // The list lies beside a project. Elsewhere the box finds the same.
    if (!threadId && !projectId) return openPalette("@");
    wanted = true;
    setLayout({ sidebarOpen: true });
  };
  const next = () => step(1);
  const prev = () => step(-1);
  const needs = () => goToWaiting(waiting, threadId);
  useShortcut(SIDEBAR_ACTIONS.search, search);
  useShortcut(SIDEBAR_ACTIONS.nextThread, next);
  useShortcut(SIDEBAR_ACTIONS.prevThread, prev);
  useShortcut(SIDEBAR_ACTIONS.nextNeedsYou, needs);
  useRegisterCommands(
    [
      { id: "sidebar.search", title: "Search threads", group: "Thread", shortcut: SIDEBAR_ACTIONS.search, run: search },
      { id: "sidebar.nextThread", title: "Next thread", group: "Thread", shortcut: SIDEBAR_ACTIONS.nextThread, run: next },
      { id: "sidebar.prevThread", title: "Previous thread", group: "Thread", shortcut: SIDEBAR_ACTIONS.prevThread, run: prev },
      { id: "sidebar.nextNeedsYou", title: "Next thread that needs you", group: "Thread", shortcut: SIDEBAR_ACTIONS.nextNeedsYou, run: needs },
    ],
    [projects, threads, organising, open, waiting, threadId, projectId],
  );
  return null;
}
