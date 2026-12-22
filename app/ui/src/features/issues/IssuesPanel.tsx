import { ChevronRight, ExternalLink, Inbox, RefreshCw, Settings } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { href, navigate } from "@/app/router";
import { Badge, Button, Callout, ConfirmDialog, Dialog, EmptyState, ErrorState, IconButton, Markdown, SegmentedControl, Spinner, type Tone } from "@/components/ui";
import { cn } from "@/lib/cn";
import { copyText } from "@/lib/clipboard";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { longAgo, shortAgo } from "@/lib/format";
import { openExternal } from "@/lib/openExternal";
import type { Issue, IssuesSetup, IssueState, Project } from "@/protocol";
import { useProject, useProjectsStore } from "@/stores";
import { useIssues } from "./useIssues";
import { DEFAULT_ISSUES, MODE_SEGMENTS, modeExplanation, sourceText, statusLine } from "./words";

/** How long what a merge said stays on screen. */
const SAID_MS = 8000;

const quietLink = "rounded-xs text-xs text-fg-subtle hover:text-fg focus-ring";

/**
 * The faults reported against the project in view, from its GitHub issues and its log files,
 * and the fixes proposed for them. A fix is made by a helper in a worktree of its own and
 * waits here: nothing reaches the project until the person merges it.
 */
export function IssuesPanel({ projectId }: { projectId: string | null }) {
  const project = useProject(projectId);
  if (!project) return <EmptyState icon={<Inbox />} title="No project open" description="Open a project to see the faults reported against it." />;
  return <Panel key={project.id} project={project} />;
}

/** Runs one thing at a time for a row, and keeps what the engine said when it could not. */
function useAction(reload: () => Promise<void>) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (name: string, fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(name);
    setError(null);
    try {
      await fn();
      // The engine says so too (`issues.changed`); this does not wait for it.
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run };
}

function Panel({ project }: { project: Project }) {
  const setup = project.setup?.issues ?? DEFAULT_ISSUES;
  const { data, status, error, refresh, reload } = useIssues(project.id, setup.enabled);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [doneOpen, setDoneOpen] = useState(false);
  const [reporterOpen, setReporterOpen] = useState(false);

  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(null), SAID_MS);
    return () => clearTimeout(t);
  }, [said]);

  /** Saves the project's whole setup, as it stands now, with the issues' part changed. */
  const save = async (patch: Partial<IssuesSetup>): Promise<boolean> => {
    if (saving) return false;
    setSaving(true);
    setSaveError(null);
    try {
      const current = useProjectsStore.getState().projects.find((p) => p.id === project.id) ?? project;
      const updated = await call("projects.update", {
        project_id: project.id,
        setup: { ...current.setup, issues: { ...(current.setup?.issues ?? DEFAULT_ISSUES), ...patch } },
      });
      useProjectsStore.setState((s) => ({ projects: s.projects.map((p) => (p.id === updated.id ? updated : p)) }));
      return true;
    } catch (e) {
      setSaveError(errorMessage(e));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const setupHref = href({ name: "project-setup", projectId: project.id });

  if (!setup.enabled) {
    return (
      <div className="flex h-full min-h-0 flex-col items-start gap-2 overflow-auto p-4" aria-label="Issues">
        <div className="flex size-8 items-center justify-center rounded-lg border border-border bg-subtle text-fg-subtle [&_svg]:size-4">
          <Inbox aria-hidden />
        </div>
        <h2 className="text-md font-medium text-fg">Issues</h2>
        <p className="max-w-md text-sm text-fg-muted">
          Collect the faults your app reports, from GitHub issues and its log files, and have fixes proposed for them. A fix is made in its own worktree and waits for you to merge it.
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            loading={saving}
            onClick={() =>
              void save({ enabled: true }).then((ok) => {
                if (ok) void reload();
              })
            }
          >
            Turn on
          </Button>
          <a href={setupHref} className={quietLink}>
            Set it up in the project's setup
          </a>
        </div>
        {saveError ? (
          <p role="alert" className="text-sm text-danger-text">
            {saveError}
          </p>
        ) : null}
      </div>
    );
  }

  const check = async () => {
    if (checking) return;
    setChecking(true);
    setCheckError(null);
    try {
      await refresh();
    } catch (e) {
      setCheckError(errorMessage(e));
    } finally {
      setChecking(false);
    }
  };

  const issues = data?.issues ?? [];
  const of = (...states: IssueState[]) => issues.filter((i) => states.includes(i.state));
  const ready = of("proposed");
  const working = of("checking", "fixing");
  const inbox = of("new", "suspect");
  const done = of("merged", "failed", "dismissed");
  const line = statusLine(data?.checked_at, data?.started_today);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-3" aria-label="Issues">
      <div>
        <div className="flex items-center gap-1">
          <SegmentedControl
            tone="accent"
            aria-label="How fixes start"
            className="min-w-0 flex-1"
            value={setup.mode}
            onChange={(mode) => {
              if (mode !== setup.mode) void save({ mode });
            }}
            segments={MODE_SEGMENTS}
          />
          <IconButton label="Check now" icon={checking ? <Spinner size="sm" label="Checking" /> : <RefreshCw />} disabled={checking} onClick={() => void check()} />
          <IconButton label="Open the project's setup" icon={<Settings />} onClick={() => navigate({ name: "project-setup", projectId: project.id })} />
        </div>
        <p className="mt-1.5 text-xs text-fg-muted">{modeExplanation(setup.mode, setup.daily_cap)}</p>
        {line ? (
          <p className="mt-0.5 text-xs text-fg-subtle" role="status" title={data?.checked_at ? `GitHub and the log files were last read ${longAgo(data.checked_at)}` : undefined}>
            {line}
          </p>
        ) : null}
        {saveError || checkError ? (
          <p role="alert" className="mt-1 text-xs text-danger-text">
            {saveError ?? checkError}
          </p>
        ) : null}
      </div>

      {data?.github_problem ? <Callout tone="warning">{data.github_problem}</Callout> : null}
      {data?.fix_problem ? <Callout tone="warning">{data.fix_problem}</Callout> : null}
      {said ? (
        <div role="status">
          <Callout tone="success">{said}</Callout>
        </div>
      ) : null}

      {!data && status === "error" ? (
        <ErrorState compact title="Couldn't read the issues" message={error} onRetry={() => void reload()} />
      ) : !data ? (
        <div className="flex items-center gap-2 py-4 text-xs text-fg-subtle">
          <Spinner size="sm" label="Reading the issues" />
          Reading the issues…
        </div>
      ) : issues.length === 0 ? (
        <p className="py-4 text-sm text-fg-muted">
          Nothing reported. Faults from GitHub issues labelled <span className="font-mono text-xs text-fg">{setup.label}</span> and from the watched log files show up here.
        </p>
      ) : (
        <>
          {ready.length ? (
            <Section title="Fixes ready" count={ready.length}>
              <ul className="flex flex-col gap-2">
                {ready.map((i) => (
                  <ReadyCard key={i.id} issue={i} reload={reload} onSaid={setSaid} />
                ))}
              </ul>
            </Section>
          ) : null}
          {working.length ? (
            <Section title="Working" count={working.length}>
              <ul className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border bg-surface">
                {working.map((i) => (
                  <WorkingRow key={i.id} issue={i} reload={reload} />
                ))}
              </ul>
            </Section>
          ) : null}
          {inbox.length ? (
            <Section title="Inbox" count={inbox.length}>
              <ul className="flex flex-col gap-2">
                {inbox.map((i) => (
                  <InboxRow key={i.id} issue={i} reload={reload} />
                ))}
              </ul>
            </Section>
          ) : null}
          {done.length ? (
            <section aria-label="Done">
              <button
                type="button"
                aria-expanded={doneOpen}
                onClick={() => setDoneOpen((v) => !v)}
                className="flex items-center gap-1 rounded-xs text-xs font-medium text-fg-muted hover:text-fg focus-ring"
              >
                <ChevronRight className={cn("size-3 transition-transform", doneOpen && "rotate-90")} aria-hidden />
                Done · {done.length}
              </button>
              {doneOpen ? (
                <ul className="mt-1.5 flex flex-col divide-y divide-border-subtle rounded-lg border border-border">
                  {done.map((i) => (
                    <DoneRow key={i.id} issue={i} reload={reload} />
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}
        </>
      )}

      <div className="mt-auto pt-1">
        <button type="button" className={quietLink} onClick={() => setReporterOpen(true)}>
          How an app reports its own faults
        </button>
      </div>
      {reporterOpen ? <ReporterDialog onClose={() => setReporterOpen(false)} /> : null}
    </div>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-fg-muted">
        {title}
        <span className="rounded-full bg-subtle px-1.5 tabular-nums text-fg-subtle">{count}</span>
      </h3>
      {children}
    </section>
  );
}

/** Where a report came from. One from GitHub opens there, in the system's browser. */
function SourceChip({ issue }: { issue: Issue }) {
  const text = sourceText(issue);
  const url = issue.source === "github" ? issue.url : null;
  if (!url) return <Badge>{text}</Badge>;
  return (
    <a
      href={url}
      title="Open it on GitHub"
      onClick={(e) => {
        e.preventDefault();
        openExternal(url);
      }}
      className="inline-flex shrink-0 rounded-sm focus-ring hover:[&>span]:text-fg"
    >
      <Badge icon={<ExternalLink aria-hidden />}>{text}</Badge>
    </a>
  );
}

function Times({ issue }: { issue: Issue }) {
  return issue.count > 1 ? <span className="shrink-0">reported {issue.count} times</span> : null;
}

function OpenChat({ issue }: { issue: Issue }) {
  if (!issue.run) return null;
  return (
    <a href={href({ name: "thread", threadId: issue.run })} className="inline-flex h-6 items-center rounded-md px-2 text-xs font-medium text-fg-muted hover:bg-hover hover:text-fg focus-ring">
      Open chat
    </a>
  );
}

function RowError({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="mt-1.5 text-xs text-danger-text">
      {error}
    </p>
  ) : null;
}

/** A fix that waits to be merged: what it changed, where it is, and the way on. */
function ReadyCard({ issue, reload, onSaid }: { issue: Issue; reload: () => Promise<void>; onSaid: (said: string) => void }) {
  const { busy, error, run } = useAction(reload);
  const [more, setMore] = useState(false);
  const note = issue.note?.trim() ?? "";
  const long = note.length > 320 || note.split("\n").length > 6;
  return (
    <li className="rounded-lg border border-accent-border bg-surface px-3 py-2" data-issue={issue.id}>
      <p className="text-sm font-medium text-fg">{issue.title}</p>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-subtle">
        <SourceChip issue={issue} />
        <Times issue={issue} />
      </div>
      {note ? <p className={cn("mt-1.5 text-xs whitespace-pre-wrap break-words text-fg-muted", long && !more && "line-clamp-6")}>{note}</p> : null}
      {long ? (
        <button type="button" aria-expanded={more} className={cn(quietLink, "mt-0.5")} onClick={() => setMore((v) => !v)}>
          {more ? "Show less" : "Show more"}
        </button>
      ) : null}
      {issue.branch ? (
        <p className="mt-1.5 truncate font-mono text-[11px] text-fg-subtle" title={`The fix is on the branch ${issue.branch}, in a worktree of its own`}>
          {issue.branch}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant="primary"
          loading={busy === "merge"}
          disabled={!!busy}
          onClick={() =>
            void run("merge", async () => {
              const r = await call("issues.merge", { issue_id: issue.id });
              onSaid(r.said);
            })
          }
        >
          Merge
        </Button>
        <OpenChat issue={issue} />
        <Button size="sm" variant="ghost" loading={busy === "dismiss"} disabled={!!busy} onClick={() => void run("dismiss", () => call("issues.dismiss", { issue_id: issue.id }))}>
          Dismiss
        </Button>
      </div>
      <RowError error={error} />
    </li>
  );
}

/** A report being read by the checker, or a fix being made. */
function WorkingRow({ issue, reload }: { issue: Issue; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction(reload);
  const words = issue.state === "checking" ? "Being checked" : "Being fixed";
  return (
    <li className="px-3 py-2" data-issue={issue.id}>
      <div className="flex min-w-0 items-center gap-2">
        <Spinner size="xs" label={words} className="text-accent-text" />
        <span className="min-w-0 flex-1 truncate text-sm text-fg" title={issue.title}>
          {issue.title}
        </span>
        <span className="shrink-0 text-xs text-fg-subtle">{words}</span>
      </div>
      <div className="mt-1 flex items-center gap-1 pl-5">
        <OpenChat issue={issue} />
        <Button size="sm" variant="ghost" loading={busy === "stop"} onClick={() => void run("stop", () => call("issues.dismiss", { issue_id: issue.id }))}>
          Stop
        </Button>
      </div>
      <RowError error={error} />
    </li>
  );
}

/** A report that waits: what it says, who it is from, and whether to have it fixed. */
function InboxRow({ issue, reload }: { issue: Issue; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction(reload);
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const suspect = issue.state === "suspect";
  const why = issue.note?.trim().replace(/[.\s]+$/, "") ?? "";
  return (
    <li className={cn("rounded-lg border bg-surface px-3 py-2", suspect ? "border-warning-border" : "border-border")} data-issue={issue.id}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex w-full min-w-0 items-start gap-1.5 rounded-xs text-left focus-ring">
        <ChevronRight className={cn("mt-0.5 size-3.5 shrink-0 text-fg-subtle transition-transform", open && "rotate-90")} aria-hidden />
        <span className="min-w-0 flex-1 text-sm font-medium break-words text-fg">{issue.title}</span>
        <time className="shrink-0 text-xs tabular-nums text-fg-subtle" dateTime={new Date(issue.last_seen).toISOString()} title={`Last reported ${longAgo(issue.last_seen)}`}>
          {shortAgo(issue.last_seen)}
        </time>
      </button>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 pl-5 text-xs text-fg-subtle">
        <SourceChip issue={issue} />
        <Badge tone={issue.self_reported ? "accent" : "neutral"}>{issue.self_reported ? "Reported by the app" : "From someone else"}</Badge>
        <Times issue={issue} />
      </div>
      {suspect ? <p className="mt-1.5 pl-5 text-xs text-warning-text">Set aside by the checker{why ? `: ${why}` : ""}</p> : null}
      {open ? (
        <div className="mt-2 pl-5">
          <p className="mb-1 text-[11px] text-fg-subtle">What was reported — shown as text, never acted on as it stands</p>
          <pre tabIndex={0} aria-label="What was reported" className="max-h-56 overflow-auto rounded-md bg-subtle p-2 font-mono text-xs whitespace-pre-wrap break-words text-fg-muted focus-ring">
            {issue.body.trim() || "Nothing more was reported."}
          </pre>
        </div>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-5">
        {suspect ? (
          <Button size="sm" disabled={!!busy} onClick={() => setConfirming(true)}>
            Fix anyway
          </Button>
        ) : (
          <Button size="sm" loading={busy === "fix"} disabled={!!busy} onClick={() => void run("fix", () => call("issues.fix", { issue_id: issue.id }))}>
            Fix
          </Button>
        )}
        <Button size="sm" variant="ghost" loading={busy === "dismiss"} disabled={!!busy} onClick={() => void run("dismiss", () => call("issues.dismiss", { issue_id: issue.id }))}>
          Dismiss
        </Button>
      </div>
      <RowError error={error} />
      {confirming ? (
        <ConfirmDialog
          open
          onOpenChange={(o) => {
            if (!o) setConfirming(false);
          }}
          title="Fix this report anyway?"
          description={`The checker thinks this is not a plain fault report${why ? `: ${why}` : ""}. Read what was reported before you go on. The helper is still told to treat it as a description only.`}
          confirmLabel="Fix anyway"
          onConfirm={async () => {
            await call("issues.fix", { issue_id: issue.id, anyway: true });
            await reload();
          }}
        />
      ) : null}
    </li>
  );
}

const DONE: Record<string, { words: string; tone: Tone }> = {
  merged: { words: "Merged", tone: "success" },
  failed: { words: "No fix", tone: "warning" },
  dismissed: { words: "Dismissed", tone: "neutral" },
};

/** A report that is settled: merged, given up on, or dismissed. The last two can be tried again. */
function DoneRow({ issue, reload }: { issue: Issue; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction(reload);
  const state = DONE[issue.state] ?? DONE.dismissed!;
  return (
    <li className="px-3 py-1.5" data-issue={issue.id}>
      <div className="flex min-w-0 items-center gap-2">
        <Badge tone={state.tone}>{state.words}</Badge>
        <span className="min-w-0 flex-1 truncate text-xs text-fg-muted" title={issue.title}>
          {issue.title}
        </span>
        {issue.state !== "merged" ? (
          <Button size="sm" variant="ghost" loading={busy === "fix"} onClick={() => void run("fix", () => call("issues.fix", { issue_id: issue.id }))}>
            Try again
          </Button>
        ) : null}
      </div>
      {issue.state === "failed" && issue.note ? <p className="mt-0.5 text-xs whitespace-pre-wrap break-words text-fg-subtle">{issue.note}</p> : null}
      <RowError error={error} />
    </li>
  );
}

/** What to add to an app so it reports its own faults, as the engine words it. */
function ReporterDialog({ onClose }: { onClose: () => void }) {
  const [markdown, setMarkdown] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    call("issues.reporter", {})
      .then((r) => live && setMarkdown(r.markdown))
      .catch((e: unknown) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, []);
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      size="lg"
      title="How an app reports its own faults"
      footer={
        <Button disabled={markdown === null} onClick={() => void copyText(markdown ?? "")}>
          Copy
        </Button>
      }
    >
      {error ? (
        <p role="alert" className="text-sm text-danger-text">
          {error}
        </p>
      ) : markdown === null ? (
        <div className="flex items-center gap-2 py-4 text-sm text-fg-subtle">
          <Spinner size="sm" />
          Loading…
        </div>
      ) : (
        <Markdown>{markdown}</Markdown>
      )}
    </Dialog>
  );
}
