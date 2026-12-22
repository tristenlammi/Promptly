import { ExternalLink, GitPullRequest as PrIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Input, Select, SkeletonText, Switch, Textarea, toast, type Tone } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { openExternal } from "@/lib/openExternal";
import type { GitBranchesResult, GitPullRequest, GitPullRequestResult } from "@/protocol";
import { useConnectionStore, useThreadSummary, workspaceKey } from "@/stores";
import { useGitCommand } from "./commandBus";
import { LONG_CALL, useGit } from "./useGit";

const stateTone: Record<string, Tone> = { open: "success", draft: "neutral", merged: "accent", closed: "danger" };

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; result: GitPullRequestResult };

/** The branch's pull request, or the form to open one, or why neither is possible. */
export function PullRequest({ branches }: { branches: GitBranchesResult | null }) {
  const { workspace, git, running } = useGit();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [creating, setCreating] = useState(false);
  const connection = useConnectionStore((s) => s.state.status);
  const section = useRef<HTMLElement>(null);
  const ws = useRef(workspace);
  ws.current = workspace;
  const key = workspaceKey(workspace);
  const skip = !git.has_remote || git.branch === null;

  useEffect(() => {
    if (skip) return;
    let cancelled = false;
    call("git.pull_request", { workspace: ws.current }, LONG_CALL)
      .then((result) => !cancelled && setLoad({ status: "ready", result }))
      .catch((e) => !cancelled && setLoad({ status: "error", message: errorMessage(e) }));
    return () => {
      cancelled = true;
    };
    // `key` stands for the workspace; a push or a new branch can change the answer.
  }, [key, skip, git.branch, git.upstream, git.has_remote, connection]);

  useGitCommand("pullRequest", () => {
    setCreating(true);
    section.current?.scrollIntoView?.({ block: "nearest" });
  });

  const result = load.status === "ready" ? load.result : null;
  const pr = result?.pull_request ?? null;
  const unavailable = !git.has_remote
    ? "This repository has no remote, so there is nowhere to open a pull request."
    : git.branch === null
      ? "No branch is checked out right now, so there is no pull request to show."
      : (result?.unavailable ?? null);

  return (
    <section ref={section} aria-label="Pull request" className="border-t border-border-subtle px-3 py-2">
      <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-fg-muted">
        <PrIcon className="size-3.5" /> Pull request
      </h3>
      {!skip && load.status === "loading" ? <SkeletonText lines={2} /> : null}
      {!skip && load.status === "error" ? <p role="alert" className="text-xs text-danger-text">{load.message}</p> : null}
      {unavailable ? (
        <p className="text-xs text-fg-muted">
          {unavailable}
          {git.has_remote && /\bgh\b/i.test(unavailable) ? (
            <>
              {" "}
              <span className="text-fg-subtle">Pull requests use GitHub's `gh` program: install it from cli.github.com, then run `gh auth login`.</span>
            </>
          ) : null}
        </p>
      ) : null}
      {pr ? <Existing pr={pr} /> : null}
      {!pr && !unavailable && load.status === "ready" ? (
        creating ? (
          <Form branches={branches} onDone={(p) => { setLoad({ status: "ready", result: { pull_request: p, unavailable: null } }); setCreating(false); }} onCancel={() => setCreating(false)} />
        ) : (
          <div className="flex flex-col gap-1">
            <p className="text-xs text-fg-subtle">This branch has no pull request yet.</p>
            <div>
              <Button size="sm" icon={<PrIcon />} disabled={!!running} onClick={() => setCreating(true)}>
                Create pull request
              </Button>
            </div>
          </div>
        )
      ) : null}
    </section>
  );
}

function Existing({ pr }: { pr: GitPullRequest }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-start gap-1.5">
        <Badge tone={stateTone[pr.state] ?? "neutral"}>{pr.state}</Badge>
        <span className="min-w-0 flex-1 text-sm font-medium">{pr.title}</span>
      </div>
      <a
        href={pr.url}
        onClick={(e) => {
          e.preventDefault();
          openExternal(pr.url);
        }}
        className="focus-ring inline-flex w-fit items-center gap-1 rounded-sm text-xs text-accent-text hover:underline"
      >
        {pr.number != null ? `Open #${pr.number}` : "Open the pull request"} <ExternalLink className="size-3" />
      </a>
    </div>
  );
}

function Form({
  branches,
  onDone,
  onCancel,
}: {
  branches: GitBranchesResult | null;
  onDone: (p: GitPullRequest) => void;
  onCancel: () => void;
}) {
  const { workspace, git, running, run } = useGit();
  const thread = useThreadSummary(workspace.kind === "thread" ? workspace.thread_id : null);
  const [title, setTitle] = useState(() => git.last_commit_subject?.trim() || thread?.title || "");
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const [base, setBase] = useState("");
  const [error, setError] = useState<string | null>(null);

  const options = useMemo(() => {
    const names = new Set<string>();
    for (const b of branches?.branches ?? []) {
      const n = b.remote ? b.name.replace(/^[^/]+\//, "") : b.name;
      if (n !== git.branch) names.add(n);
    }
    if (branches?.default_branch) names.add(branches.default_branch);
    return [...names].map((n) => ({ value: n, label: n === branches?.default_branch ? `${n} (default)` : n }));
  }, [branches, git.branch]);
  const chosen = base || branches?.default_branch || options[0]?.value || "";
  const needsPush = !git.upstream || git.ahead > 0;

  const submit = async () => {
    setError(null);
    const out = await run("pr", () =>
      call("git.create_pull_request", { workspace, title: title.trim(), body, base: chosen || null, draft }, LONG_CALL),
    );
    if (out.ok) {
      toast.success(draft ? "Draft pull request opened" : "Pull request opened", { description: out.value.title });
      onDone(out.value);
    } else if (out.code !== "busy") setError(out.message);
  };

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Input aria-label="Pull request title" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
      <Textarea aria-label="Pull request description" placeholder="Description (optional)" minRows={3} maxRows={8} value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <label className="flex items-center gap-1.5 text-xs text-fg-muted">
          Into
          <Select size="sm" aria-label="Base branch" value={chosen} onChange={setBase} options={options} />
        </label>
        <label className="flex items-center gap-1.5 text-xs text-fg-muted">
          <Switch size="sm" aria-label="Draft" checked={draft} onChange={setDraft} /> Draft
        </label>
      </div>
      {needsPush ? <p className="text-2xs text-fg-subtle">The branch is pushed first, so this can take a minute.</p> : null}
      {error ? <p role="alert" className="text-xs text-danger-text">{error}</p> : null}
      <div className="flex gap-1.5">
        <Button size="sm" variant="primary" type="submit" loading={running === "pr"} disabled={!!running && running !== "pr"}>
          Create pull request
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={running === "pr"}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
