import { AlertTriangle, Check, ChevronRight, CircleSlash, Loader2, Square, Users } from "lucide-react";
import { useEffect, useMemo, useState, type ClipboardEvent, type ReactNode } from "react";

import type { Agent, AgentState, ChangedFile, CrewInfo, CrewMember, CrewModel, Job, JobState, ModelUse, Role, Step, SummaryJob } from "@/api/projects";
import { Button } from "@/components/shared/Button";
import { cn } from "@/utils/cn";

import {
  agentBusy,
  agentNow,
  agentOf,
  contextWords,
  costRows,
  costWords,
  crewProblem,
  fillNames,
  GOOD_AT_MAX,
  goodAtIdea,
  jobEnded,
  jobEvidence,
  jobRouteWords,
  jobStateWord,
  jobTone,
  memberKey,
  modelColour,
  priceWords,
  ROLE_WORDS,
  roleName,
  scoreFor,
  scoreWords,
  SEATS_MAX,
  shortModel,
  timelineWords,
  tokensWords,
  toolsWords,
} from "./crewWords";
import { RowView } from "./work";
import { activity } from "./workWords";

/**
 * What the crew draws: the picker (which models, in which roles), the column
 * of agent cards, a prompt's jobs as lines that change as the work goes, the
 * cost by model, and one agent's own page. Nothing is fetched in here.
 */

const card = "rounded-card border border-[var(--border)] bg-[var(--surface)]";
const muted = "text-[var(--text-muted)]";
const field =
  "h-10 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-[16px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none md:text-sm";

/** A model's name with its own colour: the same model has the same colour everywhere. */
export function ModelChip({ modelId, name, className }: { modelId: string; name?: string; className?: string }) {
  return (
    <span data-testid="model-chip" title={modelId} className={cn("inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-[var(--text)]", className)}>
      <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: modelColour(modelId) }} />
      <span className="truncate">{name ?? shortModel(modelId)}</span>
    </span>
  );
}

const TONE = {
  good: "border-[var(--success)]/40 bg-[var(--success)]/10 text-[var(--text)]",
  bad: "border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--text)]",
  warn: "border-[var(--warning-border)] bg-[var(--warning-bg)] text-[var(--text)]",
  plain: "border-[var(--border)] bg-[var(--hover)] text-[var(--text)]",
  live: "border-[var(--accent)]/40 bg-[var(--accent)]/10 text-[var(--text)]",
};

export function StateChip({ state }: { state: JobState }) {
  const tone = jobTone(state);
  return (
    <span data-testid="job-state" data-state={state} className={cn("inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold", TONE[tone])}>
      {tone === "live" ? (
        <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" aria-hidden />
      ) : tone === "good" ? (
        <Check className="h-3 w-3 text-[var(--success)]" aria-hidden />
      ) : tone === "bad" || tone === "warn" ? (
        <AlertTriangle className={cn("h-3 w-3", tone === "bad" ? "text-[var(--danger)]" : "text-[var(--warning)]")} aria-hidden />
      ) : (
        <CircleSlash className="h-3 w-3" aria-hidden />
      )}
      {jobStateWord(state)}
    </span>
  );
}

// ------------------------------------------------------------------ a prompt's jobs, in the crew panel

/** The orchestrator's plan as lines that change: waiting, working, landed (with what shows it), sent back (and why).
 *  Drawn in the crew panel (never in the conversation): each job's number, the state Promptly set, its role and model,
 *  what it was asked, what its check and landing showed, the files it changed, and the way to its agent's page. */
export function JobLines({ jobs, agents, onOpen }: { jobs: Job[]; agents: Agent[]; onOpen?: (agentId: string) => void }) {
  if (jobs.length === 0) return null;
  return (
    <section data-testid="job-lines" aria-label="The crew's jobs" className={cn(card, "overflow-hidden")}>
      <p className={cn("px-3 pt-2.5 text-xs font-medium", muted)}>
        {jobs.length} job{jobs.length === 1 ? "" : "s"} · states are set by Promptly, not by what an agent says
      </p>
      <ul className="divide-y divide-[var(--border)]">
        {jobs.map((j) => {
          const a = agentOf(j, agents);
          const route = jobRouteWords(j, a);
          return (
            <li key={j.id}>
              <button
                type="button"
                data-testid="job-line"
                data-state={j.state}
                disabled={!a || !onOpen}
                onClick={() => a && onOpen?.(a.id)}
                className="flex w-full flex-col gap-1 px-3 py-2.5 text-left hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] disabled:hover:bg-transparent"
              >
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className={cn("text-xs font-semibold", muted)}>Job {j.n}</span>
                  <StateChip state={j.state} />
                  <span className={cn("text-xs", muted)}>{roleName(j.role)}</span>
                  {a?.seat && <span className="text-xs font-medium text-[var(--text)]">{a.seat}</span>}
                  {a && <ModelChip modelId={a.model.model_id} />}
                  {a && onOpen && <ChevronRight className={cn("ml-auto h-3.5 w-3.5 shrink-0", muted)} aria-hidden />}
                </span>
                <span className="break-words text-sm font-medium text-[var(--text)]">{j.title}</span>
                {route && (
                  <span data-testid="job-route" title="Why it went to this member" className="break-words text-xs text-[#D97757]">
                    {route}
                  </span>
                )}
                <span className={cn("break-words text-xs", j.state === "failed" ? "text-[var(--danger)]" : muted)}>{jobEvidence(j)}</span>
              </button>
              <details data-testid="job-brief" className="px-3 pb-2.5">
                <summary className="cursor-pointer text-xs font-medium text-[var(--accent-text,var(--accent))] hover:underline">What it was asked to do</summary>
                <p className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-xs text-[var(--text)]">{j.brief}</p>
                {j.files.length > 0 && <p className={cn("mt-1 break-words text-xs", muted)}>Its files: {j.files.join(", ")}</p>}
                {j.check_command && (
                  <p className={cn("mt-1 break-words text-xs", muted)}>
                    Its check: <code className="font-mono">{j.check_command}</code>
                  </p>
                )}
                {j.files_changed && j.files_changed.length > 0 && <p className={cn("mt-1 break-words text-xs", muted)}>Changed: {j.files_changed.map((f) => f.path).join(", ")}</p>}
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ------------------------------------------------------------------ the crew column

export function AgentCard({ agent, job, onOpen }: { agent: Agent; job: Job | null; onOpen?: (agentId: string) => void }) {
  const busy = agentBusy(agent);
  return (
    <button
      type="button"
      data-testid="agent-card"
      data-state={agent.state}
      onClick={() => onOpen?.(agent.id)}
      className={cn(card, "flex w-full flex-col gap-1.5 p-3 text-left hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]")}
      style={{ borderLeft: `3px solid ${modelColour(agent.model.model_id)}` }}
    >
      <span className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-[var(--text)]">
          {agent.seat || roleName(agent.role)}
          {job ? ` · job ${job.n}` : ""}
        </span>
        {busy && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" aria-label="Working" />}
        {job && !busy && <StateChip state={job.state} />}
      </span>
      <ModelChip modelId={agent.model.model_id} />
      {job && <span className="truncate text-xs text-[var(--text)]">{job.title}</span>}
      <span data-testid="agent-now" className={cn("truncate text-xs", busy ? "text-[var(--text)]" : muted)}>
        {agentNow(agent, job)}
      </span>
      <span className={cn("text-xs", muted)}>
        {costWords(agent.cost_micros)} · {tokensWords(agent.tokens)}
        {agent.in_folder && agent.role === "builder" ? " · works in the folder" : agent.in_copy ? " · works in its own copy" : ""}
      </span>
    </button>
  );
}

/** One card per agent of the newest prompt that has a crew at work: who, on which model, what it is doing right now, what it has cost. */
export function CrewColumn({ jobs, agents, hasCrew, onOpen, onSetUp }: { jobs: Job[]; agents: Agent[]; hasCrew: boolean; onOpen?: (agentId: string) => void; onSetUp?: () => void }) {
  const lastTurn = jobs.length ? jobs[jobs.length - 1].turn_id : null;
  const mine = agents.filter((a) => a.turn_id === lastTurn);
  const working = mine.filter(agentBusy).length;
  return (
    <section data-testid="crew-column" aria-label="The crew" className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <p className={cn("flex items-center gap-1.5 text-xs font-medium", muted)}>
          <Users className="h-3.5 w-3.5" aria-hidden /> Crew{mine.length ? ` · ${working ? `${working} working` : "nobody working"}` : ""}
        </p>
        {onSetUp && (
          <button type="button" onClick={onSetUp} className="text-xs font-medium text-[var(--accent-text,var(--accent))] hover:underline">
            {hasCrew ? "Change the crew" : "Set up a crew"}
          </button>
        )}
      </div>
      <JobLines jobs={jobs.filter((j) => j.turn_id === lastTurn)} agents={agents} onOpen={onOpen} />
      {mine.length === 0 ? (
        <p className={cn("text-sm", muted)}>
          {hasCrew
            ? "Nobody has been given a job yet. When the orchestrator hands out work, each agent shows here with its model, what it is doing and what it has cost."
            : "This project works with one model. With a crew, one model plans and hands out the work and others build at the same time, each in its own copy."}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {mine.map((a) => (
            <AgentCard key={a.id} agent={a} job={jobs.find((j) => j.id === a.job_id) ?? null} onOpen={onOpen} />
          ))}
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ what a prompt cost, by model

export function CostByModel({ rows }: { rows: ModelUse[] }) {
  const lines = costRows(rows);
  if (lines.length === 0) return null;
  return (
    <div data-testid="cost-by-model" className={cn(card, "p-3")}>
      <p className={cn("mb-2 text-xs font-medium", muted)}>What this cost, by model</p>
      <ul className="flex flex-col gap-2">
        {lines.map((r) => (
          <li key={r.modelId} className="flex flex-col gap-1">
            <span className="flex items-center gap-2">
              <ModelChip modelId={r.modelId} className="min-w-0 flex-1" />
              <span className="shrink-0 text-xs font-semibold text-[var(--text)]">{costWords(r.cost)}</span>
            </span>
            <span aria-hidden className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--hover)]">
              <span className="block h-full rounded-full" style={{ width: `${Math.max(2, Math.round(r.share * 100))}%`, backgroundColor: modelColour(r.modelId) }} />
            </span>
            <span className={cn("text-xs", muted)}>
              {r.roles} · {r.tokens.toLocaleString("en-US")} tokens
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Each job of a finished prompt, from Promptly's own records: its state, what shows it, the model, the cost. */
export function SummaryJobs({ jobs }: { jobs: SummaryJob[] }) {
  if (jobs.length === 0) return null;
  return (
    <div data-testid="summary-jobs" className={cn(card, "overflow-hidden")}>
      <p className={cn("px-3 pt-2.5 text-xs font-medium", muted)}>Each job, from Promptly's records</p>
      <ul className="divide-y divide-[var(--border)]">
        {jobs.map((j) => {
          const c = j.check;
          const check = j.role !== "builder" ? null : !c ? "no check" : !c.ran ? "check not run" : c.passed ? (c.combined ? "check passed on the combined work" : "check passed") : `check did not pass (exit ${c.exit ?? "unknown"})`;
          const bits = [
            check,
            j.files ? `${j.files.length} file${j.files.length === 1 ? "" : "s"}` : null,
            j.sent_back ? `sent back ${j.sent_back === 1 ? "once" : `${j.sent_back} times`}` : null,
            j.handovers ? "handed to another model" : null,
            j.review ? (j.review.ok === true ? "reviewer: looks right" : j.review.ok === false ? "reviewer: has concerns" : "reviewer: no clear verdict") : null,
            costWords(j.cost_micros),
          ].filter(Boolean);
          return (
            <li key={j.id} data-testid="summary-job" data-state={j.state} className="flex flex-col gap-1 px-3 py-2.5">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className={cn("text-xs font-semibold", muted)}>Job {j.n}</span>
                <StateChip state={j.state} />
                <span className={cn("text-xs", muted)}>{roleName(j.role)}</span>
                {j.models.map((m) => (
                  <ModelChip key={m} modelId={m} />
                ))}
              </span>
              <span className="break-words text-sm font-medium text-[var(--text)]">{j.title}</span>
              <span className={cn("break-words text-xs", muted)}>{bits.join(" · ")}</span>
              {j.reason && j.state !== "landed" && <span className="break-words text-xs text-[var(--text)]">{j.reason}</span>}
              {j.review?.notes && <span className="break-words text-xs text-[var(--text)]">Reviewer ({j.review.model ? shortModel(j.review.model) : "its own words"}): {j.review.notes}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ------------------------------------------------------------------ choosing the crew

/** What the simple setup keeps of a member it was given, so that saving doesn't make a new member of it. */
type Kept = Pick<CrewMember, "key" | "name" | "prompt" | "budget_micros">;

export interface CrewDraft {
  /** model key → the roles it has. */
  roles: Record<string, Role[]>;
  /** model key → role → how many members of that kind are on that model (1 when not said). Each is one agent, doing one job at a time. */
  counts: Record<string, Partial<Record<Role, number>>>;
  /** model key → role → the members there were when the form opened (their names, keys and instructions are kept). */
  kept: Record<string, Partial<Record<Role, Kept[]>>>;
  notes: Record<string, string>;
  /** model key → what the owner uses it for. Only what they typed or accepted: a suggestion is never put here by itself. */
  goodAt: Record<string, string>;
  /** role → the model key that takes over when one of that role's models can't go on. */
  fallbacks: Partial<Record<Role, string>>;
}

/** The roles the simple setup lets you have several of on one model. */
export const MANY: Role[] = ["builder", "scout"];

export function draftFrom(members: CrewMember[]): CrewDraft {
  const d: CrewDraft = { roles: {}, counts: {}, kept: {}, notes: {}, goodAt: {}, fallbacks: {} };
  for (const m of members) {
    const k = memberKey(m);
    if (m.fallback) d.fallbacks[m.role] = k;
    else {
      if (!(d.roles[k] ?? []).includes(m.role)) d.roles[k] = [...(d.roles[k] ?? []), m.role];
      d.counts[k] = { ...d.counts[k], [m.role]: (d.counts[k]?.[m.role] ?? 0) + 1 };
      d.kept[k] = { ...d.kept[k], [m.role]: [...(d.kept[k]?.[m.role] ?? []), { key: m.key, name: m.name, prompt: m.prompt, budget_micros: m.budget_micros }] };
    }
    if (m.note) d.notes[k] = m.note;
    if (m.good_at) d.goodAt[k] = m.good_at;
  }
  return d;
}

/** How many members of a kind are on a model in the draft. */
export function countOf(d: CrewDraft, k: string, role: Role): number {
  if (!(d.roles[k] ?? []).includes(role)) return 0;
  return role === "orchestrator" ? 1 : Math.max(1, Math.min(SEATS_MAX, d.counts[k]?.[role] ?? 1));
}

export function membersFrom(d: CrewDraft): CrewMember[] {
  const split = (k: string) => {
    const [provider_id, ...rest] = k.split("|");
    return { provider_id, model_id: rest.join("|") };
  };
  const words = (k: string) => ({ note: (d.notes[k] ?? "").trim(), good_at: (d.goodAt[k] ?? "").replace(/\s+/g, " ").trim().slice(0, GOOD_AT_MAX) });
  const out: CrewMember[] = [];
  for (const [k, roles] of Object.entries(d.roles)) {
    for (const role of roles) {
      // One member for each: the ones there were keep who they are, a new one is given the next free name.
      for (let i = 0; i < countOf(d, k, role); i++) {
        const was = d.kept[k]?.[role]?.[i];
        out.push({ role, fallback: false, ...split(k), ...words(k), ...(was?.key ? { key: was.key } : {}), name: was?.name ?? "", ...(was?.prompt ? { prompt: was.prompt } : {}), ...(was?.budget_micros ? { budget_micros: was.budget_micros } : {}) });
      }
    }
  }
  for (const [role, k] of Object.entries(d.fallbacks)) {
    if (k && out.some((m) => m.role === role && !m.fallback)) out.push({ role: role as Role, fallback: true, ...split(k), ...words(k), name: "" });
  }
  return fillNames(out);
}

export const ROLE_ORDER: Role[] = ["orchestrator", "builder", "scout", "reviewer", "adviser"];

export function canBe(m: CrewModel, role: Role): { ok: boolean; why: string | null } {
  const j = role === "adviser" ? m.roles.adviser : m.roles.builder;
  return { ok: j.ok, why: j.why };
}

/** What a member is used for, in the owner's words: one optional line. A starting idea for its model's family is shown as a hint and
 *  can be taken with one click; it is only ever saved when the owner takes it (or types their own) and then presses the crew's save button. */
export function GoodAt({ id, idea, value, onChange }: { id: string; idea: string | null; value: string; onChange: (v: string) => void }) {
  return (
    <div data-testid="crew-good-at">
      <label htmlFor={`good-at-${id}`} className="mb-1 block text-xs font-medium text-[var(--text)]">
        Use it for <span className={cn("font-normal", muted)}>(optional: the orchestrator sends it the jobs that fit)</span>
      </label>
      <input
        id={`good-at-${id}`}
        value={value}
        maxLength={GOOD_AT_MAX}
        onChange={(e) => onChange(e.target.value)}
        placeholder={idea ? `For example: ${idea}` : "For example: creative writing, page copy"}
        className={field}
      />
      {idea && value.trim() === "" && (
        <button
          type="button"
          data-testid="good-at-idea"
          onClick={() => onChange(idea)}
          className="mt-1 min-h-[32px] rounded-full border border-[#D97757]/50 px-3 text-xs font-medium text-[#D97757] hover:bg-[#D97757]/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D97757]"
        >
          Use “{idea}”
        </button>
      )}
    </div>
  );
}

/**
 * The crew picker: tick the models this project may use and what each one is,
 * and for builders and scouts how many (each is one agent that does one job at
 * a time, so more of them means more done at once).
 * Every model shows what Promptly knows about it (whether it really uses
 * tools, its price, its context size) and how it did on this owner's own
 * jobs. Nothing is saved until the button is pressed; a suggested crew is
 * only ever a starting point.
 */
export function CrewPicker({
  info,
  busy,
  error,
  onSave,
  onCancel,
  onChange,
}: {
  info: CrewInfo;
  busy: boolean;
  error: string | null;
  onSave: (members: CrewMember[]) => void;
  onCancel: () => void;
  /** Told what is in the form now (and what is wrong with it, if anything), each time it changes. */
  onChange?: (members: CrewMember[], problem: string | null) => void;
}) {
  const suggested = !info.has_crew && info.suggestion.length > 0;
  const [draft, setDraft] = useState<CrewDraft>(() => draftFrom(info.has_crew ? info.members : info.suggestion));
  const members = useMemo(() => membersFrom(draft), [draft]);
  const problem = crewProblem(members);
  useEffect(() => onChange?.(members, problem), [members, problem, onChange]);
  const nameOf = (k: string) => info.models.find((m) => memberKey(m) === k)?.name ?? shortModel(k.split("|").slice(1).join("|"));
  const toggle = (k: string, role: Role) =>
    setDraft((d) => {
      const have = d.roles[k] ?? [];
      const next = have.includes(role) ? have.filter((r) => r !== role) : [...have, role];
      const roles = { ...d.roles, [k]: next };
      if (next.length === 0) delete roles[k];
      // Taken off and put back on, a role starts again at one.
      const counts = have.includes(role) ? { ...d.counts, [k]: { ...d.counts[k], [role]: 1 } } : d.counts;
      // There is one orchestrator: choosing another takes the role from the first.
      if (role === "orchestrator" && next.includes(role)) for (const other of Object.keys(roles)) if (other !== k) roles[other] = roles[other].filter((r) => r !== "orchestrator");
      for (const other of Object.keys(roles)) if (roles[other].length === 0) delete roles[other];
      return { ...d, roles, counts };
    });
  const setCount = (k: string, role: Role, n: number) => setDraft((d) => ({ ...d, counts: { ...d.counts, [k]: { ...d.counts[k], [role]: Math.max(1, Math.min(SEATS_MAX, n)) } } }));
  const usedRoles = ROLE_ORDER.filter((r) => members.some((m) => m.role === r && !m.fallback));
  // The crew's own models first, then the ones that could join, then the ones that can't (with why). The order is
  // fixed when the picker opens, so a row doesn't jump as it is ticked.
  const [order] = useState(() => {
    const first = draftFrom(info.has_crew ? info.members : info.suggestion);
    const rank = (m: CrewModel) => (first.roles[memberKey(m)] || Object.values(first.fallbacks).includes(memberKey(m)) ? 0 : m.roles.builder.ok ? 1 : m.roles.adviser.ok ? 2 : 3);
    return [...info.models].sort((a, b) => rank(a) - rank(b)).map(memberKey);
  });
  const listed = order.map((k) => info.models.find((m) => memberKey(m) === k)).filter((m): m is CrewModel => !!m);
  return (
    <div data-testid="crew-picker" className="flex flex-col gap-4">
      {suggested && (
        <p data-testid="crew-suggestion" className="rounded-card border border-[var(--accent)]/40 bg-[var(--accent)]/10 p-3 text-sm text-[var(--text)]">
          This is a suggestion to start from, worked out from the models you may use and their prices. Nothing is chosen until you press the button. Change anything you
          like first.
        </p>
      )}
      <ul className="flex flex-col gap-3">
        {listed.map((m) => {
          const k = memberKey(m);
          const mine = draft.roles[k] ?? [];
          const tools = toolsWords(m.tools);
          const usable = m.roles.builder.ok || m.roles.adviser.ok;
          return (
            <li key={k} data-testid="crew-model" data-in={mine.length > 0} className={cn(card, "flex flex-col gap-2 p-3", !usable && "opacity-70")} style={{ borderLeft: `3px solid ${modelColour(m.model_id)}` }}>
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <ModelChip modelId={m.model_id} name={m.name} className="text-sm" />
                <span className={cn("text-xs", muted)}>{m.provider_name}</span>
              </div>
              {(usable || m.tools === "no" || m.tools === "failed") && (
                <p className={cn("text-xs", muted)}>
                  <span className={tools.tone === "good" ? "text-[var(--success)]" : tools.tone === "bad" ? "text-[var(--danger)]" : undefined}>{tools.text}</span>
                  {" · "}
                  {priceWords(m.price)} · {contextWords(m.context)}
                </p>
              )}
              {usable && <p className={cn("text-xs", muted)}>{scoreWords(scoreFor(info.scores, m.provider_id, m.model_id))}</p>}
              {!usable && <p className="text-xs text-[var(--text)]">{m.roles.builder.why}</p>}
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={`Roles for ${m.name}`}>
                {ROLE_ORDER.map((role) => {
                  const can = canBe(m, role);
                  const on = mine.includes(role);
                  return (
                    <button
                      key={role}
                      type="button"
                      aria-pressed={on}
                      disabled={!can.ok}
                      title={can.ok ? ROLE_WORDS[role].does : (can.why ?? undefined)}
                      onClick={() => toggle(k, role)}
                      className={cn(
                        "min-h-[36px] rounded-full border px-3 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40",
                        on ? "border-[#D97757] bg-[#D97757] text-white" : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--hover)]"
                      )}
                    >
                      {ROLE_WORDS[role].name}
                    </button>
                  );
                })}
              </div>
              {!m.roles.builder.ok && m.roles.adviser.ok && <p className={cn("text-xs", muted)}>{m.roles.builder.why}</p>}
              {MANY.filter((role) => mine.includes(role)).map((role) => (
                <div key={role} className="flex flex-wrap items-center gap-2" data-testid={`crew-count-${role}`}>
                  <label htmlFor={`count-${role}-${k}`} className="text-xs font-medium text-[var(--text)]">
                    How many {roleName(role).toLowerCase()}s on this model
                  </label>
                  <select
                    id={`count-${role}-${k}`}
                    value={countOf(draft, k, role)}
                    onChange={(e) => setCount(k, role, Number(e.target.value))}
                    className="h-9 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-[16px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none md:text-sm"
                  >
                    {Array.from({ length: SEATS_MAX }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                  <span className={cn("text-xs", muted)}>{countOf(draft, k, role) === 1 ? "It does one job at a time." : `${countOf(draft, k, role)} work at the same time, each on one job.`}</span>
                </div>
              ))}
              {mine.length > 0 && <GoodAt id={k} idea={goodAtIdea(m.model_id, m.name)} value={draft.goodAt[k] ?? ""} onChange={(v) => setDraft((d) => ({ ...d, goodAt: { ...d.goodAt, [k]: v } }))} />}
              {mine.length > 0 && (
                <div>
                  <label htmlFor={`note-${k}`} className="mb-1 block text-xs font-medium text-[var(--text)]">
                    Your note about this model (the orchestrator is shown it)
                  </label>
                  <input
                    id={`note-${k}`}
                    value={draft.notes[k] ?? ""}
                    maxLength={600}
                    onChange={(e) => setDraft((d) => ({ ...d, notes: { ...d.notes, [k]: e.target.value } }))}
                    placeholder="Good at tests. Slow on big files."
                    className={field}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {info.models.length === 0 && <p className={cn("text-sm", muted)}>There are no models you can use yet. An admin adds them under Admin &gt; Models.</p>}

      {usedRoles.length > 0 && (
        <div className={cn(card, "flex flex-col gap-3 p-3")} data-testid="crew-fallbacks">
          <p className="text-sm font-semibold text-[var(--text)]">If a model can't go on</p>
          <p className={cn("text-xs", muted)}>
            When the AI service behind a model keeps failing, its job goes to the model you choose here, with a note of the work so far that Promptly writes from its
            own record. Optional.
          </p>
          {usedRoles.map((role) => (
            <div key={role}>
              <label htmlFor={`fallback-${role}`} className="mb-1 block text-xs font-medium text-[var(--text)]">
                Fallback for the {roleName(role).toLowerCase()}
              </label>
              <select
                id={`fallback-${role}`}
                value={draft.fallbacks[role] ?? ""}
                onChange={(e) => setDraft((d) => ({ ...d, fallbacks: { ...d.fallbacks, [role]: e.target.value || undefined } }))}
                className={field}
              >
                <option value="">None</option>
                {info.models
                  .filter((m) => canBe(m, role).ok)
                  .map((m) => (
                    <option key={memberKey(m)} value={memberKey(m)}>
                      {m.name} ({m.provider_name})
                    </option>
                  ))}
              </select>
            </div>
          ))}
        </div>
      )}

      <div className={cn("text-xs", muted)}>
        {ROLE_ORDER.map((r) => (
          <p key={r}>
            <span className="font-semibold text-[var(--text)]">{ROLE_WORDS[r].name}.</span> {ROLE_WORDS[r].does}
          </p>
        ))}
        <p className="mt-1" data-testid="crew-at-once">
          Each member of the crew is one agent that does one job at a time: a job for a busy one waits for it. At most {info.max_at_once} work at the same time
          {info.uses_docker ? " in a project that uses Docker" : ""}. Everything they spend comes out of this project's one budget.
        </p>
      </div>

      {(problem || error) && (
        <p role="alert" data-testid="crew-problem" className="text-sm text-[var(--danger)]">
          {error ?? problem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" className="!bg-[#D97757] !text-white" onClick={() => onSave(members)} disabled={!!problem || members.length === 0} loading={busy} data-testid="crew-save">
          {suggested ? "Use this crew" : "Save the crew"}
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        {info.has_crew && (
          <button type="button" onClick={() => onSave([])} disabled={busy} className="ml-auto text-xs font-medium text-[var(--text-muted)] hover:underline">
            Work with one model instead
          </button>
        )}
      </div>
      {members.length > 0 && !problem && <p className={cn("text-xs", muted)}>{draftLine(members, nameOf)}</p>}
    </div>
  );
}

function draftLine(members: CrewMember[], nameOf: (k: string) => string): string {
  return ROLE_ORDER.filter((r) => members.some((m) => m.role === r && !m.fallback))
    .map((r) => {
      // "Builder: 3 × DeepSeek Pro, Sonnet".
      const by = new Map<string, number>();
      for (const m of members) if (m.role === r && !m.fallback) by.set(memberKey(m), (by.get(memberKey(m)) ?? 0) + 1);
      return `${roleName(r)}: ${[...by].map(([k, n]) => (n > 1 ? `${n} × ${nameOf(k)}` : nameOf(k))).join(", ")}`;
    })
    .join(" · ");
}

/** Shown to a project with no crew: what a crew is, and the way to set one up. Never sets one up by itself. */
/** Asked once on a project with no crew: set one up the simple way (a form) or the advanced way (the map), or not now. */
export function CrewPrompt({ onSetUp, onDismiss }: { onSetUp: (mode: "simple" | "advanced") => void; onDismiss: () => void }) {
  return (
    <div data-testid="crew-prompt" className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card border border-[var(--border)] bg-[var(--surface)] p-3">
      <Users className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />
      <p className="min-w-0 flex-1 basis-56 text-sm text-[var(--text)]">
        <span className="font-semibold">Put a crew on this project.</span> One model plans and hands out the work; others build at the same time, each on the model you
        choose for it.
      </p>
      <Button size="sm" variant="primary" className="!bg-[#D97757] !text-white" onClick={() => onSetUp("simple")} data-testid="crew-prompt-simple" title="Tick the models to use and what each one does.">
        Simple setup
      </Button>
      <Button size="sm" onClick={() => onSetUp("advanced")} data-testid="crew-prompt-advanced" title="Build the crew as a map: members under members, each with your own instructions.">
        Advanced: the crew map
      </Button>
      <button type="button" onClick={onDismiss} className={cn("text-xs font-medium hover:underline", muted)}>
        Not now
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ one agent's page

const AGENT_STATE: Record<AgentState, string> = {
  waiting: "Waiting to start",
  running: "Working",
  paused: "Paused with the rest of the work",
  interrupted: "Waiting to carry on",
  done: "Finished",
  failed: "Didn't finish",
  stopped: "Stopped",
  handed_over: "Handed to another model",
};

export function AgentView({
  agent,
  job,
  brief,
  steps,
  output,
  writing,
  changes,
  changesWhere,
  models,
  busy,
  error,
  turnRunning,
  onStop,
  onHandOver,
  onOpenChange,
  messageBox,
  givenBy,
}: {
  /** Who gave it the job, when a head of the crew did (its name). Not given: the orchestrator. */
  givenBy?: string | null;
  /** The box for writing to this agent while it works (or, once its job is over, what says so). */
  messageBox?: ReactNode;
  agent: Agent;
  job: Job | null;
  brief: string;
  steps: Step[];
  output: Record<string, string>;
  writing: string;
  /** null: not known (the computer is away). */
  changes: ChangedFile[] | null;
  changesWhere: "copy" | "folder" | "landed" | "none";
  /** The crew's other models this job could be handed to. */
  models: { key: string; name: string; modelId: string }[];
  busy: boolean;
  error: string | null;
  /** The request this job belongs to is still going. */
  turnRunning: boolean;
  onStop: () => void;
  onHandOver: (key: string) => void;
  onOpenChange?: (path: string) => void;
}) {
  const [showBrief, setShowBrief] = useState(false);
  const [handTo, setHandTo] = useState<string | null>(null);
  const live = agent.state === "running" || agent.state === "waiting";
  const rows = activity(steps, { status: live ? "running" : "done" });
  const canHand = turnRunning && models.length > 0 && (live || (agent.state === "failed" && job?.state === "failed"));
  const going = !!job && !jobEnded(job.state);
  return (
    <div data-testid="agent-view" className="flex flex-col gap-4">
      <header className={cn(card, "flex flex-col gap-2 p-3")} style={{ borderLeft: `3px solid ${modelColour(agent.model.model_id)}` }}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="text-base font-semibold text-[var(--text)]">
            {roleName(agent.role)}
            {job ? ` · job ${job.n}` : ""}
          </h2>
          {job && <StateChip state={job.state} />}
          <ModelChip modelId={agent.model.model_id} />
        </div>
        {job && <p className="break-words text-sm text-[var(--text)]">{job.title}</p>}
        <p data-testid="agent-state" className={cn("text-xs", muted)} role="status">
          {live ? agentNow(agent, job) : AGENT_STATE[agent.state]} · {costWords(agent.cost_micros)} · {tokensWords(agent.tokens)} · {agent.model_calls} step{agent.model_calls === 1 ? "" : "s"}
          {agent.in_folder && agent.role === "builder" ? " · works in the folder itself" : agent.in_copy ? " · works in its own copy" : ""}
        </p>
        {job && <p className={cn("break-words text-xs", job.state === "failed" ? "text-[var(--danger)]" : "text-[var(--text)]")}>{jobEvidence(job)}</p>}
        {agent.reason && agent.state !== "running" && agent.reason !== job?.reason && <p className="break-words text-xs text-[var(--text)]">{agent.reason}</p>}
        {job && job.timeline.length > 1 && <p className={cn("break-words text-xs", muted)}>{timelineWords(job)}</p>}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {going && (
            <Button size="sm" onClick={onStop} disabled={busy} leftIcon={<Square className="h-3 w-3" />}>
              Stop this job
            </Button>
          )}
          {canHand && (
            <Button size="sm" onClick={() => setHandTo(handTo === null ? (models[0]?.key ?? "") : null)} disabled={busy}>
              Hand to another model
            </Button>
          )}
        </div>
        {handTo !== null && (
          <div className="flex flex-col gap-2" data-testid="hand-over">
            <label htmlFor="agent-hand" className="text-xs font-medium text-[var(--text)]">
              Hand this job to another model of the crew. It starts where this one is, from a note of the work so far that Promptly writes from its own record.
            </label>
            <select id="agent-hand" value={handTo} onChange={(e) => setHandTo(e.target.value)} className={field}>
              {models.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.name}
                </option>
              ))}
            </select>
            <div>
              <Button size="sm" variant="primary" className="!bg-[#D97757] !text-white" disabled={!handTo || busy} onClick={() => handTo && onHandOver(handTo)}>
                Hand it over
              </Button>
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-[var(--danger)]">
            {error}
          </p>
        )}
      </header>

      <section className={cn(card, "p-3")}>
        <button type="button" onClick={() => setShowBrief(!showBrief)} aria-expanded={showBrief} className="text-sm font-semibold text-[var(--text)] hover:underline">
          Its brief {showBrief ? "(hide)" : "(show)"}
        </button>
        <p className={cn("mt-0.5 text-xs", muted)}>What {givenBy || "the orchestrator"} asked it to do. This is all it was told, besides the project's rules.</p>
        {showBrief && (
          <pre data-testid="agent-brief" className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--bg)] p-2 font-mono text-[12.5px] leading-relaxed text-[var(--text)]">
            {brief}
          </pre>
        )}
        {job && job.files.length > 0 && <p className={cn("mt-2 break-words text-xs", muted)}>Files that are its to change: {job.files.join(", ")}</p>}
        {job?.check_command && (
          <p className={cn("mt-1 break-words text-xs", muted)}>
            Its check, run by Promptly: <code className="font-mono">{job.check_command}</code>
          </p>
        )}
      </section>

      {job?.review && (job.review.notes || job.review.ok !== undefined) && (
        <section data-testid="verdict" className={cn("rounded-card border p-3", job.review.ok === true ? TONE.good : job.review.ok === false ? TONE.warn : TONE.plain)}>
          <p className="text-sm font-semibold text-[var(--text)]">{job.review.ok === true ? "The reviewer found nothing wrong" : job.review.ok === false ? "The reviewer has concerns" : "The reviewer's notes"}</p>
          <p className={cn("text-xs", muted)}>Another model read this work after it landed. Its words, not a check.</p>
          {job.review.notes && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-[var(--text)]">{job.review.notes}</p>}
        </section>
      )}

      <section data-testid="agent-changes" className={cn(card, "overflow-hidden")}>
        <p className={cn("px-3 pt-2.5 text-xs font-medium", muted)}>
          {changesWhere === "copy" ? "Changes in its copy (not in your folder yet)" : changesWhere === "landed" ? "What it landed in your folder" : changesWhere === "folder" ? "Changes in your folder since it started" : "Changes"}
        </p>
        {changes === null ? (
          <p className={cn("px-3 pb-3 pt-1 text-sm", muted)}>Your computer couldn't be asked just now.</p>
        ) : changes.length === 0 ? (
          <p className={cn("px-3 pb-3 pt-1 text-sm", muted)}>{agent.role === "builder" ? "Nothing changed yet." : "This agent only reads. It changes nothing."}</p>
        ) : (
          <ul className="py-1">
            {changes.map((f) => (
              <li key={f.path}>
                <button type="button" onClick={() => onOpenChange?.(f.path)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-[var(--hover)]">
                  <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-[var(--text)]">{f.path}</span>
                  <span className={cn("shrink-0 text-xs", muted)}>{{ added: "new", modified: "changed", deleted: "deleted" }[f.change]}</span>
                  {typeof f.added === "number" && f.change !== "deleted" && <span className="shrink-0 font-mono text-xs text-[var(--success)]">+{f.added}</span>}
                  {typeof f.removed === "number" && f.change !== "added" && <span className="shrink-0 font-mono text-xs text-[var(--danger)]">−{f.removed}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section data-testid="agent-steps" aria-label="What it did" className="flex flex-col gap-3">
        <p className={cn("text-xs font-medium", muted)}>What it did, step by step</p>
        {rows.length === 0 && !writing && <p className={cn("text-sm", muted)}>{live ? "It hasn't done anything yet." : "It took no steps."}</p>}
        {rows.map((row) => (
          <RowView key={row.key} row={row} output={row.requestId ? output[row.requestId] : undefined} />
        ))}
        {live && writing && <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-[var(--text)]">{writing}</p>}
      </section>
      {messageBox}
    </div>
  );
}

/**
 * Writing to one agent while it works. It reads the message before its next
 * step and keeps its work; the orchestrator is told. Once the job is over
 * the box says so and points at the orchestrator instead.
 */
export function AgentMessageBox({
  over,
  jobNumber,
  text,
  busy,
  error,
  blockedWhy,
  tray,
  attach,
  onText,
  onSend,
  onTellOrchestrator,
  onPaste,
  drop,
}: {
  /** Its job has ended: nothing more can be told to it. */
  over: boolean;
  jobNumber: number | null;
  text: string;
  busy: boolean;
  error: string | null;
  /** Why it can't be sent yet because of what is attached. */
  blockedWhy?: string | null;
  /** The files of the message being written, and the buttons that add one. */
  tray?: ReactNode;
  attach?: ReactNode;
  onText: (text: string) => void;
  onSend: () => void;
  onTellOrchestrator: () => void;
  onPaste?: (e: ClipboardEvent) => void;
  drop?: Record<string, unknown>;
}) {
  if (over) {
    return (
      <section data-testid="agent-over" className={cn(card, "flex flex-wrap items-center justify-between gap-2 p-3")}>
        <p className="min-w-0 text-sm text-[var(--text)]">This job is over, so its agent can't be told anything more. The orchestrator can start new work for what is still to do.</p>
        <Button size="sm" variant="primary" className="!bg-[#D97757] !text-white" onClick={onTellOrchestrator} data-testid="tell-orchestrator">
          Tell the orchestrator instead
        </Button>
      </section>
    );
  }
  const can = !!text.trim() && !busy && !blockedWhy;
  return (
    <section data-testid="agent-box" className={cn(card, "flex flex-col gap-2 p-3")} {...drop}>
      <label htmlFor="agent-say" className="text-xs font-medium text-[var(--text)]">
        Write to this agent{jobNumber ? ` (job ${jobNumber})` : ""}. It reads your message before its next step and keeps its work so far. The orchestrator is told what you said.
      </label>
      {tray}
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (can) onSend();
        }}
      >
        {attach}
        <textarea
          id="agent-say"
          value={text}
          onChange={(e) => onText(e.target.value)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia("(pointer: fine)").matches) {
              e.preventDefault();
              if (can) onSend();
            }
          }}
          rows={Math.min(5, Math.max(1, text.split("\n").length))}
          placeholder="Tell this agent something while it works…"
          className="min-h-[44px] flex-1 resize-none rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-[16px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
        />
        <Button type="submit" variant="primary" className="h-11 shrink-0 !bg-[#D97757] !text-white" disabled={!can} loading={busy}>
          Send to this agent
        </Button>
      </form>
      {blockedWhy && <p className={cn("text-xs", muted)}>{blockedWhy}</p>}
      {error && (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {error}
        </p>
      )}
    </section>
  );
}
