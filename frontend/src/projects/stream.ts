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
import type { Gate, Step, Turn } from "@/api/projects";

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
}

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
};

/** Output kept per command on the page. The whole of it stays on the computer. */
export const MAX_OUTPUT_CHARS = 60_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type StreamEvent = { ev: string } & Record<string, any>;

function tail(text: string): string {
  return text.length > MAX_OUTPUT_CHARS ? text.slice(-MAX_OUTPUT_CHARS) : text;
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
      const output = { ...state.output };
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
      };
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
      const steps = { ...state.steps, [e.turn]: [...have, step].sort((a, b) => a.seq - b.seq) };
      let { gates, writing } = state;
      if (step.kind === "gate") {
        const id = String(step.payload.gate_id);
        if (!gates.some((g) => g.id === id)) gates = [...gates, { id, turn_id: e.turn, kind: step.payload.kind, status: "pending", payload: step.payload }];
      }
      if (step.kind === "model" && writing[e.turn]) {
        writing = { ...writing };
        delete writing[e.turn];
      }
      return { ...state, steps, gates, writing };
    }
    case "out":
      return { ...state, output: { ...state.output, [e.request_id]: tail((state.output[e.request_id] ?? "") + e.d) } };
    case "delta":
      return { ...state, writing: { ...state.writing, [e.turn]: (state.writing[e.turn] ?? "") + e.text } };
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

  useEffect(() => {
    if (!threadId) return;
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
      const after = cursor(latest.current);
      return fetch(`${API_BASE_URL}/projects/threads/${threadId}/events${after ? `?after=${after}` : ""}`, {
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
  }, [threadId]);

  return state;
}
