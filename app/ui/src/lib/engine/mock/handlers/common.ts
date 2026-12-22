import type { MethodName, WorkspaceRef } from "@/protocol";
import { EngineError, type Params, type Result } from "../../types";
import type { Agent } from "../agent";
import type { MockContext, ThreadRecord } from "../state";
import type { Workspace } from "../workspace";

/** What every handler gets. */
export interface HandlerContext extends MockContext {
  agent: Agent;
  /** Saves the settings when the mock was asked to keep them. */
  saveSettings(): void;
}

export type Handler<M extends MethodName> = (p: Params<M>) => Result<M> | Promise<Result<M>>;
export type Handlers = { [M in MethodName]: Handler<M> };
export type HandlerGroup<K extends MethodName> = { [M in K]: Handler<M> };

export function fail(code: string, message: string): never {
  throw new EngineError({ code, message });
}

export function threadRecord(ctx: MockContext, threadId: string): ThreadRecord {
  return ctx.state.threads.get(threadId) ?? fail("not_found", "That thread no longer exists.");
}

export function workspaceOf(ctx: MockContext, ref: WorkspaceRef): Workspace {
  if (ref.kind === "project") {
    return ctx.state.projectWorkspaces.get(ref.project_id) ?? fail("not_found", "That project no longer exists.");
  }
  return threadRecord(ctx, ref.thread_id).workspace;
}

/** A relative path with forward slashes that stays inside the workspace. */
export function checkPath(path: string): string {
  const p = path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.split("/").includes("..")) {
    fail("invalid", "That path is outside the workspace.");
  }
  return p;
}
