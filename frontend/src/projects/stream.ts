/**
 * The live stream of one project conversation
 * (``GET /api/projects/threads/{id}/events``).
 *
 * The server first says how things stand ("hello"), then sends every stored
 * step after the last one this page has, then follows live: each step as it
 * is stored, a running command's output as it is printed, the model's words
 * as they arrive, the budget, and the computer coming and going.
 *
 * ``reduce`` is the whole of what the page knows, as a pure function of the
 * events, so it can be tested without a network. The hook only connects,
 * reconnects (saying which step it has, so nothing is replayed twice and
 * nothing is missed), and feeds events in.
 *
 * ``fetch`` rather than ``EventSource`` because auth is a bearer token in
 * memory (the Notes and Rooms pattern).
 */
import { useEffect, useReducer, useRef } from "react";

import { API_BASE_URL, authHeader, refreshAccessToken } from "@/api/client";
import type { Agent, Ask, Gate, Job, Step, Turn } from "@/api/projects";

export interface Work {
  /** False until the first "hello" (and again while reconnecting). */
  connected: boolean;
  /** The stream said the thread isn't there (deleted, or not yours). */
  gone: boolean;
  turns: Turn[];
  steps: Record<string, Step[]>;
  gates: Gate[];
  online: boolean;
  /** When the computer went away (ISO time); null while it is connected or when that isn't known. */
  awaySince: string | null;
  spentMicros: number;
  budgetMicros: number;
  /** A running command's output so far, by the request it belongs to. */
  output: Record<string, string>;
  /** What the model is writing right now, by prompt. */
  writing: Record<string, string>;
  /** With a crew: every job of these prompts, and every agent that worked one. */
  jobs: Job[];
  agents: Agent[];
  /** Decisions asked of the owner: every open one of the project, and those asked in this conversation. */
  asks: Ask[];
  /** Files on their way into the project folder right now: by prompt, then by ``putKey``. Live only, never stored. */
  puts: Record<string, Record<string, PutProgress>>;
}

/** How much of a file being put in the project has been sent to the computer so far. */
export interface PutProgress {
  sent: number;
  size: number;
}

/** The live, unstored event that says how far a put has got (between the ``put`` and ``put_done`` steps). */
export interface PutEvent {
  ev: "put";
  /** The prompt it belongs to. */
  turn: string;
  /** The attachment, and the message it came with (``prompt``, or a later message's id). */
  att: string;
  src: string;
  /** Bytes sent so far, of how many. */
  sent: number;
  size: number;
}

/** One put, among a prompt's: the message it came with and the attachment. */
export const putKey = (src: unknown, att: unknown): string => `${String(src ?? "")}|${String(att ?? "")}`;

export const EMPTY: Work = {
  connected: false,
  gone: false,
  turns: [],
  steps: {},
  gates: [],
  online: false,
  awaySince: null,
  spentMicros: 0,
  budgetMicros: 0,
  output: {},
  writing: {},
  jobs: [],
  agents: [],
  asks: [],
  puts: {},
};

/** Output kept per command on the page. The whole of it stays on the computer. */
export const MAX_OUTPUT_CHARS = 60_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type StreamEvent = { ev: string } & Record<string, any>;

function tail(text: string): string {
  return text.length > MAX_OUTPUT_CHARS ? text.slice(-MAX_OUTPUT_CHARS) : text;
}

/** The step that ends a command's live output: its answer is stored, and the live text is never read again. */
const ENDS_OUTPUT = new Set(["result", "check_part"]);

/** ``steps`` with ``step`` in its place: appended when it is the newest (the usual case), sorted in otherwise. */
export function withStep(steps: Step[], step: Step): Step[] {
  const last = steps[steps.length - 1];
  if (!last || step.seq > last.seq) return [...steps, step];
  return [...steps, step].sort((a, b) => a.seq - b.seq);
}

/** ``output`` without the live text of commands that have ended (their answer is in a step). */
function unfinishedOutput(output: Record<string, string>, steps: Iterable<Step[]>): Record<string, string> {
  const ended = new Set<string>();
  for (const list of steps) for (const s of list) if (ENDS_OUTPUT.has(s.kind) && s.request_id) ended.add(s.request_id);
  const out: Record<string, string> = {};
  for (const [id, text] of Object.entries(output)) if (!ended.has(id)) out[id] = text;
  return out;
}

/** ``output`` without this step's command, if the step ends it. The same object when there is nothing to take out. */
function dropEnded(output: Record<string, string>, step: Step): Record<string, string> {
  if (!ENDS_OUTPUT.has(step.kind) || !step.request_id || !(step.request_id in output)) return output;
  const rest = { ...output };
  delete rest[step.request_id];
  return rest;
}

export function reduce(state: Work, e: StreamEvent | { ev: "_lost" } | { ev: "_gone" }): Work {
  switch (e.ev) {
    case "_lost":
      return { ...state, connected: false };
    case "_gone":
      return { ...state, connected: false, gone: true };
    case "hello":
    case "turns": {
      const live = (e.live ?? []) as { turn: string; request_id: string | null; out: string; text: string }[];
      // Only commands still going keep their live text: an ended one's answer is in its step.
      const output = unfinishedOutput(state.output, Object.values(state.steps));
      const writing: Record<string, string> = {};
      for (const l of live) {
        if (l.request_id) output[l.request_id] = l.out;
        if (l.text) writing[l.turn] = l.text;
      }
      return {
        ...state,
        connected: true,
        gone: false,
        turns: e.turns as Turn[],
        gates: e.gates as Gate[],
        online: e.online === true,
        awaySince: e.online === true ? null : typeof e.away_since === "string" ? e.away_since : state.awaySince,
        spentMicros: e.spent_micros ?? state.spentMicros,
        budgetMicros: e.budget_micros ?? state.budgetMicros,
        output,
        writing,
        jobs: Array.isArray(e.jobs) ? (e.jobs as Job[]) : state.jobs,
        agents: Array.isArray(e.agents) ? (e.agents as Agent[]) : state.agents,
        asks: Array.isArray(e.asks) ? (e.asks as Ask[]) : state.asks,
      };
    }
    case "ask": {
      const ask = e.ask as Ask;
      if (!ask || typeof ask.id !== "string") return state;
      const known = state.asks.some((a) => a.id === ask.id);
      return { ...state, asks: known ? state.asks.map((a) => (a.id === ask.id ? ask : a)) : [...state.asks, ask].sort((a, b) => a.n - b.n) };
    }
    case "job": {
      const job = e.job as Job;
      const known = state.jobs.some((j) => j.id === job.id);
      return { ...state, jobs: known ? state.jobs.map((j) => (j.id === job.id ? job : j)) : [...state.jobs, job] };
    }
    case "crew_agent": {
      const who = e.who as Agent;
      const known = state.agents.some((a) => a.id === who.id);
      return { ...state, agents: known ? state.agents.map((a) => (a.id === who.id ? who : a)) : [...state.agents, who] };
    }
    case "turn": {
      const turn = e.turn as Turn;
      const known = state.turns.some((t) => t.id === turn.id);
      const turns = known ? state.turns.map((t) => (t.id === turn.id ? turn : t)) : [...state.turns, turn].sort((a, b) => a.seq - b.seq);
      // A question is answered once its prompt moves on.
      const gates = turn.status === "paused" ? state.gates : state.gates.filter((g) => g.turn_id !== turn.id);
      return { ...state, turns, gates };
    }
    case "step": {
      const step = e.step as Step;
      const have = state.steps[e.turn] ?? [];
      if (have.some((s) => s.seq === step.seq)) return state;
      const steps = { ...state.steps, [e.turn]: withStep(have, step) };
      const output = dropEnded(state.output, step);
      let { gates, writing } = state;
      if (step.kind === "gate") {
        const id = String(step.payload.gate_id);
        if (!gates.some((g) => g.id === id)) gates = [...gates, { id, turn_id: e.turn, kind: step.payload.kind, status: "pending", payload: step.payload }];
      }
      if (step.kind === "model" && writing[e.turn]) {
        writing = { ...writing };
        delete writing[e.turn];
      }
      // A put that has ended (either way) is no longer on its way.
      let { puts } = state;
      const key = putKey(step.payload?.src, step.payload?.att);
      if (step.kind === "put_done" && puts[e.turn]?.[key]) {
        const rest = { ...puts[e.turn] };
        delete rest[key];
        puts = { ...puts, [e.turn]: rest };
      }
      return { ...state, steps, gates, writing, puts, output };
    }
    case "out":
      return { ...state, output: { ...state.output, [e.request_id]: tail((state.output[e.request_id] ?? "") + e.d) } };
    case "delta":
      return { ...state, writing: { ...state.writing, [e.turn]: (state.writing[e.turn] ?? "") + e.text } };
    case "put": {
      const p = e as unknown as PutEvent;
      if (typeof p.turn !== "string" || typeof p.att !== "string" || !Number.isFinite(p.sent) || !Number.isFinite(p.size)) return state;
      const key = putKey(p.src, p.att);
      // Its end may already be here (events can cross): then it is not on its way any more.
      if ((state.steps[p.turn] ?? []).some((s) => s.kind === "put_done" && putKey(s.payload?.src, s.payload?.att) === key)) return state;
      const size = Math.max(0, p.size);
      return { ...state, puts: { ...state.puts, [p.turn]: { ...state.puts[p.turn], [key]: { sent: Math.max(0, Math.min(p.sent, size || p.sent)), size } } } };
    }
    case "spend":
      return { ...state, spentMicros: e.spent_micros, budgetMicros: e.budget_micros };
    case "computer":
      return { ...state, online: e.online === true, awaySince: e.online === true ? null : typeof e.since === "string" ? e.since : (state.awaySince ?? new Date().toISOString()) };
    default:
      return state;
  }
}

/** ``"<prompt number>.<step number>"`` of the newest step the page has. */
export function cursor(state: Work): string | null {
  for (let i = state.turns.length - 1; i >= 0; i--) {
    const steps = state.steps[state.turns[i].id];
    if (steps && steps.length) return `${state.turns[i].seq}.${steps[steps.length - 1].seq}`;
  }
  return null;
}

const BASE_RETRY_MS = 1000;
const MAX_RETRY_MS = 15_000;
const STALL_MS = 50_000; // the server pings every 20 s

export function useThreadStream(threadId: string | null): Work {
  const [state, dispatch] = useReducer(reduce, EMPTY);
  const latest = useRef(state);
  latest.current = state;
  useFollow(threadId ? `/projects/threads/${threadId}/events` : null, () => cursor(latest.current), dispatch);
  return state;
}

// ------------------------------------------------------------------ one agent's own stream

/** What an agent's page knows: the agent and its job, every step it took, and what is in flight. */
export interface AgentWork {
  connected: boolean;
  gone: boolean;
  who: Agent | null;
  job: Job | null;
  steps: Step[];
  output: Record<string, string>;
  writing: string;
}

export const NO_AGENT: AgentWork = { connected: false, gone: false, who: null, job: null, steps: [], output: {}, writing: "" };

export function reduceAgent(state: AgentWork, e: StreamEvent | { ev: "_lost" } | { ev: "_gone" }): AgentWork {
  switch (e.ev) {
    case "_lost":
      return { ...state, connected: false };
    case "_gone":
      return { ...state, connected: false, gone: true };
    case "hello": {
      const live = e.live as { request_id: string | null; out: string; text: string } | null;
      return {
        ...state,
        connected: true,
        gone: false,
        who: e.who as Agent,
        job: (e.job as Job | null) ?? null,
        output: live?.request_id ? { ...unfinishedOutput(state.output, [state.steps]), [live.request_id]: live.out } : unfinishedOutput(state.output, [state.steps]),
        writing: live?.text ?? "",
      };
    }
    case "who":
      return { ...state, who: e.who as Agent };
    case "job":
      return { ...state, job: e.job as Job };
    case "step": {
      const step = e.step as Step;
      if (state.steps.some((s) => s.seq === step.seq)) return state;
      return { ...state, steps: withStep(state.steps, step), writing: step.kind === "model" ? "" : state.writing, output: dropEnded(state.output, step) };
    }
    case "out":
      return { ...state, output: { ...state.output, [e.request_id]: tail((state.output[e.request_id] ?? "") + e.d) } };
    case "delta":
      return { ...state, writing: state.writing + e.text };
    default:
      return state;
  }
}

export function useAgentStream(agentId: string | null): AgentWork {
  const [state, dispatch] = useReducer(reduceAgent, NO_AGENT);
  const latest = useRef(state);
  latest.current = state;
  useFollow(
    agentId ? `/projects/agents/${agentId}/events` : null,
    () => {
      const steps = latest.current.steps;
      return steps.length ? String(steps[steps.length - 1].seq) : null;
    },
    dispatch
  );
  return state;
}

/** Connect to a stream and keep it: reconnect saying what the page already has, so nothing is replayed twice and nothing is missed. */
function useFollow(path: string | null, after: () => string | null, dispatch: (e: StreamEvent | { ev: "_lost" } | { ev: "_gone" }) => void): void {
  const afterRef = useRef(after);
  afterRef.current = after;
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    let controller: AbortController | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let lastByte = Date.now();
    const watchdog = setInterval(() => {
      if (controller && Date.now() - lastByte > STALL_MS) {
        lastByte = Date.now();
        controller.abort();
      }
    }, 10_000);

    const open = () => {
      const have = afterRef.current();
      return fetch(`${API_BASE_URL}${path}${have ? `?after=${have}` : ""}`, {
        method: "GET",
        headers: { ...authHeader(), Accept: "text/event-stream" },
        signal: controller?.signal,
      });
    };

    const connect = async () => {
      if (cancelled) return;
      controller = new AbortController();
      lastByte = Date.now();
      try {
        let resp = await open();
        if (resp.status === 401 && (await refreshAccessToken())) resp = await open();
        if (resp.status === 404) {
          dispatch({ ev: "_gone" });
          return;
        }
        if (!resp.ok || !resp.body) throw new Error(`stream failed (${resp.status})`);
        attempt = 0;
        const reader = resp.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        while (!cancelled) {
          const { value, done } = await reader.read();
          if (done) break;
          lastByte = Date.now();
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const data = frame
              .split("\n")
              .filter((l) => l.startsWith("data:"))
              .map((l) => l.slice(5).trimStart())
              .join("\n");
            if (!data) continue;
            try {
              dispatch(JSON.parse(data) as StreamEvent);
            } catch {
              // A malformed frame shouldn't end the stream.
            }
          }
        }
      } catch {
        // Expected: navigation, sleep, no connection.
      }
      if (cancelled) return;
      dispatch({ ev: "_lost" });
      attempt += 1;
      retry = setTimeout(() => {
        retry = null;
        void connect();
      }, Math.min(BASE_RETRY_MS * 2 ** (attempt - 1), MAX_RETRY_MS));
    };
    void connect();

    // A phone coming back to the tab: reconnect now rather than at the next retry.
    const onVisible = () => {
      if (document.visibilityState === "visible" && retry && !cancelled) {
        clearTimeout(retry);
        retry = null;
        void connect();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearInterval(watchdog);
      if (retry) clearTimeout(retry);
      document.removeEventListener("visibilitychange", onVisible);
      controller?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
}
