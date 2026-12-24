import { MapCard } from "@/features/map/MapCard";
import { Preferences } from "@/features/brief/BriefCards";
import { ChevronRight, CircleStop, Settings, Users, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge, Button, EmptyState, IconButton, Markdown, Spinner, toast } from "@/components/ui";
import { href } from "@/app/router";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { duration, plural, shortAgo } from "@/lib/format";
import type { Helper, Item, TeamGrant, Thread, Usage } from "@/protocol";
import { useProviders, useThread, useThreadDetail, useThreadDetailStore, useThreadsStore } from "@/stores";
import { useOpenRequests } from "@/features/approvals";
import { sendDecision, useSending } from "@/features/approvals/send";
import { forTeamExplanation, requestSummary } from "@/features/approvals/summary";
import { ItemRow } from "@/features/timeline/items/ItemRow";
import { usageText, workingLabel } from "@/features/timeline/model/describe";
import { helperTask } from "@/features/sidebar/model";
import { useTeamFocus } from "./focus";
import { useTeam } from "./team";
import { sumUsage, useHelperRunIds } from "./usage";

/** How a helper's run stands. */
export type RunState = "working" | "needs_you" | "done" | "stopped" | "failed" | "new";

const STATE_WORDS: Record<RunState, string> = {
  working: "Working",
  needs_you: "Needs you",
  done: "Done",
  stopped: "Stopped",
  failed: "Failed",
  new: "Not started",
};

/** A run's state, from its thread and how its last turn ended. */
export function runState(run: Thread, lastTurn: string | null): RunState {
  if (run.status === "running") return "working";
  if (run.status === "needs_you") return "needs_you";
  if (run.status === "failed" || lastTurn === "failed") return "failed";
  if (lastTurn === "interrupted") return "stopped";
  if (lastTurn === "completed") return "done";
  return "new";
}

async function stop(runId: string) {
  try {
    await call("turns.interrupt", { thread_id: runId });
  } catch (e) {
    toast.error("Couldn't stop the helper", { description: errorMessage(e) });
  }
}

/** What a run was last given to do, and how far it is with that. */
interface Round {
  started: number;
  /** What it was told this time, in full. */
  asked: string;
  /** "Running npm test", and whether that is still going on. */
  doing: string;
  busy: boolean;
  /** When it began that; or, when nothing is going on, when its last step ended. */
  since: number;
}

/** What a run's turns say, packed into one string so a selector can return it. */
function useRunFacts(runId: string) {
  const packed = useThreadDetailStore((s) => {
    const d = s.details[runId]?.data;
    if (!d) return "";
    const turns = Object.values(d.turns).sort((a, b) => a.started_at - b.started_at);
    const last = turns[turns.length - 1];
    const u = sumUsage(turns.map((t) => t.usage));
    // Not the clock itself: a selector has to answer the same until the store changes, or React
    // draws the card over and over. A turn still going on is given by when it began.
    const over = turns.reduce((ms, t) => ms + (t.completed_at ? t.completed_at - t.started_at : 0), 0);
    const going = turns.filter((t) => !t.completed_at).map((t) => t.started_at);
    let said = "";
    let steps = 0;
    for (const id of d.rootIds) {
      const it = d.items[id];
      if (!it || it.kind.type === "user_message") continue;
      steps++;
      if (it.kind.type === "assistant_message" && it.kind.text.trim()) said = it.kind.text;
    }
    // The latest thing it did in this round, one of its own helpers' things included.
    let latest: Item | undefined;
    let asked = "";
    for (const it of Object.values(d.items)) {
      if (it.turn_id !== last?.id) continue;
      if (it.kind.type === "user_message") {
        if (!asked) asked = it.kind.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join(" ").trim();
      } else if (!latest || it.seq > latest.seq) latest = it;
    }
    const round: Round | null = last
      ? { started: last.started_at, asked, doing: workingLabel(latest).label, busy: latest?.status === "in_progress", since: latest ? (latest.status === "in_progress" ? latest.created_at : (latest.completed_at ?? latest.created_at)) : last.started_at }
      : null;
    return JSON.stringify([last?.status ?? null, u, turns.length, steps, over, going, said, round]);
  });
  if (!packed) return { loaded: false, lastTurn: null, usage: null, turns: 0, steps: 0, took: 0, said: "", round: null };
  const [lastTurn, usage, turns, steps, over, going, said, round] = JSON.parse(packed) as [string | null, Usage | null, number, number, number, number[], string, Round | null];
  const took = going.reduce((ms, at) => ms + Math.max(0, Date.now() - at), over);
  return { loaded: true, lastTurn, usage, turns, steps, took, said, round };
}

/** The ids of a run's own items, oldest first (the task it was sent is left out). */
function useStepIds(runId: string, on: boolean): string[] {
  const ids = useThreadDetailStore((s) => {
    if (!on) return "";
    const d = s.details[runId]?.data;
    if (!d) return "";
    return d.rootIds.filter((id) => d.items[id] && d.items[id]!.kind.type !== "user_message").join("\n");
  });
  return ids ? ids.split("\n") : [];
}

/** What a helper is asking, with the answers, so it can be settled from the panel. */
function Ask({ item, more }: { item: Item; more: number }) {
  const k = item.kind;
  const requestId = k.type === "approval" || k.type === "question" ? k.request_id : "";
  const { busy, error } = useSending(requestId);
  // A question or a plan is answered on its own card.
  if (k.type !== "approval" || k.request.type === "plan") return <ItemRow threadId={item.thread_id} itemId={item.id} />;
  return (
    <div className="rounded-md border border-warning-border bg-warning-soft px-2 py-1.5">
      <p className="text-xs text-warning-text">
        It asks to:
        {more > 0 ? <span className="ml-1 text-fg-subtle">(+{more} more)</span> : null}
      </p>
      <p className="mt-0.5 font-mono text-xs break-words text-fg">{requestSummary(k.request)}</p>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
          <Button size="sm" variant="primary" loading={busy} onClick={() => void sendDecision(item, requestId, { type: "approve" })}>
            Approve
          </Button>
          <Button size="sm" disabled={busy} title={forTeamExplanation(k.request) ?? undefined} onClick={() => void sendDecision(item, requestId, { type: "approve_for_team" })}>
            Always for the team
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void sendDecision(item, requestId, { type: "deny", message: null })}>
            Deny
          </Button>
      </div>
      {error ? <p className="mt-1 text-xs text-danger-text">{error}</p> : null}
    </div>
  );
}

/** "last step just now", "last step 3m ago". */
function lastStep(at: number): string {
  const ago = shortAgo(at);
  return `last step ${ago === "now" ? "just now" : `${ago} ago`}`;
}

function RunCard({ run }: { run: Thread }) {
  useThreadDetail(run.id);
  const providers = useProviders();
  const provider = providers.find((p) => p.id === run.provider_id);
  const facts = useRunFacts(run.id);
  const state = runState(run, facts.lastTurn);
  const live = state === "working" || state === "needs_you";
  const open = useOpenRequests(run.id);
  const [showWork, setShowWork] = useState(false);
  const asking = open[0]?.id;
  const stepIds = useStepIds(run.id, showWork).filter((id) => id !== asking);
  // Asked for from the chat: bring it into view, with its work open.
  const card = useRef<HTMLLIElement>(null);
  const asked = useTeamFocus((s) => (s.runId === run.id ? s.n : 0));
  useEffect(() => {
    if (!asked) return;
    setShowWork(true);
    card.current?.scrollIntoView({ block: "start" });
    // Done with: opening the panel again later starts as usual.
    useTeamFocus.setState({ runId: null });
  }, [asked]);
  const used = usageText(facts.usage);
  // Sent back with more to do: the card says what that is, not only what it was first given.
  const again = facts.turns > 1 ? facts.round : null;
  const task = again?.asked || run.helper?.task;
  const own = run.workspace.kind === "worktree" && !!run.workspace.branch;
  // The clock of a run that is working moves on.
  const [, tick] = useState(0);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => tick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [live]);

  return (
    <li ref={card} className={cn("rounded-lg border bg-surface px-3 py-2", state === "needs_you" ? "border-warning-border" : "border-border")} data-team-run={run.id}>
      <div className="flex min-w-0 items-center gap-2">
        {state === "working" ? (
          <Spinner size="xs" label="Working" />
        ) : (
          <Badge tone={state === "needs_you" ? "warning" : state === "failed" ? "danger" : state === "done" ? "success" : "neutral"}>{run.helper?.in_review && state === "done" ? "Being checked" : STATE_WORDS[state]}</Badge>
        )}
        <span className="min-w-0 truncate text-sm font-medium text-fg">{helperTask(run)}</span>
        <span className="min-w-0 truncate text-xs text-fg-subtle">
          {run.helper?.name} · {provider?.name ?? run.provider_id}
          {run.model ? ` · ${run.model}` : ""}
        </span>
        <span className="ml-auto shrink-0 text-xs text-fg-subtle" title={live ? (again ? "How long it has been on this round" : "How long it has been working") : "When it last worked"}>
          {live ? duration(facts.round ? Math.max(0, Date.now() - facts.round.started) : facts.took) : shortAgo(run.updated_at)}
        </span>
        {live ? <IconButton size="xs" label={`Stop ${run.helper?.name ?? "the helper"}`} icon={<CircleStop />} onClick={() => void stop(run.id)} /> : null}
      </div>
      {task && task !== helperTask(run) ? (
        <p className="mt-1 line-clamp-3 text-xs whitespace-pre-wrap text-fg-muted" title={task}>
          {again ? <span className="font-medium text-fg">Round {facts.turns}: </span> : null}
          {task}
        </p>
      ) : null}
      {state === "working" && facts.round ? (
        <p className="mt-1 flex min-w-0 items-baseline gap-1.5 text-xs text-fg-subtle">
          <span className="min-w-0 truncate" title={facts.round.doing}>
            {facts.round.doing}
          </span>
          <span className="shrink-0 tabular-nums">· {facts.round.busy ? `for ${duration(Math.max(0, Date.now() - facts.round.since))}` : lastStep(facts.round.since)}</span>
        </p>
      ) : null}
      {open[0] ? (
        <div className="mt-1.5">
          <Ask item={open[0]} more={open.length - 1} />
        </div>
      ) : null}
      {!live && facts.said ? (
        <div className="mt-1.5 max-h-40 overflow-auto rounded-md bg-canvas px-2 py-1 text-xs">
          <Markdown className="text-xs [&_li]:text-xs [&_p]:my-0.5 [&_p]:text-xs">{facts.said}</Markdown>
        </div>
      ) : null}
      <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-fg-subtle">
        <button
          type="button"
          className="flex items-center gap-0.5 rounded-xs hover:text-fg focus-ring"
          aria-expanded={showWork}
          onClick={() => setShowWork((v) => !v)}
        >
          <ChevronRight className={cn("size-3 transition-transform", showWork && "rotate-90")} aria-hidden />
          {facts.steps ? plural(facts.steps, "step") : "Its work"}
        </button>
        {facts.turns > 1 ? <span title="How many times it was given something to do: its task and what followed">{plural(facts.turns, "round")}</span> : null}
        {(!live || again) && facts.took ? <span title="How long it worked in all">{duration(facts.took)}{again ? " in all" : ""}</span> : null}
        {used ? <span title="What this helper used">{used}</span> : null}
        {own ? (
          <span className="min-w-0 truncate font-mono" title={`It works in a copy of the project of its own, on this branch (${run.workspace.path}). Its work reaches your folder when it is merged.`}>
            {run.workspace.branch}
          </span>
        ) : facts.turns ? (
          <span title="What it changed is in the thread's own folder">in your folder</span>
        ) : null}
      </div>
      {showWork ? (
        <div className="mt-1.5 flex flex-col gap-0.5 border-l-2 border-border pl-2">
          {stepIds.length ? stepIds.map((id) => <ItemRow key={id} threadId={run.id} itemId={id} />) : <p className="text-xs text-fg-subtle">Nothing yet.</p>}
        </div>
      ) : null}
    </li>
  );
}

/** What all of a thread's helper runs used, of the runs whose detail is loaded. */
function useTotalUsage(runIds: string[]): string | null {
  const key = runIds.join("\n");
  const packed = useThreadDetailStore((s) => {
    const all: (Usage | null)[] = [];
    for (const id of key ? key.split("\n") : []) {
      const d = s.details[id]?.data;
      if (d) for (const t of Object.values(d.turns)) all.push(t.usage ?? null);
    }
    return JSON.stringify(sumUsage(all));
  });
  return usageText(JSON.parse(packed) as Usage | null);
}

function Roster({ team, busy, projectId }: { team: Helper[]; busy: Record<string, number>; projectId: string }) {
  const providers = useProviders();
  return (
    <section aria-label="The team">
      <div className="mb-1 flex items-center gap-2">
        <h3 className="text-xs font-medium text-fg-muted">The team</h3>
        <a href={href({ name: "project-setup", projectId })} title="Choose this project's orchestrator, helpers and their models" className="ml-auto flex items-center gap-1 rounded-xs text-xs text-fg-subtle hover:text-fg focus-ring">
          <Settings className="size-3" aria-hidden />
          Change
        </a>
      </div>
      <ul className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border">
        {team.map((h) => {
          const provider = providers.find((p) => p.id === h.provider_id);
          const n = busy[h.name] ?? 0;
          return (
            <li key={h.name} className="px-3 py-1.5">
              <div className="flex min-w-0 items-center gap-2 text-xs">
                <span className="shrink-0 font-medium text-fg">{h.name}</span>
                <span className="min-w-0 truncate text-fg-subtle">
                  {provider?.name ?? h.provider_id}
                  {h.model ? ` · ${h.model}` : ""}
                </span>
                {provider && !provider.installed ? <Badge tone="warning">Not installed</Badge> : null}
                <span className={cn("ml-auto shrink-0", n ? "text-fg" : "text-fg-subtle")}>{n ? (n === 1 ? "working" : `${n} working`) : "free"}</span>
              </div>
              {h.description ? <p className="mt-0.5 line-clamp-2 text-[11px] text-fg-subtle">{h.description}</p> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * What the team of a thread may do without asking, read again whenever something the team
 * asked is answered (`stamp` changes then).
 */
function useGrants(threadId: string, stamp: string): [TeamGrant[], (key: string | null) => void] {
  const [grants, setGrants] = useState<TeamGrant[]>([]);
  useEffect(() => {
    let live = true;
    call("team.grants", { thread_id: threadId })
      .then((r) => live && setGrants(r.grants))
      .catch(() => live && setGrants([]));
    return () => {
      live = false;
    };
  }, [threadId, stamp]);
  const revoke = (key: string | null) => {
    call("team.revoke", { thread_id: threadId, key })
      .then((r) => setGrants(r.grants))
      .catch((e) => toast.error("Couldn't take that back", { description: errorMessage(e) }));
  };
  return [grants, revoke];
}

function Grants({ grants, revoke }: { grants: TeamGrant[]; revoke: (key: string | null) => void }) {
  if (!grants.length) return null;
  return (
    <section aria-label="Allowed without asking">
      <div className="mb-1 flex items-center gap-2">
        <h3 className="text-xs font-medium text-fg-muted">The team does not ask before</h3>
        {grants.length > 1 ? (
          <button type="button" className="ml-auto rounded-xs text-xs text-fg-subtle hover:text-fg focus-ring" onClick={() => revoke(null)}>
            Ask about everything again
          </button>
        ) : null}
      </div>
      <ul className="flex flex-wrap gap-1">
        {grants.map((g) => (
          <li key={g.key} className="flex items-center gap-0.5 rounded-md border border-border bg-surface py-0.5 pr-0.5 pl-1.5 text-xs">
            <span className={g.key.startsWith("cmd:") ? "font-mono" : undefined}>{g.words}</span>
            <IconButton size="xs" label={`Ask again before ${g.words}`} icon={<X />} onClick={() => revoke(g.key)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The team beside the chat: every task the thread's agent handed out (who has it, how it
 * stands, what it said, what it used), what waits for the person, and who is on the team.
 * The agent in the chat coordinates; this is where the work is watched.
 */
export function TeamPanel({ threadId }: { threadId: string | null }) {
  const thread = useThread(threadId ?? "");
  const team = useTeam(thread);
  const ids = useHelperRunIds(threadId);
  const key = useThreadsStore((s) => ids.map((id) => `${id}:${s.byId[id]?.status ?? ""}:${s.byId[id]?.updated_at ?? 0}`).join("\n"));
  const total = useTotalUsage(ids);
  // Answers change what is allowed: the thread's own and its helpers' moves are the cue.
  const own = useThreadsStore((s) => (threadId ? `${s.byId[threadId]?.status ?? ""}:${s.byId[threadId]?.updated_at ?? 0}` : ""));
  const [grants, revoke] = useGrants(threadId ?? "", `${key}|${own}`);
  if (!threadId || !thread) return <EmptyState icon={<Users />} title="No thread open" description="Open a thread to see its team." />;
  const byId = useThreadsStore.getState().byId;
  const runs = (key ? ids : []).flatMap((id) => byId[id] ?? []);
  const live = runs.filter((r) => r.status === "running" || r.status === "needs_you");
  const waiting = runs.filter((r) => r.status === "needs_you").length;
  const busy: Record<string, number> = {};
  for (const r of live) if (r.helper) busy[r.helper.name] = (busy[r.helper.name] ?? 0) + 1;
  // What needs the person first, then what is working, then the rest, newest first.
  const rank = (r: Thread) => (r.status === "needs_you" ? 0 : r.status === "running" ? 1 : 2);
  const ordered = [...runs].sort((a, b) => rank(a) - rank(b) || b.updated_at - a.updated_at);

  if (!team.length && !runs.length) {
    return (
      <EmptyState
        icon={<Users />}
        title="No team yet"
        description="Add helpers, each run by the agent and model you choose. The agent you talk to then hands them the work and stays free to talk."
        action={
          <a href={href({ name: "project-setup", projectId: thread.project_id })} className="rounded-md border border-border px-3 py-1.5 text-sm text-fg hover:bg-surface-hover focus-ring">
            Set up a team
          </a>
        }
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-3" aria-label="Team">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted" role="status">
        <span className="font-medium text-fg">{live.length ? `${plural(live.length, "helper")} working` : runs.length ? "Nobody is working" : "No tasks handed out yet"}</span>
        {waiting ? <Badge tone="warning">{waiting === 1 ? "1 needs you" : `${waiting} need you`}</Badge> : null}
        {total ? <span title="What all the helpers in this thread have used">{total}</span> : null}
        {live.length > 1 ? (
          <button type="button" className="ml-auto rounded-xs text-fg-subtle hover:text-fg focus-ring" onClick={() => live.forEach((r) => void stop(r.id))}>
            Stop all
          </button>
        ) : null}
      </div>
      {ordered.length ? (
        <ul className="flex flex-col gap-2" aria-label="Tasks handed out">
          {ordered.map((r) => (
            <RunCard key={r.id} run={r} />
          ))}
        </ul>
      ) : (
        <p className="text-xs text-fg-subtle">Tell the agent what you want built. The tasks it hands to the team show up here as they start.</p>
      )}
      <Grants grants={grants} revoke={revoke} />
      {team.length ? <Roster team={team} busy={busy} projectId={thread.project_id} /> : null}
      <div>
        <h3 className="mb-1.5 text-xs font-medium text-fg">Project memory</h3>
        <MapCard projectId={thread.project_id} compact />
      </div>
      <div>
        <h3 className="mb-1.5 text-xs font-medium text-fg">How you want things done</h3>
        <Preferences projectId={thread.project_id} compact />
      </div>
    </div>
  );
}
