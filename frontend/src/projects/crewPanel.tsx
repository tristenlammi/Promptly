import { AlertTriangle, ArrowLeft, Check, ChevronDown, ChevronRight, CircleCheck, CircleSlash, Loader2, Minus, Plus, RotateCcw, Users } from "lucide-react";
import { Children, isValidElement, useEffect, useRef, useState, type ReactNode } from "react";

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
  jobWho,
  modelColour,
  plainModel,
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

/** One member of the map: one named agent, the model it is on, its role, and who it reports to. */
export interface MapMember {
  key: string;
  /** The key of the member it reports to (null: the orchestrator). */
  parent: string | null;
  role: Role;
  fallback: boolean;
  modelId: string;
  /** The member's own name ("UI builder"): the node's main line. */
  name: string;
  /** The model's name, shown under it. */
  model: string;
  goodAt?: string;
}

export function mapMembers(members: CrewMember[], modelNameOf: (m: CrewMember) => string): MapMember[] {
  return members.map((m) => ({
    key: m.key ?? `${m.role}|${m.fallback ? 1 : 0}|${m.provider_id}|${m.model_id}`,
    parent: m.parent ?? null,
    role: m.role,
    fallback: m.fallback,
    modelId: m.model_id,
    name: (m.name ?? "").trim() || roleName(m.role),
    model: modelNameOf(m),
    goodAt: m.good_at || undefined,
  }));
}

/** What one member is doing in this prompt: the job it is on (or last was), whether it is working, how many
 *  more jobs wait for it (a member does one at a time), another model working in its place, and what it has spent. */
export function memberWork(m: MapMember, jobs: Job[], agents: Agent[]): { job: Job | null; busy: boolean; spent: number; waiting: number; onModel: string | null } {
  // Strictly by the member an agent says it was started as: two members can be on the same model in the same role.
  const mine = agents.filter((a) => a.member === m.key && jobs.some((j) => j.id === a.job_id));
  const jobOf = (a: Agent) => jobs.find((j) => j.id === a.job_id) ?? null;
  const going = mine.filter(agentBusy);
  // The one at work is the one whose job has started; the rest of the busy ones are waiting for this member.
  const active = going.find((a) => jobOf(a)?.state !== "waiting") ?? going[0] ?? null;
  const last = active ?? mine[mine.length - 1] ?? null;
  return {
    job: last ? jobOf(last) : null,
    busy: !!active,
    spent: mine.reduce((n, a) => n + a.cost_micros, 0),
    waiting: going.filter((a) => a !== active && jobOf(a)?.state === "waiting").length,
    onModel: active && active.model.model_id !== m.modelId ? active.model.model_id : null,
  };
}

/** A short line of the map, joining a member to the one above or below it. */
function Line() {
  return <span aria-hidden className="h-4 w-px shrink-0 bg-[var(--map-line)]" />;
}

/** The look of a node, shared by the map in the Crew tab and the crew builder. */
export function MapNode({
  member,
  busy,
  leads,
  line,
  sub,
  selected,
  onClick,
  testId = "map-node",
}: {
  member: MapMember;
  busy?: boolean;
  /** How many members report to it (said on the node when there are any). */
  leads?: number;
  line?: ReactNode;
  sub?: ReactNode;
  selected?: boolean;
  onClick?: () => void;
  testId?: string;
}) {
  const body = (
    <>
      <span className={cn("flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide", busy ? "text-[#D97757]" : muted)}>
        <span className="truncate">
          {roleName(member.role)}
          {member.fallback ? " · fallback" : ""}
          {leads ? ` · leads ${leads}` : ""}
        </span>
        {busy && <Loader2 className="ml-auto h-3 w-3 shrink-0 animate-spin" aria-label="Working" />}
      </span>
      <span data-testid="node-name" className="line-clamp-2 min-w-0 break-words text-xs font-semibold text-[var(--text)]">
        {member.name}
      </span>
      <span data-testid="node-model" className={cn("flex items-center gap-1.5 text-[11px]", muted)} title={member.model}>
        <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: modelColour(member.modelId) }} />
        <span className="truncate">{plainModel(member.model)}</span>
      </span>
      {member.goodAt && member.role !== "orchestrator" && (
        <span className={cn("block truncate text-[11px]", muted)} title={`Use it for: ${member.goodAt}`}>
          {member.goodAt}
        </span>
      )}
      {line && <span className="block truncate text-[11px] text-[var(--text)]">{line}</span>}
      {sub && <span className={cn("block truncate text-[11px]", muted)}>{sub}</span>}
    </>
  );
  const shell = cn(
    "relative flex w-40 min-w-0 flex-col gap-0.5 rounded-card border bg-[var(--surface)] px-2.5 py-2 text-left shadow-sm transition",
    busy || selected ? "border-[#D97757] ring-2 ring-[#D97757]/30" : "border-[var(--border)]"
  );
  return onClick ? (
    <button
      type="button"
      data-testid={testId}
      data-role={member.role}
      data-busy={busy ? "yes" : "no"}
      aria-pressed={selected}
      onClick={onClick}
      className={cn(shell, "hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D97757]")}
    >
      {body}
    </button>
  ) : (
    <div data-testid={testId} data-role={member.role} data-busy={busy ? "yes" : "no"} className={shell}>
      {body}
    </div>
  );
}

/**
 * One member and everyone under it, drawn as a tree: the member on top, one
 * line down, a bar across exactly from its first report to its last, and a
 * line into each. Nothing wraps, so a member is always under the one it
 * reports to (a wide crew scrolls sideways inside ``MapFrame``).
 * ``add`` is the last place in the row under the member: the "+ Add" that
 * puts another member there, beside the ones already under it.
 */
export function MapTree({ lead, children, add, testId = "crew-map", label }: { lead: ReactNode; children?: ReactNode; add?: ReactNode; testId?: string; label: string }) {
  // The "+" is the last place in the row: it sits exactly where the member it adds will appear.
  const kids = [...Children.toArray(children), ...(add ? [<div key="add">{add}</div>] : [])];
  return (
    <div data-testid={testId} role="group" aria-label={label} className="flex flex-col items-center">
      {lead}
      {kids.length > 0 && (
        <>
          <Line />
          <div className="flex items-start">
            {kids.map((kid, i) => (
              <div key={isValidElement(kid) && kid.key != null ? kid.key : i} className="relative flex flex-col items-center px-1.5">
                {kids.length > 1 && (
                  <span aria-hidden className={cn("absolute top-0 h-px bg-[var(--map-line)]", i === 0 ? "left-1/2 right-0" : i === kids.length - 1 ? "left-0 right-1/2" : "inset-x-0")} />
                )}
                <Line />
                {kid}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** The map's frame: the tree in the middle, scrolling sideways when the crew is wider than the space. */
export function MapFrame({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0 overflow-x-auto [--map-line:color-mix(in_srgb,var(--text-muted)_45%,transparent)]", className)}>
      <div className="mx-auto w-max">{children}</div>
    </div>
  );
}

const ZOOM_MIN = 0.4;
const ZOOM_MAX = 1.25;

/**
 * The map's canvas in the crew builder: a tall space the whole tree is fitted
 * into, however big the crew. It starts (and stays, as members are added)
 * zoomed so everything shows; the buttons zoom in and out or fit it again,
 * and the map can be dragged around when it is bigger than the space.
 */
export function MapCanvas({ children, className }: { children: ReactNode; className?: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number; fw: number; fh: number } | null>(null);
  // null: fitted to the space. A number: the zoom the owner chose.
  const [chosen, setChosen] = useState<number | null>(null);
  useEffect(() => {
    const f = frame.current;
    const i = inner.current;
    if (!f || !i || typeof ResizeObserver === "undefined") return;
    // offsetWidth is the tree's own size, whatever the zoom (a transform doesn't change it).
    const measure = () => setSize({ w: i.offsetWidth, h: i.offsetHeight, fw: f.clientWidth, fh: f.clientHeight });
    const ro = new ResizeObserver(measure);
    ro.observe(f);
    ro.observe(i);
    measure();
    return () => ro.disconnect();
  }, []);
  const fit = size && size.w > 0 && size.h > 0 ? Math.max(ZOOM_MIN, Math.min(1, size.fw / size.w, size.fh / size.h)) : 1;
  const zoom = chosen ?? fit;
  const step = (by: number) => setChosen(Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round((zoom + by) * 20) / 20)));
  // Dragging the background moves the map (a press on a member or a button is that control's own).
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const btn = cn("inline-flex h-8 min-w-8 items-center justify-center rounded-lg px-2 text-xs font-medium hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D97757] disabled:opacity-40", muted);
  return (
    <div className={cn("relative [--map-line:color-mix(in_srgb,var(--text-muted)_45%,transparent)]", className)}>
      <div
        ref={frame}
        data-testid="map-canvas"
        className="h-full w-full cursor-grab overflow-auto active:cursor-grabbing"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest("button, a, input, select, textarea")) return;
          const f = e.currentTarget;
          drag.current = { x: e.clientX, y: e.clientY, left: f.scrollLeft, top: f.scrollTop };
          f.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          e.currentTarget.scrollLeft = d.left - (e.clientX - d.x);
          e.currentTarget.scrollTop = d.top - (e.clientY - d.y);
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        {/* The box takes the zoomed size, so the scrollbars are true; the tree inside is scaled from its top left. */}
        <div className="mx-auto" style={size ? { width: size.w * zoom, height: size.h * zoom } : undefined}>
          <div ref={inner} className="w-max p-6" style={{ transform: `scale(${zoom})`, transformOrigin: "top left" }}>
            {children}
          </div>
        </div>
      </div>
      <div className="absolute bottom-2 right-2 flex items-center gap-0.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-0.5 shadow-sm">
        <button type="button" className={btn} onClick={() => step(-0.1)} disabled={zoom <= ZOOM_MIN} aria-label="Zoom out" title="Zoom out">
          <Minus className="h-3.5 w-3.5" aria-hidden />
        </button>
        <span className={cn("w-10 text-center text-xs tabular-nums", muted)} aria-live="polite">
          {Math.round(zoom * 100)}%
        </span>
        <button type="button" className={btn} onClick={() => step(0.1)} disabled={zoom >= ZOOM_MAX} aria-label="Zoom in" title="Zoom in">
          <Plus className="h-3.5 w-3.5" aria-hidden />
        </button>
        <button type="button" className={btn} onClick={() => setChosen(null)} disabled={chosen === null} data-testid="map-fit" title="Show the whole crew">
          Fit
        </button>
      </div>
    </div>
  );
}

/**
 * The compact map at the top of the Crew tab while a crew works: the lead on
 * top, each member under the one it reports to. A node lights up while that
 * member works, with the job it is on, how many more wait for it (a member
 * does one job at a time) and what it has spent. On a small screen the same
 * tree is a list, indented by level.
 */
export function CrewMap({ members: all, jobs, agents, onOpenJob }: { members: MapMember[]; jobs: Job[]; agents: Agent[]; onOpenJob: (jobId: string) => void }) {
  // A fallback is not a member of its own: it is the model that takes a member's job over, and shows on that member.
  const members = all.filter((m) => !m.fallback);
  const lead = members.find((m) => m.role === "orchestrator" && !m.fallback);
  // The tree needs a node's width for every member side by side; in less space than that the crew is a list.
  const box = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState<boolean | null>(null);
  const known = new Set(members.map((m) => m.key));
  // A member whose head isn't in the list is drawn under the lead, never lost.
  const under = (key: string | null) => members.filter((m) => m !== lead && (m.parent && known.has(m.parent) ? m.parent : null) === key);
  const leaves = (key: string | null): number => {
    const kids = under(key);
    return kids.length ? kids.reduce((n, k) => n + leaves(k.key), 0) : 1;
  };
  const need = leaves(null) * 172;
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWide(el.clientWidth >= need));
    ro.observe(el);
    return () => ro.disconnect();
  }, [need]);
  if (!lead) return null;
  const words = (m: MapMember, isLead: boolean) => {
    const w = memberWork(m, jobs, agents);
    const bits = [
      w.waiting ? `${w.waiting} more waiting for it` : null,
      w.onModel ? `on ${shortModel(w.onModel)} (the fallback)` : null,
      w.spent > 0 ? `${costWords(w.spent)} spent` : null,
    ].filter(Boolean);
    return { w, line: w.job ? `Job ${w.job.n}: ${w.job.title}` : isLead ? "Hands out the work" : "No job yet", sub: bits.length ? bits.join(" · ") : undefined };
  };
  const node = (m: MapMember, isLead: boolean) => {
    const { w, line, sub } = words(m, isLead);
    const job = w.job;
    return <MapNode member={m} busy={w.busy} leads={isLead ? undefined : under(m.key).length || undefined} line={line} sub={sub} onClick={job ? () => onOpenJob(job.id) : undefined} />;
  };
  const branch = (m: MapMember): ReactNode => {
    const kids = under(m.key);
    if (!kids.length) return <div key={m.key}>{node(m, false)}</div>;
    return (
      <MapTree key={m.key} lead={node(m, false)} label={`Reporting to ${m.name}`} testId="crew-branch">
        {kids.map(branch)}
      </MapTree>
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
              · {roleName(m.role)} · {plainModel(m.model)}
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
  // Until the space is measured (and where it can't be), the screen's own width decides, as before.
  return (
    <div ref={box} className="min-w-0">
      {wide !== false && (
        <MapFrame className={cn(wide === null && "hidden sm:block")}>
          <MapTree lead={node(lead, true)} label="The crew">
            {under(null).map(branch)}
          </MapTree>
        </MapFrame>
      )}
      {wide !== true && (
        <ul data-testid="crew-map-list" aria-label="The crew" className={cn("rounded-card border border-[var(--border)] p-1", wide === null && "sm:hidden")}>
          {row(lead, 0)}
          {under(null).map((m) => row(m, 1))}
        </ul>
      )}
    </div>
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
              {a ? jobWho(a) : roleName(job.role)}
              {" · "}
              <span data-testid="agent-now" className={job.state === "failed" ? "text-[var(--danger)]" : undefined}>
                {by ? `replaced by job ${by.n}` : jobOutcome(job, a)}
              </span>
              {" · "}
              {costWords(jobCost(job, agents))}
            </span>
          </span>
          {route && <span className="truncate text-xs text-[#D97757]" data-testid="job-route" title="Why it went to this member">{route}</span>}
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

/** "+ Add" in the row under a member: adds a member who reports to it, in that place. */
export function AddUnder({ onClick, label, disabled }: { onClick: () => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      data-testid="map-add"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex h-9 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-card border border-dashed border-[var(--map-line)] px-3 text-xs font-medium hover:border-[#D97757] hover:text-[#D97757] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D97757] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-[var(--map-line)] disabled:hover:text-[var(--text-muted)]",
        muted
      )}
    >
      <Plus className="h-3.5 w-3.5" aria-hidden /> Add
    </button>
  );
}
