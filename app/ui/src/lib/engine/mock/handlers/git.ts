import type { MethodName, WorkspaceRef } from "@/protocol";
import { gitChanged, workspaceChanged } from "../notify";
import type { Workspace } from "../workspace";
import { checkPath, fail, workspaceOf, type HandlerContext, type HandlerGroup } from "./common";

type GitMethods = Extract<MethodName, `git.${string}`>;

/** Why a repository without a remote has no pull requests (the engine's sentence). */
const NO_PR_REMOTE = "This repository has no remote, so there is nowhere to open a pull request.";

export function gitHandlers(ctx: HandlerContext): HandlerGroup<GitMethods> {
  const repo = (ref: WorkspaceRef): Workspace => {
    const ws = workspaceOf(ctx, ref);
    if (!ws.isRepo) fail("git_not_a_repo", "This folder isn't a git repository yet. Set one up first.");
    return ws;
  };
  const remote = (ws: Workspace) => {
    if (!ws.hasRemote) fail("git_no_remote", "This repository has no remote to push to. Add one first (for example with `git remote add origin <address>`).");
  };
  let prNumber = 41;

  return {
    "git.status": (p) => workspaceOf(ctx, p.workspace).status(p.workspace),
    "git.diff": (p) => ({ files: repo(p.workspace).diff(p.against, p.path ? checkPath(p.path) : null, p.summary_only) }),
    "git.branches": (p) => {
      const ws = repo(p.workspace);
      return { branches: ws.branches, default_branch: ws.defaultBranch };
    },
    "git.checkout": (p) => {
      const ws = repo(p.workspace);
      const name = p.branch.trim();
      if (!name) fail("invalid", `"${name}" can't be used as a branch name.`);
      const existing = ws.branches.find((b) => b.name === name);
      if (p.create) {
        if (existing) fail("conflict", `A branch called ${name} already exists.`);
        ws.branches.push({ name, current: false, remote: false, upstream: null });
      } else {
        if (!existing) fail("not_found", `There is no branch called ${name}.`);
        if (existing.worktree_path) fail("conflict", `${name} is already checked out in another worktree (${existing.worktree_path}). Open that one, or pick another branch.`);
        if (existing.remote) {
          const local = name.replace(/^origin\//, "");
          if (!ws.branches.some((b) => b.name === local)) ws.branches.push({ name: local, current: false, remote: false, upstream: name });
          ws.checkout(local);
          gitChanged(ctx, ws);
          return ws.status(p.workspace);
        }
      }
      ws.checkout(name);
      gitChanged(ctx, ws);
      return ws.status(p.workspace);
    },
    "git.init": (p) => {
      const ws = workspaceOf(ctx, p.workspace);
      if (ws.isRepo) fail("conflict", "This folder is already part of a git repository.");
      ws.init();
      for (const project of ctx.state.projects) if (ctx.state.projectWorkspaces.get(project.id) === ws) project.is_git = true;
      ctx.emit("projects.changed", { projects: ctx.state.projects });
      gitChanged(ctx, ws);
      return ws.status(p.workspace);
    },
    "git.stage": (p) => {
      const ws = repo(p.workspace);
      ws.stage(p.paths.map(checkPath));
      gitChanged(ctx, ws);
      return ws.status(p.workspace);
    },
    "git.unstage": (p) => {
      const ws = repo(p.workspace);
      ws.unstage(p.paths.map(checkPath));
      gitChanged(ctx, ws);
      return ws.status(p.workspace);
    },
    "git.discard": (p) => {
      const ws = repo(p.workspace);
      if (p.paths.length === 0) fail("invalid", "Say which files to discard. Discarding everything at once isn't offered.");
      const paths = p.paths.map(checkPath);
      ws.discard(paths);
      workspaceChanged(ctx, ws, paths);
      return ws.status(p.workspace);
    },
    "git.commit": (p) => {
      const ws = repo(p.workspace);
      if (!p.message.trim()) fail("invalid", "Write a message describing the commit first.");
      if (ws.conflicted.size > 0) fail("git_commit_failed", "The commit didn't go through: Committing is not possible because you have unmerged files.");
      // A pre-commit hook that says no: the workspace's own, or any commit whose message says "hook".
      const hook = ws.failingHook ?? (/\bhook\b/i.test(p.message) ? "lint says nope" : null);
      if (hook) fail("git_commit_failed", `The commit didn't go through: ${hook}`);
      const commit = ws.commit(p.all, p.message) ?? fail("conflict", "There is nothing to commit. Stage some changes first.");
      gitChanged(ctx, ws);
      return { commit };
    },
    "git.push": async (p) => {
      const ws = repo(p.workspace);
      remote(ws);
      await ctx.sleep(800);
      const branch = ws.branch ?? fail("conflict", "No branch is checked out right now (HEAD is detached). Check out a branch first.");
      const first = !ws.upstream;
      ws.upstream = `origin/${branch}`;
      ws.branches = ws.branches.map((b) => (b.name === branch ? { ...b, upstream: ws.upstream } : b));
      const pushed = ws.ahead;
      ws.ahead = 0;
      gitChanged(ctx, ws);
      return {
        remote: "origin",
        branch,
        output: `To github.com:sam/acme-web.git\n   ${ws.headSha}  ${branch} -> ${branch}${first ? `\nbranch '${branch}' set up to track 'origin/${branch}'.` : ""}\n(${pushed} commit${pushed === 1 ? "" : "s"})`,
      };
    },
    "git.pull": async (p) => {
      const ws = repo(p.workspace);
      remote(ws);
      await ctx.sleep(700);
      const n = ws.behind;
      ws.behind = 0;
      gitChanged(ctx, ws);
      return { output: n > 0 ? `Fast-forward\n ${n} commit${n === 1 ? "" : "s"} pulled.` : "Already up to date." };
    },
    "git.fetch": async (p) => {
      const ws = repo(p.workspace);
      remote(ws);
      await ctx.sleep(500);
      return { output: "From github.com:sam/acme-web\n * [new branch]      release-1.5 -> origin/release-1.5" };
    },
    "git.pull_request": (p) => {
      const ws = repo(p.workspace);
      if (!ws.hasRemote) return { pull_request: null, unavailable: NO_PR_REMOTE };
      return { pull_request: ws.pullRequest, unavailable: null };
    },
    "git.create_pull_request": async (p) => {
      const ws = repo(p.workspace);
      if (!p.title.trim()) fail("invalid", "Give the pull request a title first.");
      if (!ws.hasRemote) fail("git_pr_unavailable", NO_PR_REMOTE);
      if (ws.pullRequest) fail("conflict", `${ws.branch ?? "This branch"} already has a pull request: ${ws.pullRequest.url}`);
      if (ws.branch === (p.base ?? ws.defaultBranch)) fail("conflict", "This branch is the one it would merge into. Switch to a feature branch first.");
      await ctx.sleep(1200);
      ws.ahead = 0;
      ws.upstream = `origin/${ws.branch}`;
      prNumber += 1;
      ws.pullRequest = { url: `https://github.com/sam/acme-web/pull/${prNumber}`, number: prNumber, state: p.draft ? "draft" : "open", title: p.title.trim() };
      gitChanged(ctx, ws);
      return ws.pullRequest;
    },
  };
}
