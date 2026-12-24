import { LayoutList } from "lucide-react";
import { useMemo, useState } from "react";
import { Badge, EmptyState, Spinner } from "@/components/ui";
import { href } from "@/app/router";
import { showRightTab } from "@/app/layout";
import { waitingWords } from "@/lib/needsYou";
import { cn } from "@/lib/cn";
import { plural, shortAgo } from "@/lib/format";
import type { Thread } from "@/protocol";
import { useFixesReady, useJobRuns, useJobsReady, useProject, useProviders, useThreadsStore } from "@/stores";
import { UsageSection } from "./UsageSection";
import { DONE_SHOWN, GROUPS, entryTitle, overview, wantsYou, type Entry, type Group } from "./model";

const TONE: Record<Group, "warning" | "accent" | "danger" | "neutral" | "success"> = {
  needs_you: "warning",
  ready: "accent",
  failed: "danger",
  working: "neutral",
  unread: "accent",
  idle: "neutral",
  done: "success",
};

/** What a project's threads look like to the overview, packed so a selector can return it. */
function useProjectThreads(projectId: string | null): Thread[] {
  const key = useThreadsStore((s) =>
    Object.values(s.byId)
      .filter((t) => t.project_id === projectId)
      .map((t) => `${t.id}:${t.status}:${t.updated_at}:${t.unread ? 1 : 0}:${t.archived ? 1 : 0}:${t.helper?.merged_at ?? ""}:${t.waits_for ?? ""}`)
      .join("\n"),
  );
  return useMemo(
    () => Object.values(useThreadsStore.getState().byId).filter((t) => t.project_id === projectId),
    // The key changes whenever anything shown here does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, projectId],
  );
}

/** The chats of a project's repeat jobs. */
function useJobThreads(projectId: string | null): ReadonlySet<string> {
  const runs = useJobRuns(projectId);
  return useMemo(() => new Set(runs.flatMap((r) => [r.run, r.reviewer]).filter((id) => id != null)), [runs]);
}

/** What waits for the person in a project: for a count on the Overview button. */
export function useWantsYou(projectId: string | null | undefined): number {
  const threads = useProjectThreads(projectId ?? null);
  const jobs = useJobThreads(projectId ?? null);
  return useMemo(() => (projectId ? wantsYou(overview(threads, projectId, jobs)) : 0), [threads, projectId, jobs]);
}

function Row({ entry, agent }: { entry: Entry; agent: string }) {
  const t = entry.thread;
  // A helper's task and a side question are opened where they are shown in full.
  const what = t.helper ? (t.helper.task === entryTitle(entry) ? null : t.helper.task) : t.preview;
  const where = entry.parent && (t.helper || t.side_of) ? `for ${entry.parent.title || "a thread"}` : null;
  return (
    <li>
      <a
        href={href({ name: "thread", threadId: t.id })}
        data-overview-thread={t.id}
        className={cn(
          "flex min-w-0 flex-col gap-0.5 rounded-lg border bg-surface px-3 py-2 hover:bg-surface-hover focus-ring",
          entry.group === "needs_you" ? "border-warning-border" : "border-border",
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          {entry.group === "working" ? <Spinner size="xs" label="Working" /> : null}
          <span className="min-w-0 truncate text-sm font-medium text-fg">{entryTitle(entry)}</span>
          <span className="min-w-0 shrink truncate text-xs text-fg-subtle">
            {t.helper ? `${t.helper.name} · ` : ""}
            {agent}
            {where ? ` · ${where}` : ""}
          </span>
          <span className="ml-auto shrink-0 text-xs text-fg-subtle">{shortAgo(t.updated_at)}</span>
        </span>
        {entry.group === "needs_you" && t.waits_for ? <span className="text-xs font-medium text-warning-text">{waitingWords(t)}</span> : null}
        {what ? <span className="line-clamp-2 text-xs text-fg-muted">{what}</span> : null}
        {entry.group === "ready" && t.workspace.branch ? (
          <span className="truncate font-mono text-[11px] text-fg-subtle" title="The branch its work is on">
            {t.workspace.branch}
          </span>
        ) : null}
      </a>
    </li>
  );
}

/**
 * The whole project at a glance: every conversation and every task handed to a helper,
 * grouped by what it needs from the person, the most pressing first.
 */
export function OverviewPanel({ projectId }: { projectId: string | null }) {
  const project = useProject(projectId);
  const threads = useProjectThreads(projectId);
  const providers = useProviders();
  const fixes = useFixesReady(project?.id, !!project?.setup?.issues?.enabled);
  const jobThreads = useJobThreads(projectId);
  const jobs = useJobsReady(project?.id);
  const [allDone, setAllDone] = useState(false);
  const groups = useMemo(() => (projectId ? overview(threads, projectId, jobThreads) : null), [threads, projectId, jobThreads]);
  if (!project || !groups) return <EmptyState icon={<LayoutList />} title="No project open" description="Open a project to see where everything in it stands." />;

  const agentOf = (t: Thread) => {
    const p = providers.find((x) => x.id === t.provider_id);
    return `${p?.name ?? t.provider_id}${t.model ? ` · ${t.model}` : ""}`;
  };
  const wants = wantsYou(groups) + fixes + jobs;
  const working = groups.working.length;
  const shown = GROUPS.filter((g) => groups[g.group].length > 0);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-3" aria-label="Overview">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted" role="status">
        <span className="font-medium text-fg">{wants ? `${plural(wants, "thing")} for you` : "Nothing needs you"}</span>
        <span>{working ? `${working} working` : "Nobody is working"}</span>
      </p>
      {fixes ? (
        <button
          type="button"
          onClick={() => showRightTab("issues", { toggle: false })}
          className="flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-left text-sm text-fg hover:bg-surface-hover focus-ring"
        >
          <Badge tone="accent">{fixes}</Badge>
          {fixes === 1 ? "A fix is ready for you to look at" : "Fixes are ready for you to look at"}
          <span className="ml-auto text-xs text-fg-subtle">Issues</span>
        </button>
      ) : null}
      {jobs ? (
        <button
          type="button"
          onClick={() => showRightTab("jobs", { toggle: false })}
          className="flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-left text-sm text-fg hover:bg-surface-hover focus-ring"
        >
          <Badge tone="accent">{jobs}</Badge>
          {jobs === 1 ? "A repeat job's work is ready for you to look at" : "Repeat jobs' work is ready for you to look at"}
          <span className="ml-auto text-xs text-fg-subtle">Jobs</span>
        </button>
      ) : null}
      {shown.length === 0 ? <p className="text-xs text-fg-subtle">Nothing here yet. Open the project's main chat and say what you want built.</p> : null}
      {shown.map((g) => {
        const entries = groups[g.group];
        const cut = g.group === "done" && !allDone ? entries.slice(0, DONE_SHOWN) : entries;
        return (
          <section key={g.group} aria-label={g.title}>
            <h3 className="mb-1.5 flex items-center gap-2 text-xs font-medium text-fg" title={g.hint}>
              {g.title}
              <Badge tone={TONE[g.group]}>{entries.length}</Badge>
            </h3>
            <ul className="flex flex-col gap-1.5">
              {cut.map((e) => (
                <Row key={e.thread.id} entry={e} agent={agentOf(e.thread)} />
              ))}
            </ul>
            {cut.length < entries.length ? (
              <button type="button" className="mt-1.5 rounded-xs text-xs text-fg-subtle hover:text-fg focus-ring" onClick={() => setAllDone(true)}>
                Show {entries.length - cut.length} more
              </button>
            ) : null}
          </section>
        );
      })}
      <UsageSection key={project.id} projectId={project.id} providers={providers} />
    </div>
  );
}
