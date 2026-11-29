import type { Agent, CrewMember, CrewModel, Job, JobState, ModelUse, Role, Score } from "@/api/projects";

import { money } from "./words";

/**
 * The crew in words. Pure functions, no drawing: ``crew.tsx`` draws what
 * these return.
 */

/** Hues a model's colour is picked from. Each model always gets the same one. */
const HUES = [14, 205, 142, 270, 38, 330, 172, 232, 96, 300];

/** A stable colour for a model, from its id alone (so it is the same on every screen and every day). */
export function modelColour(modelId: string): string {
  let h = 0;
  for (let i = 0; i < modelId.length; i++) h = (h * 31 + modelId.charCodeAt(i)) >>> 0;
  return `hsl(${HUES[h % HUES.length]} 62% 46%)`;
}

/** "anthropic/claude-sonnet-4.5" → "claude-sonnet-4.5": the part people know it by. */
export function shortModel(modelId: string): string {
  const cut = modelId.split("/").pop() ?? modelId;
  return cut.length > 34 ? `${cut.slice(0, 33)}…` : cut;
}

/** A model's name as a node shows it: without the maker in front ("DeepSeek: DeepSeek Pro" is "DeepSeek Pro"). */
export function plainModel(name: string): string {
  const at = name.indexOf(": ");
  return at > 0 && at < name.length - 2 ? name.slice(at + 2) : name;
}

export const ROLE_WORDS: Record<Role, { name: string; does: string }> = {
  orchestrator: { name: "Orchestrator", does: "Talks to you, plans the work and hands it out. Reads the folder but never changes it." },
  builder: { name: "Builder", does: "Changes files and runs commands, in its own copy of the project. Each builder does one job at a time: add more to have more done at once." },
  scout: { name: "Scout", does: "Reads the code and reports back. Changes nothing." },
  reviewer: { name: "Reviewer", does: "Optional. Reads each job after it lands and says whether it looks right." },
  adviser: { name: "Adviser", does: "Optional. Is given files to read and answers in words. For models that can't use tools." },
};

export function roleName(role: string): string {
  return ROLE_WORDS[role as Role]?.name ?? role;
}

const STATE_WORDS: Record<JobState, string> = {
  waiting: "Waiting",
  running: "Working",
  checked: "Waiting to land",
  landing: "Landing",
  landed: "Landed",
  sent_back: "Sent back",
  done: "Finished",
  failed: "Didn't finish",
  stopped: "Stopped",
};

export function jobStateWord(state: JobState): string {
  return STATE_WORDS[state] ?? state;
}

export function jobTone(state: JobState): "good" | "bad" | "plain" | "warn" | "live" {
  if (state === "landed" || state === "done") return "good";
  if (state === "failed") return "bad";
  if (state === "sent_back") return "warn";
  if (state === "stopped") return "plain";
  return "live";
}

export function jobEnded(state: JobState): boolean {
  return state === "landed" || state === "done" || state === "failed" || state === "stopped";
}

/** What can honestly be said about a job right now, from its record. Never the agent's own claim. */
export function jobEvidence(job: Job): string {
  const files = job.files_changed ? `${job.files_changed.length} file${job.files_changed.length === 1 ? "" : "s"} changed` : null;
  const c = job.check;
  switch (job.state) {
    case "waiting":
      return "Waiting for its turn to start.";
    case "running":
      return job.sent_back > 0 ? "Working again on top of what landed." : "Working.";
    case "checked":
      return "Its check passed in its own copy. Waiting for its turn to land.";
    case "landing":
      return "Being combined with the folder and checked again.";
    case "sent_back":
      return job.reason ?? "Sent back to its agent.";
    case "landed": {
      const parts = [
        !job.check_command
          ? "Landed in your folder. Not checked: this job had no check."
          : c?.combined
            ? "Landed in your folder. Promptly's check passed on it together with the other work."
            : "Landed in your folder. Promptly's check passed.",
      ];
      if (c && c.after_last_change === false) parts.push("The folder changed after the check ran, so that pass doesn't count.");
      if (files) parts.push(`${files}.`);
      if (job.sent_back > 0) parts.push(`Sent back ${job.sent_back === 1 ? "once" : `${job.sent_back} times`} first.`);
      if (job.handovers > 0) parts.push("Finished by another model.");
      if (job.review) parts.push(job.review.ok === true ? "The reviewer found nothing wrong." : job.review.ok === false ? "The reviewer has concerns: read them." : "The reviewer gave no clear verdict.");
      return parts.join(" ");
    }
    case "done":
      return job.role === "reviewer" ? "Read the work and gave its verdict." : "Finished and reported back. It changed nothing.";
    case "stopped":
      return job.reason ?? "Stopped.";
    default:
      return job.reason ?? "This job didn't finish.";
  }
}

/** The agent working a job now (or the last one that did). */
export function agentOf(job: Job, agents: Agent[]): Agent | null {
  const mine = agents.filter((a) => a.job_id === job.id);
  return mine.find((a) => a.state !== "handed_over") ?? mine[mine.length - 1] ?? null;
}

export function agentBusy(a: Agent): boolean {
  return a.state === "waiting" || a.state === "running";
}

/** The one line on an agent's card. */
export function agentNow(a: Agent, job: Job | null): string {
  if (a.state === "running" || a.state === "waiting") return a.now || "Working";
  if (a.state === "paused") return "Paused with the rest of the work";
  if (a.state === "interrupted") return "Waiting to carry on";
  if (a.state === "handed_over") return "Handed to another model";
  if (job) return jobStateWord(job.state);
  return a.state === "done" ? "Finished" : a.state === "stopped" ? "Stopped" : "Didn't finish";
}

export function tokensWords(t: { input: number; output: number }): string {
  return `${(t.input + t.output).toLocaleString("en-US")} tokens`;
}

export function costWords(micros: number): string {
  return micros > 0 ? money(micros) : "$0.00";
}

/** "$3.00 in / $15.00 out per million tokens". */
export function priceWords(price: CrewModel["price"]): string {
  if (!price) return "No price set";
  return `${money(price.input_micros_per_mtok)} in / ${money(price.output_micros_per_mtok)} out per million tokens`;
}

export function contextWords(context: number | null | undefined): string {
  if (!context) return "context size not known";
  return context >= 1000 ? `${Math.round(context / 1000).toLocaleString("en-US")}k context` : `${context} context`;
}

/** How sure Promptly is that a model really calls its tools. */
export function toolsWords(tools: CrewModel["tools"]): { text: string; tone: "good" | "bad" | "plain" } {
  switch (tools) {
    case "yes":
      return { text: "Uses tools", tone: "good" };
    case "checked":
      return { text: "Uses tools (checked by Promptly)", tone: "good" };
    case "no":
      return { text: "Can't use tools: adviser only", tone: "bad" };
    case "failed":
      return { text: "Didn't call a tool when asked: adviser only", tone: "bad" };
    default:
      return { text: "Tool use not checked yet: checked once when you save", tone: "plain" };
  }
}

/** This owner's own runs with a model, as counts and a share. Never a ranking. */
export function scoreWords(score: Score | undefined): string {
  if (!score || score.jobs === 0) return "No checked jobs of yours yet";
  if (!score.enough) return `${score.jobs} of your checked jobs so far (shown after ${score.need})`;
  return `${score.clean} of your ${score.jobs} checked jobs were clean (${Math.round((score.clean_share ?? 0) * 100)}%)`;
}

export function scoreFor(scores: Score[], providerId: string, modelId: string): Score | undefined {
  return scores.find((s) => s.provider_id === providerId && s.model_id === modelId);
}

export const memberKey = (m: Pick<CrewMember, "provider_id" | "model_id">) => `${m.provider_id}|${m.model_id}`;

// ------------------------------------------------------------------ a member is one named agent

/** The longest name a member can have, and the most members a crew can have (the server's own limits). */
export const NAME_MAX = 40;
export const CREW_MAX = 16;
/** The most members of one kind on one model the simple setup offers. */
export const SEATS_MAX = 8;

const tidy = (name: string | undefined) => (name ?? "").replace(/\s+/g, " ").trim();

/** The first name of this kind nobody has: "Builder 1", "Builder 2"; the one orchestrator is "Orchestrator", a fallback "Builder fallback". */
export function nextName(taken: Iterable<string>, role: Role, fallback = false): string {
  const have = new Set([...taken].map((t) => tidy(t).toLowerCase()));
  const base = fallback ? `${roleName(role)} fallback` : roleName(role);
  let n = fallback || role === "orchestrator" ? 0 : 1;
  let name = n === 0 ? base : `${base} ${n}`;
  while (have.has(name.toLowerCase())) {
    n = Math.max(n, 1) + 1;
    name = `${base} ${n}`;
  }
  return name;
}

/** Every member with a name: its own, or for a blank one the next free name of its kind (as the server would give it). */
export function fillNames<T extends CrewMember>(members: T[]): T[] {
  const taken = members.map((m) => tidy(m.name)).filter(Boolean);
  return members.map((m) => {
    if (tidy(m.name)) return m;
    const name = nextName(taken, m.role, m.fallback);
    taken.push(name);
    return { ...m, name };
  });
}

/** Whether a name is one Promptly made up for this kind of member ("Builder 3"), so it can follow a change of job. */
export function isMadeUpName(name: string | undefined, role: Role): boolean {
  const said = tidy(name).toLowerCase();
  const base = roleName(role).toLowerCase();
  return said === "" || said === base || new RegExp(`^${base} \\d+$`).test(said);
}

/** What is wrong with a crew as drafted, in plain words. null: it can be saved. */
export function crewProblem(members: CrewMember[]): string | null {
  if (members.length === 0) return null;
  const count = (role: Role, fallback: boolean) => members.filter((m) => m.role === role && m.fallback === fallback).length;
  if (count("orchestrator", false) === 0) return "Give one model the orchestrator role.";
  if (count("orchestrator", false) > 1) return "Only one model can be the orchestrator.";
  if (count("builder", false) === 0) return "Give at least one model the builder role: the orchestrator doesn't change files itself.";
  for (const role of Object.keys(ROLE_WORDS) as Role[]) {
    if (count(role, true) > 1) return `The ${roleName(role).toLowerCase()} can have only one fallback.`;
    if (count(role, true) === 1 && count(role, false) === 0) return `The ${roleName(role).toLowerCase()} has a fallback but no model of its own.`;
  }
  if (members.length > CREW_MAX) return `A crew can have at most ${CREW_MAX} members. Take some out first.`;
  // A member is one agent: the same model can be in the crew any number of times, but each member has a name of its own.
  const seen = new Set<string>();
  for (const m of members) {
    const name = tidy(m.name);
    if (!name) continue;
    if (name.length > NAME_MAX) return `A member's name can be at most ${NAME_MAX} letters long. Shorten "${name.slice(0, 20)}…".`;
    if (seen.has(name.toLowerCase())) return `Two members are both called "${name}". Give each member a name of its own.`;
    seen.add(name.toLowerCase());
  }
  return null;
}

/** "Sonnet leads · 2 builders · 1 scout". */
export function crewLine(members: CrewMember[], nameOf: (m: CrewMember) => string): string {
  const lead = members.find((m) => m.role === "orchestrator" && !m.fallback);
  if (!lead) return "No crew";
  const n = (role: Role) => members.filter((m) => m.role === role && !m.fallback).length;
  const parts = [`${nameOf(lead)} leads`];
  for (const [role, one, many] of [
    ["builder", "builder", "builders"],
    ["scout", "scout", "scouts"],
    ["reviewer", "reviewer", "reviewers"],
    ["adviser", "adviser", "advisers"],
  ] as const) {
    if (n(role)) parts.push(`${n(role)} ${n(role) === 1 ? one : many}`);
  }
  return parts.join(" · ");
}

/** A prompt's cost by model, biggest first, with each model's share of the whole. */
export function costRows(rows: ModelUse[]): { modelId: string; roles: string; tokens: number; cost: number; share: number }[] {
  const by = new Map<string, { modelId: string; roles: Set<string>; tokens: number; cost: number }>();
  for (const r of rows) {
    const id = r.model_id ?? "unknown";
    const have = by.get(id) ?? { modelId: id, roles: new Set<string>(), tokens: 0, cost: 0 };
    have.roles.add(roleName(r.role).toLowerCase());
    have.tokens += r.input + r.output;
    have.cost += r.cost_micros;
    by.set(id, have);
  }
  const total = [...by.values()].reduce((n, r) => n + r.cost, 0);
  return [...by.values()]
    .sort((a, b) => b.cost - a.cost)
    .map((r) => ({ modelId: r.modelId, roles: [...r.roles].join(", "), tokens: r.tokens, cost: r.cost, share: total > 0 ? r.cost / total : 0 }));
}

/** A job's timeline as "14:02 Working → 14:05 Landed" (kept for the run timeline). */
export function timelineWords(job: Job): string {
  return (job.timeline ?? [])
    .map((t) => `${new Date(t.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ${jobStateWord(t.state)}`)
    .join(" → ");
}

// ------------------------------------------------------------------ what a member is good at

/** The longest "Use it for" the server keeps. */
export const GOOD_AT_MAX = 120;

/** Starting ideas for well-known model families: shown as a hint and a one-click fill, never saved unless the owner takes one. */
const GOOD_AT_IDEAS: { match: RegExp; words: string }[] = [
  { match: /gemini|gemma/, words: "creative writing, long documents" },
  { match: /claude|anthropic|sonnet|opus|haiku/, words: "tricky bugs, UI and front end" },
  { match: /deepseek/, words: "backend code, cheap bulk work" },
  { match: /\bgpt|openai|\bo[134]\b|\bo[134]-/, words: "planning, general code" },
  { match: /qwen/, words: "general code, cheap bulk work" },
  { match: /kimi|moonshot/, words: "long tasks, general code" },
  { match: /grok|x-ai|xai/, words: "quick answers, research" },
  { match: /mistral|codestral|devstral/, words: "quick edits, small tasks" },
  { match: /llama/, words: "simple tasks, cheap bulk work" },
];

/** A starting idea for what a model is good at, from its id and name. null: no idea for this one. */
export function goodAtIdea(modelId: string, name = ""): string | null {
  const said = `${modelId} ${name}`.toLowerCase();
  return GOOD_AT_IDEAS.find((i) => i.match.test(said))?.words ?? null;
}

/** "→ UI builder · creative writing": the member a job went to and why. null: nothing chose it but who was free. */
export function jobRouteWords(job: Pick<Job, "pick_why">, agent: Pick<Agent, "model" | "seat"> | null): string | null {
  const why = (job.pick_why ?? "").trim();
  if (!why || !agent) return null;
  return `→ ${agent.seat || shortModel(agent.model.model_id)} · ${why}`;
}

/** Who has a job: the member's name and the model it is on ("UI builder · claude-sonnet-4.5"), or just the model for older work. */
export function jobWho(agent: Pick<Agent, "model" | "seat">): string {
  return agent.seat ? `${agent.seat} · ${shortModel(agent.model.model_id)}` : shortModel(agent.model.model_id);
}

// ------------------------------------------------------------------ the crew panel's list

/** What a job's agents have cost so far, all of them (a handover is two). */
export function jobCost(job: Pick<Job, "id">, agents: Agent[]): number {
  return agents.filter((a) => a.job_id === job.id).reduce((n, a) => n + a.cost_micros, 0);
}

/** The short outcome on a job's row: what it is doing now, or how it ended, from Promptly's record. */
export function jobOutcome(job: Job, agent: Agent | null): string {
  switch (job.state) {
    case "waiting":
      // A member does one job at a time: a job given to a busy one says who it waits for.
      return agent && /^Waiting for .+ to be free$/.test(agent.now) ? agent.now.charAt(0).toLowerCase() + agent.now.slice(1) : "waiting to start";
    case "running":
      return agent && agentBusy(agent) ? agentNow(agent, job) : "working";
    case "checked":
      return "check passed · waiting to land";
    case "landing":
      return "landing";
    case "sent_back":
      return "sent back to rework";
    case "landed":
      return !job.check_command ? "landed · no check" : "landed · check passed";
    case "done":
      return job.role === "reviewer" ? "gave its verdict" : "reported back";
    case "stopped":
      return job.stopped_by === "owner" ? "stopped by you" : "stopped";
    default:
      return "didn't finish";
  }
}

/** What the state icon of a job means, for its tooltip: a tick is only ever Promptly's own record, never an agent's word. */
export function jobIconTitle(job: Job): string {
  switch (job.state) {
    case "landed":
      return job.check_command
        ? "Landed: Promptly ran its check itself and put the work in your folder."
        : "Landed: Promptly put the work in your folder. It had no check, so nothing proved it right.";
    case "checked":
      return "Its check passed in its own copy (run by Promptly). Not in your folder yet.";
    case "done":
      return "Finished and reported back. What it reported is its own words: Promptly didn't check them.";
    case "failed":
      return "Didn't finish.";
    case "stopped":
      return "Stopped. Nothing of it reached your folder.";
    case "sent_back":
      return "Sent back by Promptly: it clashed with work that landed first, or its check failed on the combined work.";
    default:
      return "Working. Only Promptly sets a job's state, never what an agent says.";
  }
}

/** Whether a job tried and gave way: replaced by a later job, or stopped by the orchestrator before it changed anything. */
export function jobFolds(job: Job, jobs: Job[]): boolean {
  if (jobs.some((j) => j.replaces === job.n && j.turn_id === job.turn_id)) return true;
  return job.state === "stopped" && job.stopped_by === "orchestrator" && !(job.files_changed && job.files_changed.length) && !job.check;
}

/** The job that replaced this one, if one did. */
export function replacedBy(job: Job, jobs: Job[]): Job | null {
  return jobs.find((j) => j.replaces === job.n && j.turn_id === job.turn_id) ?? null;
}

/** "4 earlier tries, replaced · $0.09". */
export function foldedWords(folded: Job[], agents: Agent[]): string {
  const cost = folded.reduce((n, j) => n + jobCost(j, agents), 0);
  const n = folded.length;
  const all = folded.every((j) => j.state === "stopped");
  return `${n} earlier ${n === 1 ? "try" : "tries"}, ${all ? "replaced" : "set aside"} · ${costWords(cost)}`;
}

/** The jobs in the order they are shown: each job a head handed out follows that head's job, one level in. */
export function jobTree(jobs: Job[]): { job: Job; depth: number }[] {
  const ids = new Set(jobs.map((j) => j.id));
  const out: { job: Job; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const j of jobs) {
      // A job whose head isn't in the list (folded away, or not loaded) is shown at the top level, never lost.
      const under = j.parent && ids.has(j.parent) ? j.parent : null;
      if (under !== parent) continue;
      out.push({ job: j, depth });
      if (depth < 6) walk(j.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** The panel's header line: "2 working · 1 landed · 1 didn't finish". */
export function crewCounts(jobs: Job[], agents: Agent[]): string {
  const mine = jobs.filter((j) => !jobFolds(j, jobs));
  const count = (f: (j: Job) => boolean) => mine.filter(f).length;
  const working = count((j) => !jobEnded(j.state) && j.state !== "waiting" && agents.some((a) => a.job_id === j.id && agentBusy(a)));
  const bits = [
    working ? `${working} working` : null,
    count((j) => j.state === "waiting") ? `${count((j) => j.state === "waiting")} waiting` : null,
    count((j) => j.state === "sent_back") ? `${count((j) => j.state === "sent_back")} sent back` : null,
    count((j) => j.state === "landed") ? `${count((j) => j.state === "landed")} landed` : null,
    count((j) => j.state === "done") ? `${count((j) => j.state === "done")} reported back` : null,
    count((j) => j.state === "failed") ? `${count((j) => j.state === "failed")} didn't finish` : null,
    count((j) => j.state === "stopped") ? `${count((j) => j.state === "stopped")} stopped` : null,
  ].filter(Boolean);
  return bits.length ? bits.join(" · ") : "nobody working";
}

/** The crew member's name by job: who a job's agent is, for "Builder 1 asks". (The newest agent of a job wins: a handover keeps the seat.) */
export function seatsByJob(agents: Pick<Agent, "job_id" | "seat">[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of agents) if (a.seat) out[a.job_id] = a.seat;
  return out;
}
