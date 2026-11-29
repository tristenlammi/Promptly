import type { Attached, SentState, Step, Turn, TurnState, TurnSummary } from "@/api/projects";

import { money } from "./words";

/**
 * Turning stored steps into what a person reads. Pure functions, no drawing:
 * ``work.tsx`` draws what these return.
 */

export interface Row {
  key: string;
  kind: "words" | "note" | "tool" | "command" | "message" | "asked" | "preview";
  /** For ``asked``: the decisions this step put to the owner (their ids), drawn as cards right here. */
  asks?: string[];
  /** For a message the owner sent while it worked: what became of it. */
  sent?: SentState;
  /** For a message: what was attached to it. */
  attachments?: Attached[];
  /** For a message: who it is from when not the owner in the project's own box (``orchestrator``, ``orchestrator_note``, ``owner``: to one agent). */
  from?: string;
  /** For a line written by code: which one (``paused_stuck``, ``retry``…). */
  note?: string;
  /** How many values that looked like secrets were hidden in what this step returned. */
  masked?: number;
  icon: "read" | "search" | "edit" | "run" | "check" | "note";
  text: string;
  /** Show ``text`` as code (a command). */
  code?: boolean;
  detail?: string;
  state: "running" | "ok" | "failed";
  error?: string;
  /** A finished command's output, as the computer cut it (start and end). */
  output?: string;
  /** For a running command: where its live output is kept. */
  requestId?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = Record<string, any>;

/** A command's output as kept: the start, a line saying what was left out, the end. */
export function joinOutput(data: Any): string {
  const head = typeof data.head === "string" ? data.head : "";
  const tail = typeof data.tail === "string" ? data.tail : "";
  const dropped = typeof data.dropped_chars === "number" ? data.dropped_chars : 0;
  if (!dropped) return head + tail;
  return `${head}\n[… ${dropped.toLocaleString("en-US")} characters in the middle were left out. The whole output is on your computer …]\n${tail}`;
}

function toolLine(name: string, args: Any): Pick<Row, "icon" | "text" | "code" | "kind"> {
  const path = typeof args.path === "string" ? args.path : "";
  switch (name) {
    case "read_file":
      return { kind: "tool", icon: "read", text: `Read ${path}` };
    case "read_files": {
      const files = Array.isArray(args.files) ? args.files : [];
      return { kind: "tool", icon: "read", text: files.length === 1 ? `Read ${files[0]?.path}` : `Read ${files.length} files` };
    }
    case "list_files":
      return { kind: "tool", icon: "read", text: path ? `Listed ${path}` : "Listed the folder" };
    case "search_files":
      return { kind: "tool", icon: "search", text: `Searched for "${String(args.query ?? "")}"` };
    case "write_file":
      return { kind: "tool", icon: "edit", text: `Wrote ${path}` };
    case "edit_file":
      return { kind: "tool", icon: "edit", text: `Changed ${path}` };
    case "run_command":
      return { kind: "command", icon: "run", text: String(args.command ?? ""), code: true };
    case "record_decision":
      return { kind: "tool", icon: "note", text: `Recorded a decision: ${String(args.text ?? "")}` };
    case "set_open_work":
      return { kind: "tool", icon: "note", text: "Updated the list of what is still to do" };
    // The live preview: the app shown to the owner in the Preview tab.
    case "preview_start":
      return {
        kind: "tool",
        icon: "run",
        text: typeof args.command === "string" ? `Started a preview: ${args.command}` : typeof args.port === "number" ? `Opened a preview of port ${args.port}` : "Opened a preview of the folder's pages",
      };
    case "preview_stop":
      return { kind: "tool", icon: "note", text: "Stopped the preview" };
    // The orchestrator's own tools: what it asked of the crew.
    case "start_jobs": {
      const jobs = Array.isArray(args.jobs) ? args.jobs : [];
      return { kind: "tool", icon: "note", text: jobs.length === 1 ? `Handed out a job: ${String(jobs[0]?.title ?? "")}` : `Handed out ${jobs.length} jobs` };
    }
    case "wait":
      return { kind: "tool", icon: "note", text: "Waited for the crew" };
    case "job_result":
      return { kind: "tool", icon: "read", text: `Looked at job ${String(args.job ?? "")}` };
    case "stop_job":
      return { kind: "tool", icon: "note", text: `Stopped job ${String(args.job ?? "")}` };
    case "rebrief_job":
      return { kind: "tool", icon: "note", text: `Gave job ${String(args.job ?? "")} new instructions` };
    case "tell_job":
      return { kind: "tool", icon: "note", text: `Passed a note to job ${String(args.job ?? "")}` };
    case "ask_owner": {
      const qs = Array.isArray(args.questions) ? args.questions : [];
      return { kind: "tool", icon: "note", text: qs.length === 1 ? `Asked you to decide: ${String(qs[0]?.title ?? "")}` : `Asked you to decide ${qs.length} things` };
    }
    case "give_verdict":
      return { kind: "tool", icon: "check", text: args.ok === true ? "Verdict: it looks right" : "Verdict: it has concerns" };
    default:
      return { kind: "tool", icon: "note", text: `Tried something that doesn't exist (${name})` };
  }
}

/** The slim line for a preview the AI started: what is being shown, and whether it answers yet. */
export function previewWords(data: Any): string {
  const what = typeof data.showing === "string" && data.showing ? data.showing : "the project";
  return data.listening === false ? `The AI started a preview of ${what}. Nothing is answering there yet.` : `The AI started a preview of ${what}.`;
}

/** What became of a message sent while the work was going, in a few words. */
export function sentWords(state: SentState, turn: Pick<Turn, "status">): string {
  switch (state) {
    case "read":
      return "Sent while it was working · read by the AI";
    case "new_prompt":
      return "Sent while it was working · the work finished first, so this was asked next";
    case "not_read":
      return "Sent while it was working · not read: the work was stopped first";
    default:
      return turn.status === "running"
        ? "Sent while it was working · the AI reads this before its next step"
        : turn.status === "failed"
          ? "Sent while it was working · not read yet: it is read if you press Continue"
          : "Sent while it was working · not read yet: it is read when the work carries on";
  }
}

/** Rows as the conversation shows them: the AI's words, what the owner sent and the
 *  decisions asked stand on their own; the step-by-step log between them is one
 *  group, shown as a single "N steps" line that opens. */
export type Part = { kind: "row"; row: Row } | { kind: "steps"; key: string; rows: Row[] };

export function parts(rows: Row[]): Part[] {
  const out: Part[] = [];
  for (const row of rows) {
    if (row.kind === "words" || row.kind === "message" || row.kind === "asked" || row.kind === "preview") {
      out.push({ kind: "row", row });
      continue;
    }
    const last = out[out.length - 1];
    if (last && last.kind === "steps") last.rows.push(row);
    else out.push({ kind: "steps", key: `g${row.key}`, rows: [row] });
  }
  // A stretch with nothing but lines written by code ("Saved the folder…") is short already: shown as it is.
  return out.flatMap((part): Part[] => (part.kind === "steps" && part.rows.every((r) => r.kind === "note") ? part.rows.map((row) => ({ kind: "row", row })) : [part]));
}

/** The one line a closed group of steps shows: how many, and what kind. */
export function stepsLine(rows: Row[]): string {
  const real = rows.filter((r) => r.kind !== "note");
  const hidden = rows.reduce((k, r) => k + (r.masked ?? 0), 0);
  const count = (pred: (r: Row) => boolean) => real.filter(pred).length;
  const n = (k: number, one: string, many: string) => (k ? `${k} ${k === 1 ? one : many}` : null);
  const failed = count((r) => r.state === "failed");
  const bits = [
    n(count((r) => r.kind === "tool" && (r.icon === "read" || r.icon === "search")), "look", "looks"),
    n(count((r) => r.kind === "tool" && r.icon === "edit"), "change", "changes"),
    n(count((r) => r.kind === "command" && r.icon === "run"), "command", "commands"),
    n(count((r) => r.icon === "check"), "check", "checks"),
    failed ? `${failed} didn't work` : null,
    hidden ? `${hidden} value${hidden === 1 ? "" : "s"} that looked like a secret hidden` : null,
  ].filter(Boolean);
  return `${real.length} step${real.length === 1 ? "" : "s"}${bits.length ? ` · ${bits.join(", ")}` : ""}`;
}

/** "Putting logo.png in the project… 40%": a file on its way into the folder. No number until the first piece has gone. */
export function puttingWords(name: string, progress?: { sent: number; size: number } | null): string {
  const pct = progress && progress.size > 0 ? Math.max(0, Math.min(100, Math.floor((progress.sent / progress.size) * 100))) : null;
  return `Putting ${name || "the file"} in the project…${pct === null ? "" : ` ${pct}%`}`;
}

/** Puts that have started and not ended, by attachment: what to say on that attachment's chip while it goes. */
export function openPuts(steps: Step[], turn: Pick<Turn, "status">, puts: Record<string, { sent: number; size: number }> = {}): Record<string, string> {
  if (turn.status !== "running") return {};
  const done = new Set(steps.filter((s) => s.kind === "put_done").map((s) => `${String(s.payload.src ?? "")}|${String(s.payload.att ?? "")}`));
  const out: Record<string, string> = {};
  for (const s of steps) {
    const key = `${String(s.payload.src ?? "")}|${String(s.payload.att ?? "")}`;
    if (s.kind === "put" && !done.has(key)) out[String(s.payload.att ?? "")] = puttingWords(String(s.payload.name ?? ""), puts[key]);
  }
  return out;
}

/** A prompt's steps as the rows a person reads, in order. ``puts``: how far each file on its way into the folder has got (live). */
export function activity(steps: Step[], turn: Pick<Turn, "status">, puts: Record<string, { sent: number; size: number }> = {}): Row[] {
  const results = new Map<string, Any>();
  const checkResults: Any[] = [];
  const checkParts = new Map<string, Any>();
  const sent = new Map<string, SentState>();
  for (const s of steps) {
    if (s.kind === "result" && s.request_id) results.set(s.request_id, s.payload);
    if (s.kind === "check_part" && s.request_id) checkParts.set(s.request_id, s.payload);
    if (s.kind === "check_result") checkResults.push(s.payload);
    if (s.kind === "steer_read") for (const id of (s.payload.ids ?? []) as string[]) sent.set(id, "read");
    if (s.kind === "steer_end") for (const id of (s.payload.ids ?? []) as string[]) sent.set(id, s.payload.outcome === "new_prompt" ? "new_prompt" : "not_read");
  }
  const live = turn.status === "running";
  const putDone = new Set(steps.filter((s) => s.kind === "put_done").map((s) => `${String(s.payload.src ?? "")}|${String(s.payload.att ?? "")}`));
  const rows: Row[] = [];
  let checks = 0;
  for (const s of steps) {
    const p = s.payload;
    const key = `${s.seq}`;
    if (s.kind === "model") {
      if (typeof p.text === "string" && p.text.trim()) rows.push({ key, kind: "words", icon: "note", text: p.text.trim(), state: "ok" });
    } else if (s.kind === "tool") {
      const line = toolLine(String(p.name), (p.args ?? {}) as Any);
      const r = s.request_id ? results.get(s.request_id) : undefined;
      // Paused or cut off with this step still open: it is picked up when the work carries on, so it has not failed.
      const held = turn.status === "paused" || turn.status === "interrupted";
      const row: Row = { key, ...line, state: r ? (r.ok ? "ok" : "failed") : live ? "running" : held ? "ok" : "failed", requestId: s.request_id ?? undefined };
      if (!r && !live) row.detail = held ? "not finished yet" : "not finished";
      if (r && !r.ok) row.error = r.code === "cancelled" ? "Stopped." : String(r.error ?? "It didn't work.");
      if (p.name === "ask_owner" && r && r.ok && Array.isArray(r.data?.asked)) {
        // The questions themselves: cards in the conversation, where they were asked.
        rows.push({ key, kind: "asked", icon: "note", text: line.text, state: "ok", asks: (r.data.asked as Any[]).map((a) => String(a.id)) });
        continue;
      }
      if (r && r.ok && typeof r.data?.masked === "number" && r.data.masked > 0) row.masked = r.data.masked;
      if (r && r.ok && line.kind === "command") {
        const d = (r.data ?? {}) as Any;
        row.output = joinOutput(d);
        row.detail = d.timed_out ? "ran out of time" : `exit ${d.exit}`;
        if (d.timed_out || d.exit !== 0) row.state = "failed";
      }
      rows.push(row);
      // The AI started a preview: one slim line in the conversation itself, with the way to open it.
      if (p.name === "preview_start" && r && r.ok && r.data?.open === true) rows.push({ key: `${key}p`, kind: "preview", icon: "run", text: previewWords((r.data ?? {}) as Any), state: "ok" });
    } else if (s.kind === "check") {
      // Each check command has its own answer; older records only had one for the round.
      const legacy = checkResults[checks++];
      const r = (s.request_id ? checkParts.get(s.request_id) : undefined) ?? (checkParts.size ? undefined : legacy);
      const of = typeof p.of === "number" && p.of > 1 ? ` (${p.index} of ${p.of})` : "";
      rows.push({
        key,
        kind: "command",
        icon: "check",
        text: `Promptly's check${of}: ${String(p.command)}`,
        state: r ? (r.passed ? "ok" : "failed") : live ? "running" : "failed",
        detail: r ? (r.passed ? "passed" : r.timed_out ? "ran out of time" : `did not pass (exit ${r.exit ?? "unknown"})`) : live ? undefined : "not finished",
        output: r ? String(r.tail ?? "") : undefined,
        requestId: s.request_id ?? undefined,
        masked: r && typeof r.masked === "number" && r.masked > 0 ? r.masked : undefined,
      });
    } else if (s.kind === "steer" && p.from === "decision") {
      // An answer to a decision: its card shows the choice. Here, only that the AI was given it.
      const state = sent.get(String(p.id)) ?? "waiting";
      const what = p.by === "default" ? "The recommended option was taken for you, and the AI was told" : "Your answer was given to the AI";
      rows.push({ key, kind: "note", icon: "note", text: `${what}${state === "read" ? "." : state === "waiting" ? ": it reads it before its next step." : "."}`, state: "ok", note: "decision_answer" });
    } else if (s.kind === "steer" && p.from === "owner_to_job") {
      // The owner wrote to one agent on its page: here, only that the orchestrator was told.
      rows.push({ key, kind: "note", icon: "note", text: `You wrote to job ${String(p.job ?? "")}'s agent directly. The orchestrator was told, so it doesn't work against it.`, state: "ok", note: "owner_to_job" });
    } else if (s.kind === "steer") {
      const state = sent.get(String(p.id)) ?? "waiting";
      // Sent by a head of the crew to one of its own team: under the head's name.
      const sender = typeof p.from_name === "string" && p.from_name.trim() ? p.from_name.trim() : "the orchestrator";
      const from = p.from === "orchestrator" ? `New instructions from ${sender}` : p.from === "orchestrator_note" ? `A note from ${sender}` : p.from === "owner" ? "From you, to this agent" : null;
      const when = state === "read" ? "read by the agent" : live ? "the agent reads this before its next step" : "not read: the job ended first";
      rows.push({
        key,
        kind: "message",
        icon: "note",
        text: String(p.text ?? ""),
        state: "ok",
        sent: state,
        detail: from ? `${from} · ${when}` : sentWords(state, turn),
        attachments: Array.isArray(p.attachments) ? (p.attachments as Attached[]) : undefined,
        from: typeof p.from === "string" ? p.from : undefined,
      });
    } else if (s.kind === "put") {
      // On its way into the folder: said while it goes, with how far it has got. Its end has a line of its own.
      const pk = `${String(p.src ?? "")}|${String(p.att ?? "")}`;
      if (live && !putDone.has(pk)) rows.push({ key, kind: "note", icon: "note", text: puttingWords(String(p.name ?? ""), puts[pk]), state: "running", note: "putting" });
    } else if (s.kind === "put_done") {
      rows.push({
        key,
        kind: "note",
        icon: "note",
        text: p.ok ? `Put ${String(p.name ?? "the file")} in the project at ${String(p.path ?? "")}.` : `${String(p.name ?? "The file")} couldn't be put in the project at ${String(p.path ?? "")}: ${String(p.error ?? "it didn't work")}`,
        state: "ok",
        note: p.ok ? "put" : "put_failed",
      });
    } else if (s.kind === "note") {
      rows.push({ key, kind: "note", icon: "note", text: String(p.text ?? ""), state: "ok", note: typeof p.code === "string" ? p.code : undefined });
    } else if (s.kind === "merge_check") {
      rows.push({
        key,
        kind: "note",
        icon: "check",
        text: p.passed ? "Promptly's check passed on this work combined with what landed before it." : "Promptly's check did not pass once this work was combined with what landed before it.",
        state: "ok",
      });
    } else if (s.kind === "checkpoint" && p.label === "before") {
      rows.push({ key, kind: "note", icon: "note", text: "Saved the folder as it was, so this work can be taken back.", state: "ok" });
    }
  }
  return rows;
}

export function stateTone(state: TurnState): "good" | "bad" | "plain" | "warn" {
  return state === "checked" ? "good" : state === "check_failed" || state === "failed" ? "bad" : state === "not_checked" ? "warn" : "plain";
}

/** The one claim about a finished prompt, in plain words. Decided by code on the server. */
export function headline(s: Pick<TurnSummary, "state" | "check" | "jobs">): { title: string; body: string } {
  if (s.jobs && s.state === "not_checked") {
    // A crew worked on it: each job has its own check, listed below. This line is about the folder as a whole.
    const landed = s.jobs.filter((j) => j.state === "landed").length;
    const builders = s.jobs.filter((j) => j.role === "builder").length;
    return {
      title: builders ? `${landed} of ${builders} job${builders === 1 ? "" : "s"} landed` : "Nothing was changed",
      body: "Each job's own check is listed below. The project has no check of its own, so nothing was run on the folder with all of the work together.",
    };
  }
  switch (s.state) {
    case "checked":
      return { title: "Checked: the check passed", body: "Promptly ran the project's check itself after the last change, and it passed." };
    case "check_failed":
      return s.check?.passed
        ? { title: "Not checked", body: "The check passed, but the folder changed afterwards, so it says nothing about how the folder is now." }
        : { title: "The check did not pass", body: "Promptly ran the project's check itself after the work, and it did not pass. Treat this work as unfinished." };
    case "not_checked":
      return { title: "Not checked", body: "No check command is set, so nothing was run to show this work is right. Whatever the AI says below is its own account." };
    case "stopped":
      return { title: "Stopped", body: "You stopped this before it finished. What was done up to then is in the folder." };
    default:
      return { title: "Didn't finish", body: "This stopped before the work was finished." };
  }
}

/** "6 steps · 2 files written · 1 command · 1,240 tokens · $0.03 · model". */
export function tally(s: TurnSummary, turn: Pick<Turn, "model">): string {
  const parts: string[] = [];
  const c = s.counts;
  if (s.jobs) {
    // With a crew the steps were taken by several models: the cost by model is shown above.
    parts.push(`${s.jobs.length} job${s.jobs.length === 1 ? "" : "s"}`);
    if (s.tokens) parts.push(`${(s.tokens.input + s.tokens.output).toLocaleString("en-US")} tokens`);
    if (typeof s.cost_micros === "number") parts.push(s.cost_micros > 0 ? money(s.cost_micros) : "$0.00");
    return parts.join(" · ");
  }
  if (c) {
    parts.push(`${c.model_calls} step${c.model_calls === 1 ? "" : "s"}`);
    if (c.edits) parts.push(`${c.edits} edit${c.edits === 1 ? "" : "s"}`);
    if (c.commands) parts.push(`${c.commands} command${c.commands === 1 ? "" : "s"}`);
  }
  if (s.tokens) parts.push(`${(s.tokens.input + s.tokens.output).toLocaleString("en-US")} tokens`);
  if (typeof s.cost_micros === "number") parts.push(s.cost_micros > 0 ? money(s.cost_micros) : "$0.00");
  const model = s.model ?? turn.model?.model_id;
  if (model) parts.push(model);
  return parts.join(" · ");
}

/** "1 value that looked like a secret was hidden…": said wherever something was masked. */
export function maskedWords(n: number, fromAi = true): string {
  const what = n === 1 ? "1 value that looked like a secret was hidden here" : `${n} values that looked like secrets were hidden here`;
  return fromAi ? `${what}, from the AI too. The real value is still in the file on your computer.` : `${what}. Open the file on your computer to see it.`;
}

/** "since 14:32 (12 minutes)": how long a computer has been away, exactly. */
export function awayFor(since: string | null | undefined, now: number = Date.now()): { at: string; long: string; minutes: number } | null {
  if (!since) return null;
  const then = new Date(since).getTime();
  if (!Number.isFinite(then)) return null;
  const minutes = Math.max(0, Math.floor((now - then) / 60_000));
  const sameDay = new Date(then).toDateString() === new Date(now).toDateString();
  const at = new Date(then).toLocaleString(undefined, sameDay ? { timeStyle: "short" } : { dateStyle: "medium", timeStyle: "short" });
  const long =
    minutes < 1 ? "less than a minute" : minutes < 60 ? `${minutes} minute${minutes === 1 ? "" : "s"}` : `${Math.floor(minutes / 60)} hour${Math.floor(minutes / 60) === 1 ? "" : "s"}${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
  return { at, long, minutes };
}

/** After this long away during a run, the page stops saying "reconnecting" and says since when. */
export const AWAY_HONEST_MINUTES = 3;

/** The heading over a pause the run chose itself. */
export function pausedTitle(reason: string | null): string | null {
  if (reason === "decision") return "Waiting on you";
  switch (reason) {
    case "stuck":
      return "Paused: it seems to be going in circles";
    case "tools":
      return "Paused: this model isn't using its tools";
    case "ceiling":
      return "Paused after a very long run";
    default:
      return null;
  }
}

export function pausedWords(turn: Pick<Turn, "status" | "pause_reason">): string {
  if (turn.status === "interrupted") {
    return turn.pause_reason === "resume_limit"
      ? "The server restarted during this work more than twice, so it won't start again by itself."
      : "The server restarted while this was being worked on. It carries on by itself once your computer is connected.";
  }
  switch (turn.pause_reason) {
    case "budget":
      return "The project's budget is used up.";
    case "steps":
      return "This has taken a lot of steps without finishing, so it paused to ask before spending more.";
    case "stuck":
      return "The AI seems to be going in circles, so it was paused before spending more. Press Continue to let it keep trying, send it a message saying what to try instead, or stop here.";
    case "tools":
      return "This model isn't using its tools, so nothing is getting done. Choose another model for this project (under the message box), then press Continue.";
    case "ceiling":
      return "This has taken a very large number of steps in one go, so it paused to ask (a guard against work that never ends). Press Continue to let it carry on.";
    case "limit":
      return "Your account's AI limit was reached, so this is paused.";
    case "decision":
      return "Waiting on you: nothing more can be done until you answer the open decisions. Nothing is being spent while it waits.";
    case "computer_paused":
      return "Work is paused on your computer: Pause was pressed in Promptly Desktop there. Resume it there and this carries on. Press Continue here if it doesn't start by itself.";
    default:
      return "This is paused.";
  }
}

// ------------------------------------------------------------------ one prompt, quietly

/** The result's state chip: a few words and how it looks. Red only for what needs the owner. */
export function resultChip(s: Pick<TurnSummary, "state" | "check" | "jobs">): { label: string; tone: "good" | "warn" | "bad" | "plain" } {
  const ran = !!s.check && (s.check.ran ?? 0) > 0;
  if (s.jobs && s.jobs.length) {
    const builders = s.jobs.filter((j) => j.role === "builder");
    const landed = builders.filter((j) => j.state === "landed").length;
    const failed = s.jobs.filter((j) => j.state === "failed").length;
    if (builders.length === 0) return { label: failed ? `${failed} job${failed === 1 ? "" : "s"} didn't finish` : "Reported back", tone: failed ? "bad" : "plain" };
    const check = s.state === "checked" ? " · check passed" : s.state === "check_failed" && ran && !s.check?.passed ? " · check didn't pass" : "";
    const label = `${landed} of ${builders.length} job${builders.length === 1 ? "" : "s"} landed${check}`;
    if (s.state === "check_failed" && !s.check?.passed) return { label, tone: "bad" };
    if (landed === builders.length) return { label: landed === 1 && builders.length === 1 ? `Landed${check || (ran ? "" : " · not checked")}` : label, tone: s.state === "checked" || landed > 0 ? "good" : "plain" };
    return { label, tone: landed === 0 && failed ? "bad" : "warn" };
  }
  switch (s.state) {
    case "checked":
      return { label: "Check passed", tone: "good" };
    case "check_failed":
      return s.check?.passed ? { label: "Not checked: changed after the check", tone: "warn" } : { label: "Check didn't pass", tone: "bad" };
    case "not_checked":
      return { label: "Not checked", tone: "plain" };
    case "stopped":
      return { label: "Stopped", tone: "plain" };
    default:
      return { label: "Didn't finish", tone: "bad" };
  }
}

/** "9 min", "40 s", "1 h 5 min". */
export function durationWords(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

/** "2:13" for a clock that is running. */
export function clockWords(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

/** The steps among a prompt's rows (not the words, notes, messages, decisions or preview lines). */
export function stepCount(rows: Row[]): number {
  return rows.filter((r) => r.kind === "tool" || r.kind === "command").length;
}

/** The quiet activity line of a prompt that has ended: "Worked for 9 min · 5 jobs · 14 steps". */
export function workedWords(turn: Pick<Turn, "created_at" | "finished_at">, rows: Row[], jobs: number): string {
  const bits: string[] = [];
  const a = turn.created_at ? Date.parse(turn.created_at) : NaN;
  const b = turn.finished_at ? Date.parse(turn.finished_at) : NaN;
  bits.push(Number.isFinite(a) && Number.isFinite(b) ? `Worked for ${durationWords(b - a)}` : "What it did");
  if (jobs) bits.push(`${jobs} job${jobs === 1 ? "" : "s"}`);
  const n = stepCount(rows);
  bits.push(`${n} step${n === 1 ? "" : "s"}`);
  return bits.join(" · ");
}
