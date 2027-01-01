import { GitBranch } from "lucide-react";
import { useState } from "react";
import { Button, EmptyState, ErrorState, SkeletonText } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { isMac } from "@/lib/keys/chords";
import type { WorkspaceRef } from "@/protocol";
import { loadGitStatus, putGitStatus, useGitStatus } from "@/stores";
import { ChangesList } from "./ChangesList";
import { CommitBox } from "./CommitBox";
import { Header } from "./Header";
import { PullRequest } from "./PullRequest";
import { useBranches } from "./useBranches";
import { GitProvider, useGit } from "./useGit";
import "./commands";

/** The person's own git workflow: branch, stage, commit, push, pull request. */
export function GitPanel({ workspace }: { workspace: WorkspaceRef | null }) {
  if (!workspace) return <EmptyState compact icon={<GitBranch />} title="No project open" description="Open a project or a chat to see its git state." />;
  return <Git workspace={workspace} />;
}

function Git({ workspace }: { workspace: WorkspaceRef }) {
  const entry = useGitStatus(workspace);
  const git = entry?.git;

  if (entry?.status === "error" && !git) {
    if (entry.errorCode === "git_not_installed")
      return <EmptyState compact icon={<GitBranch />} title="Git isn't installed" description={isMac ? "Open Terminal, run xcode-select --install, then reopen this tab." : "Install git from git-scm.com, then reopen this tab."} />;
    return <ErrorState compact message={entry.error ?? "Couldn't read the git state."} onRetry={() => void loadGitStatus(workspace)} />;
  }
  if (!git) return <SkeletonText className="p-3" />;
  if (!git.is_repo) return <NotARepo workspace={workspace} />;
  return (
    <GitProvider workspace={workspace} git={git}>
      <Repo />
    </GitProvider>
  );
}

function NotARepo({ workspace }: { workspace: WorkspaceRef }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const init = async () => {
    setBusy(true);
    setError(null);
    try {
      putGitStatus(await call("git.init", { workspace }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <EmptyState
      compact
      icon={<GitBranch />}
      title="This folder isn't a git repository"
      description={error ?? "Initialising makes a repository here with a first commit of what is in the folder."}
      action={
        <Button size="sm" variant="primary" loading={busy} onClick={() => void init()}>
          Initialise a repository
        </Button>
      }
    />
  );
}

function Repo() {
  const { workspace, git } = useGit();
  const { data, reload } = useBranches(workspace, git);
  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      <Header branches={data} reload={reload} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ChangesList />
        <PullRequest branches={data} />
      </div>
      <CommitBox />
    </div>
  );
}