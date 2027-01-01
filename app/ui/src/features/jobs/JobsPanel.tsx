import { CalendarClock, Check, ChevronRight, Pencil, Play, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { href } from "@/app/router";
import { Badge, Button, Callout, ConfirmDialog, EmptyState, ErrorState, IconButton, Markdown, Spinner, Switch, type Tone } from "@/components/ui";
import { isAway } from "@/lib/away";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { isMac } from "@/lib/keys/chords";
import { duration, longAgo, plural, shortAgo } from "@/lib/format";
import type { Job, JobRun, JobRunState, Project } from "@/protocol";
import { loadJobs, useJobsEntry, useProject, useProviders } from "@/stores";
import { sumUsage } from "@/features/team/usage";
import { usageText } from "@/features/timeline/model/describe";
import { agentName } from "./AgentChoice";
import { JobDialog } from "./JobDialog";
import { ASLEEP, ASLEEP_RESET, BLANK, draftOf, limitsText, nextText, refusedSites, SECURITY_AUDIT, whenText, type JobDraft } from "./words";

const quietLink = "rounded-xs text-xs text-fg-subtle hover:text-fg focus-ring";

/**
 * The work a project has done by itself at set times, and what came of it. A job works in a
 * copy of its own and its work waits here: nothing reaches the project until it is merged.
 */
export function JobsPanel({ projectId }: { projectId: string | null }) {
  const project = useProject(projectId);
  if (!project) return <EmptyState icon={<CalendarClock />} title="No project open" description="Open a project to have work done in it at set times." />;
  return <Panel key={project.id} project={project} />;
}

/** Runs one thing at a time for a row, and keeps what the engine said when it could not. */
function useAction(projectId: string) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (name: string, fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(name);
    setError(null);
    try {
      await fn();
      await loadJobs(projectId);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run };
}

function RowError({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="mt-1.5 text-xs text-danger-text">
      {error}
    </p>
  ) : null;
}

function Panel({ project }: { project: Project }) {
  const entry = useJobsEntry(project.id);
  const [draft, setDraft] = useState<JobDraft | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [earlierOpen, setEarlierOpen] = useState(false);
  const data = entry?.data;
  // A job is set up at the computer it works on.
  const here = !isAway();

  if (!data)
    return entry?.status === "error" ? (
      <ErrorState compact title="Couldn't read the jobs" message={entry.error} onRetry={() => void loadJobs(project.id)} />
    ) : (
      <div className="flex items-center gap-2 p-4 text-xs text-fg-subtle">
        <Spinner size="sm" label="Reading the jobs" />
        Reading the jobs…
      </div>
    );

  const { jobs, runs, problem } = data;
  const of = (...states: JobRunState[]) => runs.filter((r) => states.includes(r.state));
  const ready = of("proposed", "reported");
  const working = of("working", "reviewing");
  const earlier = of("nothing", "read", "merged", "dismissed", "failed");
  // What the last time brought is worth a look by itself, when nobody has seen to it yet.
  const latest = earlier[0] && runs[0]?.id === earlier[0].id ? earlier[0].id : null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-3" aria-label="Jobs">
      {problem ? <Callout tone="warning">{problem}</Callout> : null}
      {said ? (
        <div role="status">
          <Callout tone="success">{said}</Callout>
        </div>
      ) : null}

      {ready.length ? (
        <Section title="Ready for you" count={ready.length}>
          <ul className="flex flex-col gap-2">
            {ready.map((r) => (
              <ReadyCard key={r.id} run={r} job={here ? jobs.find((j) => j.id === r.job_id) : undefined} onSaid={setSaid} />
            ))}
          </ul>
        </Section>
      ) : null}
      {working.length ? (
        <Section title="Working" count={working.length}>
          <ul className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border bg-surface">
            {working.map((r) => (
              <WorkingRow key={r.id} run={r} />
            ))}
          </ul>
        </Section>
      ) : null}

      {jobs.some((j) => j.enabled) ? <Callout tone="warning">{jobs.every((j) => !j.enabled || j.before_reset) ? ASLEEP_RESET : ASLEEP}</Callout> : null}
      {jobs.length ? (
        <Section title="Jobs" count={jobs.length}>
          <ul className="flex flex-col gap-2">
            {jobs.map((j) => (
              <JobRow key={j.id} job={j} last={runs.find((r) => r.job_id === j.id && r.ended_at)} busy={working.some((r) => r.job_id === j.id)} blocked={!!problem} here={here} onEdit={() => setDraft(draftOf(j))} />
            ))}
          </ul>
        </Section>
      ) : (
        <div className="flex flex-col items-start gap-2 px-1 py-1">
          <h2 className="text-md font-medium text-fg">Repeat jobs</h2>
          <p className="max-w-md text-sm text-fg-muted">
            Have work done by itself on the days and at the time you choose, such as a security audit every night. It is done and tested in a copy of the project, and waits here for you to merge. A job can also just look into something and leave you a report.
          </p>
        </div>
      )}
      {here ? (
        <div className="flex flex-wrap items-center gap-2">
          {jobs.some((j) => j.name === SECURITY_AUDIT.name) ? null : (
            <Button size="sm" variant={jobs.length ? "secondary" : "primary"} icon={<ShieldCheck />} disabled={!!problem} onClick={() => setDraft(SECURITY_AUDIT)}>
              Nightly security audit
            </Button>
          )}
          <Button size="sm" variant="secondary" icon={<Plus />} disabled={!!problem} onClick={() => setDraft(BLANK)}>
            {jobs.length ? "New job" : "Your own job"}
          </Button>
        </div>
      ) : null}

      {earlier.length ? (
        <section aria-label="Earlier">
          <button type="button" aria-expanded={earlierOpen} onClick={() => setEarlierOpen((v) => !v)} className="flex items-center gap-1 rounded-xs text-xs font-medium text-fg-muted hover:text-fg focus-ring">
            <ChevronRight className={cn("size-3 transition-transform", earlierOpen && "rotate-90")} aria-hidden />
            Earlier · {earlier.length}
          </button>
          <ul className="mt-1.5 flex flex-col divide-y divide-border-subtle rounded-lg border border-border empty:hidden">
            {earlier
              .filter((r) => earlierOpen || r.id === latest)
              .map((r) => (
                <EarlierRow key={r.id} run={r} job={here ? jobs.find((j) => j.id === r.job_id) : undefined} />
              ))}
          </ul>
        </section>
      ) : null}

      {jobs.some((j) => j.enabled) ? (
        <p className="mt-auto pt-1 text-xs text-fg-subtle">{isMac ? "Jobs are done while the app runs, also with its window closed." : "While a job is switched on, closing the window leaves the app running in the tray."}</p>
      ) : null}
      {draft ? <JobDialog project={project} draft={draft} onClose={() => setDraft(null)} onSaved={() => loadJobs(project.id)} /> : null}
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

function JobRow({ job, last, busy: working, blocked, here, onEdit }: { job: Job; last: JobRun | undefined; busy: boolean; blocked: boolean; here: boolean; onEdit: () => void }) {
  const { busy, error, run } = useAction(job.project_id);
  const [removing, setRemoving] = useState(false);
  const next = nextText(job.next_at) ?? (job.before_reset ? "Waits for the next reset" : null);
  const providers = useProviders();
  const took = last ? limitsText(last, (id) => providers.find((p) => p.id === id)?.name ?? id) : null;
  return (
    <li className="rounded-lg border border-border bg-surface px-3 py-2" data-job={job.id}>
      <div className="flex min-w-0 items-center gap-2">
        <span className={cn("min-w-0 flex-1 truncate text-sm font-medium", job.enabled ? "text-fg" : "text-fg-muted")}>{job.name}</span>
        {here ? (
          <Switch
            size="sm"
            aria-label={`${job.name} is on`}
            checked={job.enabled}
            disabled={!!busy}
            onChange={(enabled) => void run("switch", () => call("jobs.save", { ...draftOf(job), project_id: job.project_id, enabled }))}
          />
        ) : null}
      </div>
      <p className="mt-0.5 text-xs text-fg-muted">
        {whenText(job)}
        {job.enabled ? (next ? <span className="text-fg-subtle"> · {next}</span> : null) : <span className="text-fg-subtle"> · Off</span>}
      </p>
      {job.agent ? <p className="mt-0.5 text-xs text-fg-muted">With {agentName(providers, job.agent)}</p> : null}
      {took ? <p className="mt-0.5 text-xs text-fg-subtle">Last time it used {took}.</p> : null}
      {job.held ? <p className="mt-1 text-xs text-warning-text">{job.held}</p> : null}
      <div className="mt-1.5 flex items-center gap-1">
        <Button size="sm" variant="ghost" className="-ml-2" icon={<Play />} loading={busy === "run"} disabled={!!busy || working || blocked} onClick={() => void run("run", () => call("jobs.run", { job_id: job.id }))}>
          {working ? "Working" : "Do it now"}
        </Button>
        {here ? (
          <>
            <IconButton size="sm" label={`Change ${job.name}`} icon={<Pencil />} onClick={onEdit} />
            <IconButton size="sm" label={`Remove ${job.name}`} icon={<Trash2 />} onClick={() => setRemoving(true)} />
          </>
        ) : null}
      </div>
      <RowError error={error} />
      {removing ? (
        <ConfirmDialog
          open
          onOpenChange={(o) => {
            if (!o) setRemoving(false);
          }}
          title={`Remove ${job.name}?`}
          description="It is not done any more. Work of it that waits for you stays here."
          confirmLabel="Remove"
          onConfirm={async () => {
            await call("jobs.remove", { job_id: job.id });
            await loadJobs(job.project_id);
          }}
        />
      ) : null}
    </li>
  );
}

function OpenChat({ thread, children }: { thread: string | null | undefined; children: ReactNode }) {
  if (!thread) return null;
  return (
    <a href={href({ name: "thread", threadId: thread })} className="inline-flex h-6 items-center rounded-md px-2 text-xs font-medium text-fg-muted hover:bg-hover hover:text-fg focus-ring">
      {children}
    </a>
  );
}

/** The agent's report, cut short until it is asked for. */
function Report({ text, main = false }: { text: string; main?: boolean }) {
  const [more, setMore] = useState(false);
  // Where the report is all there is, more of it shows at once.
  const long = main ? text.length > 1800 || text.split("\n").length > 30 : text.length > 500 || text.split("\n").length > 9;
  return (
    <>
      <div className={cn("relative mt-1.5 text-xs text-fg-muted [&_*]:text-xs", long && !more && (main ? "max-h-96" : "max-h-36"), long && !more && "overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]")}>
        <Markdown>{text}</Markdown>
      </div>
      {long ? (
        <button type="button" aria-expanded={more} className={cn(quietLink, "mt-0.5")} onClick={() => setMore((v) => !v)}>
          {more ? "Show less" : "Show all of it"}
        </button>
      ) : null}
    </>
  );
}

/** What it was refused. Sites among it can be allowed for the next time, one by one: `job` when that can be done here. */
function Refused({ run, job }: { run: JobRun; job: Job | undefined }) {
  const { busy, error, run: act } = useAction(run.project_id);
  if (!run.refused.length) return null;
  const sites = job?.web ? refusedSites(run.refused, job.sites) : [];
  return (
    <>
      {job && sites.length ? (
        <div className="mt-2 rounded-md border border-border-subtle bg-subtle px-2 py-1.5">
          <p className="text-[11px] font-medium text-fg-muted">It could not open these sites. Allow them for next time?</p>
          <ul className="mt-1 flex flex-wrap gap-1">
            {sites.map((s) => (
              <li key={s}>
                <Button size="sm" variant="secondary" icon={<Plus />} aria-label={`Allow ${s}`} loading={busy === s} disabled={!!busy} onClick={() => void act(s, () => call("jobs.save", { ...draftOf(job), project_id: job.project_id, sites: [...job.sites, s] }))}>
                  {s}
                </Button>
              </li>
            ))}
          </ul>
          <RowError error={error} />
        </div>
      ) : null}
      <details className="mt-1.5 text-xs text-fg-subtle">
        <summary className="cursor-pointer rounded-xs hover:text-fg focus-ring">{plural(run.refused.length, "thing")} it was not allowed to do</summary>
        <ul className="mt-1 flex flex-col gap-0.5 pl-3">
          {run.refused.map((what) => (
            <li key={what} className="break-words font-mono text-[11px]">
              {what}
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}

function took(run: JobRun): string {
  return [run.late ? "Made up for later" : null, run.ended_at ? `Took ${duration(run.ended_at - run.started_at)}` : null].filter(Boolean).join(" · ");
}

/** What a run used: of the person's limits, and in tokens, agent by agent. */
function Used({ run }: { run: JobRun }) {
  const providers = useProviders();
  if (!run.used.length) return null;
  const limits = limitsText(run, (id) => providers.find((p) => p.id === id)?.name ?? id);
  const all = usageText(sumUsage(run.used.map((u) => u.usage)));
  return (
    <details className="mt-1.5 text-xs text-fg-subtle">
      <summary className="cursor-pointer rounded-xs hover:text-fg focus-ring">{limits ? `Used ${limits}` : all ? `Used ${all}` : "What it ran on"}</summary>
      <ul className="mt-1 flex flex-col gap-0.5 pl-3">
        {run.used.map((u) => (
          <li key={u.review ? "check" : "work"}>
            {u.review ? "Check" : "Work"}: {[agentName(providers, u), usageText(u.usage)].filter(Boolean).join(" · ")}
          </li>
        ))}
        {limits ? <li>The share of your limit also counts anything else you used it for meanwhile. Dollar amounts are what it would cost without a subscription.</li> : null}
      </ul>
    </details>
  );
}

function ReadyCard({ run: r, job, onSaid }: { run: JobRun; job: Job | undefined; onSaid: (said: string) => void }) {
  const { busy, error, run } = useAction(r.project_id);
  const report = r.state === "reported";
  const review = r.sound === true ? { tone: "success" as const, words: "Checked by a second agent" } : r.sound === false ? { tone: "warning" as const, words: "The second agent has doubts" } : r.review ? { tone: "neutral" as const, words: "The second agent could not tell" } : null;
  return (
    <li className="rounded-lg border border-border-strong bg-surface px-3 py-2" data-run={r.id}>
      <div className="flex min-w-0 items-baseline gap-2">
        <p className="min-w-0 flex-1 text-sm font-medium text-fg">{r.name}</p>
        <time className="shrink-0 text-xs text-fg-subtle" title={`Started ${longAgo(r.started_at)}`}>
          {shortAgo(r.ended_at ?? r.started_at)}
        </time>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-subtle">
        {review ? <Badge tone={review.tone}>{review.words}</Badge> : null}
        <span>{took(r)}</span>
      </div>
      {r.note ? <Report text={r.note} main={report} /> : null}
      {r.review ? (
        <div className={cn("mt-2 rounded-md border px-2 py-1.5", r.sound === false ? "border-warning-border bg-warning-soft" : "border-border-subtle bg-subtle")}>
          <p className="text-[11px] font-medium text-fg-muted">What the second agent says</p>
          <Report text={r.review} />
        </div>
      ) : null}
      <Used run={r} />
      <Refused run={r} job={job} />
      {r.branch && !report ? (
        <p className="mt-1.5 truncate font-mono text-[11px] text-fg-subtle" title={`The work is on the branch ${r.branch}, in a copy of its own`}>
          {r.branch}
        </p>
      ) : null}
      {report ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="primary" icon={<Check />} loading={busy === "read"} disabled={!!busy} onClick={() => void run("read", () => call("jobs.dismiss", { run_id: r.id }))}>
            Done
          </Button>
          <OpenChat thread={r.run}>Ask about it</OpenChat>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="primary" loading={busy === "merge"} disabled={!!busy} onClick={() => void run("merge", async () => onSaid((await call("jobs.merge", { run_id: r.id })).said))}>
            Merge
          </Button>
          <OpenChat thread={r.run}>See the changes</OpenChat>
          <Button size="sm" variant="ghost" loading={busy === "dismiss"} disabled={!!busy} onClick={() => void run("dismiss", () => call("jobs.dismiss", { run_id: r.id }))}>
            Set aside
          </Button>
        </div>
      )}
      <RowError error={error} />
    </li>
  );
}

function WorkingRow({ run: r }: { run: JobRun }) {
  const { busy, error, run } = useAction(r.project_id);
  const words = r.state === "reviewing" ? "Being checked" : "At work";
  return (
    <li className="px-3 py-2" data-run={r.id}>
      <div className="flex min-w-0 items-center gap-2">
        <Spinner size="xs" label={words} className="text-accent-text" />
        <span className="min-w-0 flex-1 truncate text-sm text-fg">{r.name}</span>
        <span className="shrink-0 text-xs text-fg-subtle">
          {words} · {shortAgo(r.started_at)}
        </span>
      </div>
      <div className="mt-1 flex items-center gap-1 pl-3">
        <OpenChat thread={r.state === "reviewing" ? (r.reviewer ?? r.run) : r.run}>Watch</OpenChat>
        <Button size="sm" variant="ghost" loading={busy === "stop"} onClick={() => void run("stop", () => call("jobs.dismiss", { run_id: r.id }))}>
          Stop
        </Button>
      </div>
      <RowError error={error} />
    </li>
  );
}

const ENDED: Record<string, { words: string; tone: Tone }> = {
  nothing: { words: "Nothing to change", tone: "success" },
  read: { words: "Report", tone: "neutral" },
  merged: { words: "Merged", tone: "success" },
  dismissed: { words: "Set aside", tone: "neutral" },
  failed: { words: "Did not work out", tone: "warning" },
};

function EarlierRow({ run: r, job }: { run: JobRun; job: Job | undefined }) {
  const [open, setOpen] = useState(false);
  const state = r.state === "nothing" && job?.report ? { ...ENDED.nothing!, words: "Nothing new" } : (ENDED[r.state] ?? ENDED.failed!);
  return (
    <li className="px-3 py-1.5" data-run={r.id}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex w-full min-w-0 items-center gap-2 rounded-xs text-left focus-ring">
        <ChevronRight className={cn("size-3 shrink-0 text-fg-subtle transition-transform", open && "rotate-90")} aria-hidden />
        <Badge tone={state.tone}>{state.words}</Badge>
        <span className="min-w-0 flex-1 truncate text-xs text-fg-muted">{r.name}</span>
        <time className="shrink-0 text-xs text-fg-subtle" title={`Started ${longAgo(r.started_at)}`}>
          {shortAgo(r.ended_at ?? r.started_at)}
        </time>
      </button>
      {open ? (
        <div className="pb-1 pl-5">
          {r.note ? <Report text={r.note} main={r.state === "read"} /> : <p className="mt-1 text-xs text-fg-subtle">{took(r) || "No report."}</p>}
          <Used run={r} />
          <Refused run={r} job={job} />
          <div className="-ml-2 mt-1">
            <OpenChat thread={r.run}>Open chat</OpenChat>
          </div>
        </div>
      ) : null}
    </li>
  );
}
