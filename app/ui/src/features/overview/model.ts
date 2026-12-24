import { helperTask } from "@/features/sidebar/model";
import { needsYou } from "@/lib/needsYou";
import type { Thread } from "@/protocol";

/** Where a conversation or a helper's task stands, in the order the person should look. */
export type Group = "needs_you" | "ready" | "failed" | "working" | "unread" | "idle" | "done";

export const GROUPS: { group: Group; title: string; hint: string }[] = [
  { group: "needs_you", title: "Waiting on you", hint: "Something only you can answer or start." },
  { group: "ready", title: "Ready to bring in", hint: "A helper finished in its own copy. Its work is not in the project until the orchestrator merges it." },
  { group: "failed", title: "Failed", hint: "The last turn ended with an error." },
  { group: "working", title: "Working", hint: "Running now." },
  { group: "unread", title: "New for you", hint: "An answer you have not read yet." },
  { group: "idle", title: "Idle", hint: "Nothing running, nothing waiting." },
  { group: "done", title: "Finished helper tasks", hint: "Merged, or done in the project's own folder." },
];

/** How many finished helper tasks are listed. */
export const DONE_SHOWN = 8;

export interface Entry {
  thread: Thread;
  group: Group;
  /** The conversation a helper's task or a side question belongs to. */
  parent: Thread | null;
  /** A helper that works in a copy of its own, so its work has to be merged. */
  ownCopy: boolean;
}

/** Whether a helper worked somewhere other than the folder of the thread it works for. */
function inOwnCopy(t: Thread, parent: Thread | null): boolean {
  if (!t.helper) return false;
  if (parent) return t.workspace.path !== parent.workspace.path;
  return t.workspace.kind === "worktree";
}

export function groupOf(t: Thread, parent: Thread | null): Group {
  if (needsYou(t)) return "needs_you";
  if (t.status === "running") return "working";
  if (t.status === "failed") return "failed";
  // The app has its finished work checked and read before anything else is done with it.
  if (t.helper?.in_review) return "working";
  if (t.helper) {
    // A run that has said nothing yet has not done anything to bring in.
    // Nor has a reviewer, who only reads in another helper's copy.
    const finished = !!t.preview && t.helper.name !== "reviewer";
    return finished && inOwnCopy(t, parent) && !t.helper.merged_at ? "ready" : "done";
  }
  return t.unread ? "unread" : "idle";
}

const NONE: ReadonlySet<string> = new Set();

/**
 * Everything in a project, grouped by what it needs. A side question shows only while it
 * waits or works: its answer is read where it was asked. Archived threads are left out, and so
 * is a repeat job's (`jobThreads`) once it has stopped: what came of it is seen to under Jobs.
 */
export function overview(threads: Iterable<Thread>, projectId: string, jobThreads: ReadonlySet<string> = NONE): Record<Group, Entry[]> {
  const all = [...threads];
  const byId = new Map(all.map((t) => [t.id, t]));
  const out: Record<Group, Entry[]> = { needs_you: [], ready: [], failed: [], working: [], unread: [], idle: [], done: [] };
  for (const t of all) {
    if (t.project_id !== projectId || t.archived) continue;
    const parent = byId.get(t.helper?.of ?? t.side_of ?? "") ?? null;
    if (parent?.archived) continue;
    const group = groupOf(t, parent);
    if (t.side_of && group !== "needs_you" && group !== "working") continue;
    if (jobThreads.has(t.id) && group !== "needs_you" && group !== "working") continue;
    out[group].push({ thread: t, group, parent, ownCopy: inOwnCopy(t, parent) });
  }
  for (const g of Object.keys(out) as Group[]) out[g].sort((a, b) => b.thread.updated_at - a.thread.updated_at);
  return out;
}

/** How many things want the person: what waits, what is ready, what failed. */
export function wantsYou(groups: Record<Group, Entry[]>): number {
  return groups.needs_you.length + groups.ready.length + groups.failed.length;
}

/** What an entry is called in the list. */
export function entryTitle(e: Entry): string {
  if (e.thread.helper) return helperTask(e.thread);
  if (e.thread.side_of) return "Side question";
  return e.thread.title || "Untitled";
}
