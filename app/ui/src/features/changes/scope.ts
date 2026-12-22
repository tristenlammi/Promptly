import type { CheckpointRef, CheckpointsDiffParams, GitDiffBase, GitDiffParams, Turn, WorkspaceRef } from "@/protocol";

/**
 * What the Changes panel compares. The person picks one; `resolveScope` turns it into a request
 * once the thread's turns (and, for git, the repository) are known.
 */
export type Scope =
  | { kind: "thread" }
  | { kind: "last" }
  | { kind: "turn"; turnId: string }
  | { kind: "git-head" }
  | { kind: "git-branch" };

/** A scope made concrete: where its diff comes from, and what "revert" goes back to. */
export type ResolvedScope =
  | {
      source: "checkpoints";
      key: string;
      label: string;
      from: string;
      to: CheckpointRef;
      /** The saved point a revert puts files back to. */
      revertTo: string;
      /** The right side is the folder as it is now, so it moves when files change. */
      live: boolean;
      /** Revert every file in the scope with one restore of the whole workspace (no `paths`). */
      revertAllWholeWorkspace: boolean;
      turnId: string | null;
    }
  | { source: "git"; key: string; label: string; against: GitDiffBase; live: true }
  | { source: "none"; key: string; label: string; reason: string; live: false };

export interface ScopeContext {
  /** The thread's turns, oldest first. */
  turns: Turn[];
  isRepo: boolean | null;
  /** The branch "Against <branch>" compares with. */
  baseBranch: string | null;
}

/** The turns that have a saved point to compare from, oldest first. */
export function reviewableTurns(turns: Turn[]): Turn[] {
  return turns.filter((t) => !!t.checkpoint_before);
}

function turnScope(t: Turn, key: string, label: string): ResolvedScope {
  const before = t.checkpoint_before!;
  return {
    source: "checkpoints",
    key: `${key}:${before}:${t.checkpoint_after ?? "working"}`,
    label,
    from: before,
    to: t.checkpoint_after ? { kind: "checkpoint", id: t.checkpoint_after } : { kind: "working" },
    revertTo: before,
    live: !t.checkpoint_after,
    revertAllWholeWorkspace: false,
    turnId: t.id,
  };
}

export function resolveScope(scope: Scope, ctx: ScopeContext): ResolvedScope {
  const turns = reviewableTurns(ctx.turns);
  switch (scope.kind) {
    case "thread": {
      const first = turns[0];
      if (!first) return { source: "none", key: "thread:none", label: "This thread", reason: "no-checkpoints", live: false };
      return {
        source: "checkpoints",
        key: `thread:${first.checkpoint_before}`,
        label: "This thread",
        from: first.checkpoint_before!,
        to: { kind: "working" },
        revertTo: first.checkpoint_before!,
        live: true,
        revertAllWholeWorkspace: true,
        turnId: null,
      };
    }
    case "last": {
      const last = turns[turns.length - 1];
      if (!last) return { source: "none", key: "last:none", label: "Last turn", reason: "no-checkpoints", live: false };
      return turnScope(last, "last", "Last turn");
    }
    case "turn": {
      const idx = turns.findIndex((t) => t.id === scope.turnId);
      const t = turns[idx];
      if (!t) return { source: "none", key: `turn:${scope.turnId}:none`, label: "A turn", reason: "turn-gone", live: false };
      return turnScope(t, `turn:${t.id}`, `Turn ${idx + 1}`);
    }
    case "git-head":
      if (ctx.isRepo === false) return { source: "none", key: "git-head:none", label: "Uncommitted", reason: "not-repo", live: false };
      return { source: "git", key: "git-head", label: "Uncommitted", against: { kind: "head" }, live: true };
    case "git-branch":
      if (ctx.isRepo === false) return { source: "none", key: "git-branch:none", label: "Against branch", reason: "not-repo", live: false };
      if (!ctx.baseBranch) return { source: "none", key: "git-branch:nobranch", label: "Against branch", reason: "no-branch", live: false };
      return {
        source: "git",
        key: `git-branch:${ctx.baseBranch}`,
        label: `Against ${ctx.baseBranch}`,
        against: { kind: "branch", branch: ctx.baseBranch },
        live: true,
      };
  }
}

/** The request for a scope's diff: every file, or one (`path`), with or without patches. */
export function diffRequest(
  scope: Extract<ResolvedScope, { source: "checkpoints" | "git" }>,
  threadId: string,
  workspace: WorkspaceRef,
  opts: { path: string | null; summaryOnly: boolean },
):
  | { method: "checkpoints.diff"; params: CheckpointsDiffParams }
  | { method: "git.diff"; params: GitDiffParams } {
  if (scope.source === "checkpoints")
    return {
      method: "checkpoints.diff",
      params: {
        thread_id: threadId,
        from: { kind: "checkpoint", id: scope.from },
        to: scope.to,
        path: opts.path,
        summary_only: opts.summaryOnly,
      },
    };
  return { method: "git.diff", params: { workspace, against: scope.against, path: opts.path, summary_only: opts.summaryOnly } };
}

/** Two scopes are the same choice (for the picker). */
export function sameScope(a: Scope, b: Scope): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind !== "turn" || a.turnId === (b as { turnId: string }).turnId;
}
