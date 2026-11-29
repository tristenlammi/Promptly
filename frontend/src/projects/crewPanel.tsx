import { AlertTriangle, ArrowLeft, Check, ChevronDown, ChevronRight, CircleCheck, CircleSlash, Loader2, Plus, RotateCcw, Trash2, Users } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { Agent, CrewMember, Job, Role } from "@/api/projects";
import { cn } from "@/utils/cn";

import { AgentDetail } from "./agentDetail";
import {
  agentBusy,
  agentOf,
  costWords,
  crewCounts,
  foldedWords,
  jobCost,
  jobEvidence,
  jobFolds,
  jobTree,
  jobIconTitle,
  jobOutcome,
  jobRouteWords,
  modelColour,
  replacedBy,
  roleName,
  shortModel,
} from "./crewWords";

/**
 * The Crew tab: the crew as a map (who leads, who works, who is busy right
 * now), then one row per job of the newest prompt, each opening a detail of
 * its own in the panel. Nothing is fetched here but the detail's live view.
 *
 * Trust lives in the icons: a green tick is only ever a job Promptly itself
 * landed (its check run by Promptly, when it had one). What an agent says
 * about its own work never changes an icon.
 */

const muted = "text-[var(--text-muted)]";
const ACCENT = "#D97757";

// ------------------------------------------------------------------ a job's state, as an icon

export function JobIcon({ job, busy }: { job: Job; busy?: boolean }) {
  const title = jobIconTitle(job);
  const cls = "h-4 w-4 shrink-0";
  let icon: ReactNode;
  if (job.state === "landed") icon = <Check className={cn(cls, "text-[var(--success)]")} aria-hidden />;
  else if (job.state === "checked") icon = <CircleCheck className={cn(cls, "text-[var(--success)]")} aria-hidden />;
  else if (job.state === "done") icon = <CircleCheck className={cn(cls, muted)} aria-hidden />;
  else if (job.state === "failed") icon = <AlertTriangle className={cn(cls, "text-[var(--danger)]")} aria-hidden />;
  else if (job.state === "sent_back") icon = <RotateCcw className={cn(cls, "text-[var(--warning)]")} aria-hidden />;
  else if (job.state === "stopped") icon = <CircleSlash className={cn(cls, muted)} aria-hidden />;
  else if (job.state === "waiting" && !busy) icon = <span aria-hidden className={cn(cls, "inline-block rounded-full border-2 border-dashed border-[var(--border)]")} />;
  else icon = <Loader2 className={cn(cls, "animate-spin text-[var(--text-muted)]")} aria-hidden />;
  return (
    <span data-testid="job-icon" data-state={job.state} title={title} role="img" aria-label={title} className="inline-flex">
      {icon}
    </span>
  );
}

// ------------------------------------------------------------------ the crew as a map

/** One member of the map: a model in a role, and who it reports to. */
export interface MapMember {
  key: string;
  /** The key of the member it reports to (null: the orchestrator). */
  parent: string | null;
  role: Role;
  fallback: boolean;
  modelId: string;
  name: string;
  goodAt?: string;
}

export function mapMembers(members: CrewMember[], nameOf: (m: CrewMember) => string): MapMember[] {
  return members.map((m) => ({
    key: m.key ?? `${m.role}|${m.fallback ? 1 : 0}|${m.provider_id}|${m.model_id}`,
    parent: m.parent ?? null,
    role: m.role,
    fallback: m.fallback,
    modelId: m.model_id,
    name: nameOf(m),
    goodAt: m.good_at || undefined,
  }));
}

/** What one member is doing in this prompt: the job it is on (or last was), whether it is working, and what it has spent. */
export function memberWork(m: MapMember, jobs: Job[], agents: Agent[]): { job: Job | null; busy: boolean; spent: number } {
  // An agent says which member it was started as; one that doesn't (older work) is matched by its model and role.
  const mine = agents.filter((a) => (a.member ? a.member === m.key : a.model.model_id === m.modelId && a.role === m.role) && jobs.some((j) => j.id === a.job_id));
  const busy = mine.find(agentBusy) ?? null;
  const last = busy ?? mine[mine.length - 1] ?? null;
  return { job: last ? (jobs.find((j) => j.id === last.job_id) ?? null) : null, busy: !!busy, spent: mine.reduce((n, a) => n + a.cost_micros, 0) };
}

/** The look of a node, shared by the map in the Crew tab and the crew builder. */
export function MapNode({
  member,
  lead,
  busy,
  line,
  sub,
  selected,
  onClick,
  actions,
  testId = "map-node",
}: {
  member: MapMember;
  lead?: boolean;
  busy?: boolean;
  line?: ReactNode;
  sub?: ReactNode;
  selected?: boolean;
  onClick?: () => void;
  actions?: ReactNode;
  testId?: string;
}) {
  const body = (
    <>
      <span className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: busy ? ACCENT : undefined }}>
        <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: modelColour(member.modelId) }} />
        <span className={cn("truncate", !busy && "text-[var(--text)]")}>{member.name}</span>
        {busy && <Loader2 className="ml-auto h-3 w-3 shrink-0 animate-spin" aria-label="Working" />}
      </span>
      <span className={cn("block truncate text-[11px]", muted)}>
        {roleName(member.role)}
        {member.fallback ? " · fallback" : ""}
        {lead ? "" : member.goodAt ? ` · ${member.goodAt}` : ""}
      </span>
      {line && <span className="block truncate text-[11px] text-[var(--text)]">{line}</span>}
      {sub && <span className={cn("block truncate text-[11px]", muted)}>{sub}</span>}
    </>
  );
  const shell = cn(
    "relative flex w-44 min-w-0 max-w-full flex-col gap-0.5 rounded-card border bg-[var(--surface)] px-2.5 py-2 text-left shadow-sm transition",
    busy ? "border-[#D97757] ring-2 ring-[#D97757]/30" : selected ? "border-[var(--accent)] ring-2 ring-[var(--accent)]/30" : "border-[var(--border)]"
  );
  return (
    <div className="flex flex-col items-center">
      {!lead && <span aria-hidden className="h-3 w-px bg-[var(--border)]" />}
      {onClick ? (
        <button type="button" data-testid={testId} data-role={member.role} data-busy={busy ? "yes" : "no"} onClick={onClick} className={cn(shell, "hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D97757]")}>
          {body}
        </button>
      ) : (
        <div data-testid={testId} data-role={member.role} data-busy={busy ? "yes" : "no"} className={shell}>
          {body}
        </div>
      )}
      {actions}
    </div>
  );
}

/** The tree's frame: the lead on top, a line down, and its members in rows that wrap (never sideways scrolling). */
export function MapTree({ lead, children, testId = "crew-map", label }: { lead: ReactNode; children: ReactNode; testId?: string; label: string }) {
  return (
    <div data-testid={testId} role="group" aria-label={label} className="flex min-w-0 flex-col items-center">
      {lead}
      <span aria-hidden className="h-3 w-px bg-[var(--border)]" />
      <div className="flex w-full min-w-0 flex-wrap justify-center gap-x-3 gap-y-1 border-t border-[var(--border)] pt-0">{children}</div>
    </div>
  );
}

/**
 * The compact map at the top of the Crew tab while a crew works: the lead on
 * top, each member under the one it reports to. A node lights up while its
 * model works, with the job it is on and what it has spent. On a small
 * screen the same tree is a list, indented by level.
 */
export function CrewMap({ members, jobs, agents, onOpenJob }: { members: MapMember[]; jobs: Job[]; agents: Agent[]; onOpenJob: (jobId: string) => void }) {
  const lead = members.find((m) => m.role === "orchestrator" && !m.fallback);
  if (!lead) return null;
  const known = new Set(members.map((m) => m.key));
  // A member whose head isn't in the list is drawn under the lead, never lost.
  const under = (key: string | null) => members.filter((m) => m !== lead && (m.parent && known.has(m.parent) ? m.parent : null) === key);
  const words = (m: MapMember, isLead: boolean) => {
    const w = memberWork(m, jobs, agents);
    return { w, line: w.job ? `Job ${w.job.n}: ${w.job.title}` : isLead ? "Plans and hands out the work" : "No job yet", sub: w.spent > 0 ? `${costWords(w.spent)} spent` : undefined };
  };
  const node = (m: MapMember, isLead: boolean) => {
    const { w, line, sub } = words(m, isLead);
    const job = w.job;
    return <MapNode key={m.key} member={m} lead={isLead} busy={w.busy} line={line} sub={sub} onClick={job ? () => onOpenJob(job.id) : undefined} />;
  };
  const branch = (m: MapMember): ReactNode => {
    const kids = under(m.key);
    if (!kids.length) return node(m, false);
    return (
      <div key={m.key} className="flex min-w-0 flex-col items-center">
        <MapTree lead={node(m, false)} label={`Reporting to ${m.name}`} testId="crew-branch">
          {kids.map(branch)}
        </MapTree>
      </div>
    );
  };
  const row = (m: MapMember, level: number): ReactNode => {
    const { w, line, sub } = words(m, m === lead);
    const job = w.job;
    const inner = (
      <>
        <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: modelColour(m.modelId) }} />
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate text-xs font-semibold", w.busy ? "text-[#D97757]" : "text-[var(--text)]")}>
            {m.name}{" "}
            <span className={cn("font-normal", muted)}>
              · {roleName(m.role)}
              {m.fallback ? " · fallback" : ""}
            </span>
          </span>
          <span className={cn("block truncate text-[11px]", muted)}>
            {line}
            {sub ? ` · ${sub}` : ""}
          </span>
        </span>
        {w.busy && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[#D97757]" aria-label="Working" />}
      </>
    );
    const cls = "flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left";
    const kids = m === lead ? [] : under(m.key);
    return (
      <li key={m.key}>
        <div style={{ paddingLeft: level * 14 }}>
          {job ? (
            <button type="button" data-testid="map-row" data-busy={w.busy ? "yes" : "no"} onClick={() => onOpenJob(job.id)} className={cn(cls, "hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D97757]")}>
              {inner}
            </button>
          ) : (
            <div data-testid="map-row" data-busy="no" className={cls}>
              {inner}
            </div>
          )}
        </div>
        {kids.length > 0 && <ul>{kids.map((k) => row(k, level + 1))}</ul>}
      </li>
    );
  };
  return (
    <>
      <div className="hidden min-w-0 sm:block">
        <MapTree lead={node(lead, true)} label="The crew">
          {under(null).map(branch)}
        </MapTree>
      </div>
      <ul data-testid="crew-map-list" aria-label="The crew" className="rounded-card border border-[var(--border)] p-1 sm:hidden">
        {row(lead, 0)}
        {under(null).map((m) => row(m, 1))}
      </ul>
    </>
  );
}

// ------------------------------------------------------------------ the list of jobs

function JobRow({ job, jobs, agents, onOpen, depth = 0 }: { job: Job; jobs: Job[]; agents: Agent[]; onOpen: (jobId: string) => void; depth?: number }) {
  const a = agentOf(job, agents);
  const route = jobRouteWords(job, a);
  const busy = !!a && agentBusy(a);
  const by = replacedBy(job, jobs);
  return (
    <li>
      <button
        type="button"
        data-testid="job-line"
        data-state={job.state}
        data-depth={depth}
        onClick={() => onOpen(job.id)}
        // A job a head handed to its own team sits under that head's job, one step in.
        style={depth ? { paddingLeft: 12 + depth * 18 } : undefined}
        className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#D97757]"
      >
        <span className="mt-0.5">
          <JobIcon job={job} busy={busy} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm text-[var(--text)]" title={job.title}>
            {job.title}
          </span>
          <span className={cn("flex min-w-0 items-center gap-1 text-xs", muted)}>
            {a && <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: modelColour(a.model.model_id) }} />}
            <span className="truncate">
              {a ? shortModel(a.model.model_id) : roleName(job.role)}
              {" · "}
              <span data-testid="agent-now" className={job.state === "failed" ? "text-[var(--danger)]" : undefined}>
                {by ? `replaced by job ${by.n}` : jobOutcome(job, a)}
              </span>
              {" · "}
              {costWords(jobCost(job, agents))}
            </span>
          </span>
          {route && <span className="truncate text-xs text-[#D97757]" data-testid="job-route" title="Why it went to this model">{route}</span>}
        </span>
        <ChevronRight className={cn("mt-0.5 h-4 w-4 shrink-0", muted)} aria-hidden />
      </button>
    </li>
  );
}

/** One job, in the panel: what Promptly's record says, then its agent's live view (steps, output, writing to it, stop). */
export function JobDetail({ projectId, job, jobs, agents, onBack, onTellOrchestrator }: { projectId: string; job: Job; jobs: Job[]; agents: Agent[]; onBack: () => void; onTellOrchestrator: (draft: string) => void }) {
  const a = agentOf(job, agents);
  const route = jobRouteWords(job, a);
  const by = replacedBy(job, jobs);
  const head = job.parent ? (jobs.find((j) => j.id === job.parent) ?? null) : null;
  const team = jobs.filter((j) => j.parent === job.id);
  return (
    <div data-testid="job-detail" className="flex min-w-0 flex-col gap-3">
      <button type="button" onClick={onBack} data-testid="job-back" className={cn("inline-flex items-center gap-1 self-start rounded-lg px-1 py-1 text-sm hover:bg-[var(--hover)] hover:text-[var(--text)]", muted)}>
        <ArrowLeft className="h-4 w-4" aria-hidden /> All jobs
      </button>
      <div className="flex items-start gap-2">
        <span className="mt-0.5">
          <JobIcon job={job} busy={!!a && agentBusy(a)} />
        </span>
        <div className="min-w-0">
          <p className="break-words text-sm font-semibold text-[var(--text)]">
            Job {job.n}: {job.title}
          </p>
          <p className={cn("break-words text-xs", job.state === "failed" ? "text-[var(--danger)]" : muted)}>{jobEvidence(job)}</p>
          {by && <p className={cn("text-xs", muted)}>Replaced by job {by.n}, which the orchestrator started in its place.</p>}
          {head && <p className={cn("text-xs", muted)}>Part of job {head.n} ({head.title}): its work lands in that job's copy, and reaches your folder when job {head.n} lands.</p>}
          {team.length > 0 && (
            <p className={cn("text-xs", muted)}>
              It handed {team.length} job{team.length === 1 ? "" : "s"} to its own team ({team.map((j) => `job ${j.n}`).join(", ")}). Their work lands in this job's copy first.
            </p>
          )}
          {job.replaces ? <p className={cn("text-xs", muted)}>Started in place of job {job.replaces}.</p> : null}
          {route && <p className="text-xs text-[#D97757]">{route}</p>}
          <p className={cn("mt-1 text-[11px]", muted)}>Only Promptly sets a job's state, from its own checks and records. What an agent says about its work is its own account.</p>
        </div>
      </div>
      {a ? <AgentDetail key={a.id} projectId={projectId} agentId={a.id} onTellOrchestrator={onTellOrchestrator} /> : <p className={cn("text-sm", muted)}>No agent was started for this job.{job.reason ? ` ${job.reason}` : ""}</p>}
    </div>
  );
}

/**
 * The Crew tab: the map, then the newest prompt's jobs. A job that tried and
 * gave way (replaced, or stopped by the orchestrator before it changed
 * anything) folds into one quiet line.
 */
export function CrewPanel({
  projectId,
  jobs,
  agents,
  hasCrew,
  members,
  open,
  onOpen,
  onSetUp,
  onTellOrchestrator,
}: {
  projectId: string;
  jobs: Job[];
  agents: Agent[];
  hasCrew: boolean;
  members: MapMember[];
  /** The job whose detail is open (lifted, so the map and a link elsewhere can open one). */
  open: string | null;
  onOpen: (jobId: string | null) => void;
  onSetUp?: () => void;
  onTellOrchestrator: (draft: string) => void;
}) {
  const [showFolded, setShowFolded] = useState(false);
  const lastTurn = jobs.length ? jobs[jobs.length - 1].turn_id : null;
  const mine = jobs.filter((j) => j.turn_id === lastTurn);
  const folded = mine.filter((j) => jobFolds(j, mine));
  const shown = mine.filter((j) => !jobFolds(j, mine));
  const opened = open ? jobs.find((j) => j.id === open) : null;
  if (opened) {
    return (
      <section data-testid="crew-column" aria-label="The crew" className="flex min-w-0 flex-col gap-2">
        <JobDetail projectId={projectId} job={opened} jobs={jobs.filter((j) => j.turn_id === opened.turn_id)} agents={agents} onBack={() => onOpen(null)} onTellOrchestrator={onTellOrchestrator} />
      </section>
    );
  }
  return (
    <section data-testid="crew-column" aria-label="The crew" className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <p className={cn("flex min-w-0 items-center gap-1.5 text-sm", muted)}>
          <Users className="h-4 w-4 shrink-0" aria-hidden />
          <span className="truncate" data-testid="crew-counts">
            <span className="font-medium text-[var(--text)]">Crew</span>
            {mine.length ? ` · ${crewCounts(mine, agents)}` : ""}
          </span>
        </p>
        {onSetUp && (
          <button type="button" onClick={onSetUp} className="shrink-0 text-xs font-medium text-[#D97757] hover:underline">
            {hasCrew ? "Change the crew" : "Set up a crew"}
          </button>
        )}
      </div>
      {hasCrew && members.length > 0 && <CrewMap members={members} jobs={mine} agents={agents} onOpenJob={(id) => onOpen(id)} />}
      {mine.length === 0 ? (
        <p className={cn("text-sm", muted)}>
          {hasCrew
            ? "Nobody has a job yet. When the orchestrator hands out work, each job shows here: who has it, how it is going and what it has cost."
            : "This project works with one model. With a crew, one model plans and hands out the work and others build at the same time, each in its own copy."}
        </p>
      ) : (
        <div className="overflow-hidden rounded-card border border-[var(--border)]">
          <ul data-testid="job-list" aria-label="The jobs of the newest request" className="divide-y divide-[var(--border)]">
            {jobTree(shown).map(({ job: j, depth }) => (
              <JobRow key={j.id} job={j} jobs={mine} agents={agents} depth={depth} onOpen={(id) => onOpen(id)} />
            ))}
          </ul>
          {folded.length > 0 && (
            <div className="border-t border-[var(--border)]">
              <button
                type="button"
                data-testid="job-folded"
                aria-expanded={showFolded}
                onClick={() => setShowFolded(!showFolded)}
                className={cn("flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-[var(--hover)]", muted)}
              >
                {showFolded ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
                {foldedWords(folded, agents)}
              </button>
              {showFolded && (
                <ul className="divide-y divide-[var(--border)] opacity-75">
                  {folded.map((j) => (
                    <JobRow key={j.id} job={j} jobs={mine} agents={agents} onOpen={(id) => onOpen(id)} />
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ building the crew on the map

/** A dashed "+ Add member" node. */
export function AddNode({ onClick, label = "Add member" }: { onClick: () => void; label?: string }) {
  return (
    <div className="flex flex-col items-center">
      <span aria-hidden className="h-3 w-px bg-[var(--border)]" />
      <button
        type="button"
        data-testid="map-add"
        onClick={onClick}
        className={cn(
          "flex w-44 max-w-full items-center justify-center gap-1.5 rounded-card border-2 border-dashed border-[var(--border)] px-2.5 py-3 text-xs font-medium hover:border-[#D97757] hover:text-[#D97757] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D97757]",
          muted
        )}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden /> {label}
      </button>
    </div>
  );
}

/** A remove button under a node of the builder. */
export function RemoveNode({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className={cn("mt-1 inline-flex h-7 w-7 items-center justify-center rounded-full hover:bg-[var(--hover)] hover:text-[var(--danger)]", muted)}>
      <Trash2 className="h-3.5 w-3.5" aria-hidden />
    </button>
  );
}
