import { ArrowDown, ArrowUp, CloudDownload, Download, Upload } from "lucide-react";
import type { ReactNode } from "react";
import { Badge, Button, Callout, toast } from "@/components/ui";
import { call } from "@/lib/engine";
import type { GitBranchesResult } from "@/protocol";
import { BranchPicker } from "./BranchPicker";
import { useGitCommand } from "./commandBus";
import { plural } from "./lib";
import { LONG_CALL, useGit } from "./useGit";

const NO_REMOTE = "This repository has no remote. Add one with `git remote add origin <address>` to push, pull and open pull requests.";

/** The first line of git's words, or a fallback when git said nothing. */
function gist(output: string, fallback: string): string {
  const line = output.split(/\r?\n/).find((l) => l.trim());
  return line?.trim() || fallback;
}

function busyAdvice(busy: string): string {
  if (busy === "rebase") return "A rebase is in progress. Resolve the conflicted files and stage them, then finish it with `git rebase --continue` in a terminal, or stop with `git rebase --abort`.";
  if (busy === "merge") return "A merge is in progress. Resolve the conflicted files, stage them and commit to finish it, or stop with `git merge --abort` in a terminal.";
  return `A ${busy} is in progress. Finish or abort it in a terminal before switching branches or pulling.`;
}

function Action({ reason, children }: { reason: string | null; children: ReactNode }) {
  return (
    <span title={reason ?? undefined} className="inline-flex">
      {children}
    </span>
  );
}

export function Header({ branches, reload }: { branches: GitBranchesResult | null; reload: () => Promise<void> }) {
  const { workspace, git, running, runToast } = useGit();
  const anyRunning = !!running;
  const detached = git.branch === null;
  const lastCommit = git.last_commit_subject?.trim() || null;
  const noRemote = !git.has_remote;
  const mid = !!git.busy;

  const pushReason = noRemote ? "This repository has no remote to push to." : detached ? "No branch is checked out (HEAD is detached)." : null;
  const pullReason = noRemote
    ? "This repository has no remote to pull from."
    : !git.upstream
      ? "This branch has no upstream yet. Publish it first."
      : mid
        ? "Finish the merge or rebase first."
        : null;
  const fetchReason = noRemote ? "This repository has no remote to fetch from." : null;

  const fetch = async () => {
    const out = await runToast("fetch", "Couldn't fetch", () => call("git.fetch", { workspace }, LONG_CALL));
    if (out) {
      toast.success("Fetched", { description: gist(out.output, "Nothing new on the remote.") });
      void reload();
    }
  };
  const pull = async () => {
    const out = await runToast("pull", "Couldn't pull", () => call("git.pull", { workspace }, LONG_CALL));
    if (out) toast.success("Pulled", { description: gist(out.output, "Already up to date.") });
  };
  const push = async () => {
    const out = await runToast("push", "Couldn't push", () => call("git.push", { workspace }, LONG_CALL));
    if (out) toast.success(git.upstream ? "Pushed" : "Branch published", { description: `${out.branch} on ${out.remote}` });
  };

  const guard = (reason: string | null, fn: () => Promise<void>) => () => {
    if (reason) toast.warning(reason);
    else if (!anyRunning) void fn();
  };
  useGitCommand("fetch", guard(fetchReason, fetch));
  useGitCommand("pull", guard(pullReason, pull));
  useGitCommand("push", guard(pushReason, push));

  const longRunning = running === "push" || running === "pull" || running === "fetch";

  return (
    <header className="flex flex-col gap-2 border-b border-border-subtle px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <BranchPicker data={branches} reload={reload} disabled={mid} />
        {git.ahead ? (
          <Badge tone="accent" icon={<ArrowUp className="size-3" />}>
            <span aria-label={`${plural(git.ahead, "commit")} ahead`}>{git.ahead}</span>
          </Badge>
        ) : null}
        {git.behind ? (
          <Badge tone="warning" icon={<ArrowDown className="size-3" />}>
            <span aria-label={`${plural(git.behind, "commit")} behind`}>{git.behind}</span>
          </Badge>
        ) : null}
        {git.upstream ? <span className="min-w-0 truncate text-2xs text-fg-subtle">{git.upstream}</span> : null}
      </div>
      {lastCommit ? (
        <p className="truncate text-xs text-fg-muted" title={lastCommit}>
          <span className="text-fg-subtle">Last commit: </span>
          {lastCommit}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <Action reason={fetchReason}>
          <Button size="sm" icon={<CloudDownload />} disabled={!!fetchReason || (anyRunning && running !== "fetch")} loading={running === "fetch"} onClick={() => void fetch()}>
            Fetch
          </Button>
        </Action>
        <Action reason={pullReason}>
          <Button size="sm" icon={<Download />} disabled={!!pullReason || (anyRunning && running !== "pull")} loading={running === "pull"} onClick={() => void pull()}>
            Pull
          </Button>
        </Action>
        <Action reason={pushReason}>
          <Button
            size="sm"
            variant={git.upstream || noRemote ? "secondary" : "primary"}
            icon={<Upload />}
            disabled={!!pushReason || (anyRunning && running !== "push")}
            loading={running === "push"}
            onClick={() => void push()}
          >
            {git.upstream ? "Push" : "Publish branch"}
          </Button>
        </Action>
      </div>
      {longRunning ? (
        <p role="status" className="text-xs text-fg-muted">
          {running === "push" ? "Pushing" : running === "pull" ? "Pulling" : "Fetching"}… this can take a minute or two on a slow connection.
        </p>
      ) : null}
      {noRemote ? <p className="text-xs text-fg-subtle">{NO_REMOTE}</p> : null}
      {git.busy ? <Callout tone="warning" title={`A ${git.busy} is in progress`}>{busyAdvice(git.busy)}</Callout> : null}
    </header>
  );
}
