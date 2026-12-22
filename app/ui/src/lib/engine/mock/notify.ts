import type { WorkspaceRef } from "@/protocol";
import type { MockContext } from "./state";
import type { Workspace } from "./workspace";

/** Every way the UI may name this workspace: its project, and each thread working in it. */
export function refsOf(ctx: MockContext, ws: Workspace): WorkspaceRef[] {
  const refs: WorkspaceRef[] = [];
  for (const [projectId, w] of ctx.state.projectWorkspaces) if (w === ws) refs.push({ kind: "project", project_id: projectId });
  for (const rec of ctx.state.threads.values()) if (rec.workspace === ws) refs.push({ kind: "thread", thread_id: rec.thread.id });
  return refs;
}

/** Tells the UI that files changed on disk in a workspace (`[]` for "many"), and its git status. */
export function workspaceChanged(ctx: MockContext, ws: Workspace, paths: string[]): void {
  for (const ref of refsOf(ctx, ws)) {
    ctx.emit("files.changed", { workspace: ref, paths });
    if (ws.isRepo) ctx.emit("git.changed", ws.status(ref));
  }
}

/** Tells the UI the git status changed (a commit, a checkout), without file changes. */
export function gitChanged(ctx: MockContext, ws: Workspace): void {
  for (const ref of refsOf(ctx, ws)) ctx.emit("git.changed", ws.status(ref));
}
