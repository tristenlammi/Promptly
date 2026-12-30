import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Code2,
  FileSearch,
  FileText,
  FolderInput,
  FolderOpen,
  Globe,
  History,
  Image as ImageIcon,
  Images,
  LayoutGrid,
  Loader2,
  PenLine,
  Plug,
  Search,
  Table,
  Users,
  Wrench,
  Wallet,
  X,
  Zap,
  BatteryCharging,
  Clock,
  MapPin,
  Navigation,
  StickyNote,
  House,
  CalendarCheck,
  CalendarDays,
  CircleCheckBig,
  ListTodo,
  Mail,
  Send,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import type {
  AgentProgress,
  PersistedToolCall,
  ToolInvocation,
  ToolProgressData,
} from "@/api/types";
import type { WorkspaceItemNode } from "@/api/workspaces";
import { useItemPreview } from "@/components/workspaces/itemPreviewContext";
import { buildWikiHref } from "@/components/files/documents/wikiLinks";
import { cn } from "@/utils/cn";

/**
 * One quiet "activity" card summarising every tool the assistant ran on
 * a turn — the replacement for the old stack of one-green-pill-per-call.
 *
 * Design intent (matches the approved mockup):
 *  - Neutral surface + hairline border, native to the app. Success is
 *    the expected outcome and gets NO colour; the accent shows only
 *    while a call is running, amber/red only when something failed.
 *  - While streaming, the header line is the *current* step with a
 *    spinner; finished steps settle into a muted timeline below.
 *  - Once the turn lands, it collapses to a one-line summary
 *    ("Searched the web and read 2 pages · 15 sources · 14s"),
 *    expandable on click to see each step (query/host, count, elapsed).
 *
 * Consumes either the live in-flight ``ToolInvocation[]`` (streaming
 * bubble) or the persisted ``PersistedToolCall[]`` (scrollback), both
 * normalised to ``ActivityStep`` so the render path is identical.
 */

type StepStatus = "pending" | "ok" | "error";

export interface ActivityStep {
  id: string;
  name: string;
  status: StepStatus;
  /** The backend's own explanation, e.g. 'This workspace has several
   *  boards ("Roadmap", "Ops") — pass the board argument to pick one.'
   *  It arrives on both wire shapes and used to be dropped here, so a
   *  failed step showed the word "failed" and nothing else — the user
   *  had no idea what went wrong or whether it was their fault. */
  error?: string | null;
  errorKind?: string | null;
  elapsedMs?: number | null;
  progressMessage?: string | null;
  progressData?: ToolProgressData | null;
  meta?: Record<string, unknown> | null;
}

/** Per-tool display copy + icon. Unknown tools degrade to a generic
 *  wrench so a newly-shipped tool still renders without a code change. */
const TOOL_INFO: Record<
  string,
  {
    verb: string;
    noun: (n: number) => string;
    icon: typeof Search;
    /** Past-tense headline verb, when the generic mapping doesn't fit. */
    past?: string;
    /** Headline says it once ("Searched your files"), not "… 2 searches". */
    once?: boolean;
  }
> = {
  web_search: {
    verb: "Searching the web",
    noun: (n) => (n === 1 ? "web search" : "web searches"),
    icon: Search,
  },
  fetch_url: {
    verb: "Reading page",
    noun: (n) => (n === 1 ? "page" : "pages"),
    icon: Globe,
  },
  generate_pdf: {
    verb: "Generating PDF",
    noun: (n) => (n === 1 ? "PDF" : "PDFs"),
    icon: FileText,
  },
  generate_image: {
    verb: "Generating image",
    noun: (n) => (n === 1 ? "image" : "images"),
    icon: ImageIcon,
  },
  // Removed tool: kept only so old chats still show its past runs properly.
  code_interpreter: {
    verb: "Running code",
    noun: (n) => (n === 1 ? "code run" : "code runs"),
    icon: Code2,
  },
  run_agents: {
    verb: "Running agents",
    noun: (n) => (n === 1 ? "agent fan-out" : "agent fan-outs"),
    icon: Users,
  },
  // Your files (WP-5.2 / 5.3).
  search_past_chats: {
    verb: "Looking through past chats",
    past: "Looked through past chats",
    noun: (n) => (n === 1 ? "search" : "searches"),
    once: true,
    icon: History,
  },
  search_my_files: {
    verb: "Searching your files",
    past: "Searched your files",
    once: true,
    noun: (n) => (n === 1 ? "file search" : "file searches"),
    icon: FileSearch,
  },
  list_my_files: {
    verb: "Looking through your files",
    past: "looked through your files",
    once: true,
    noun: (n) => (n === 1 ? "file list" : "file lists"),
    icon: FolderOpen,
  },
  read_file: {
    verb: "Reading file",
    past: "read",
    noun: (n) => (n === 1 ? "file" : "files"),
    icon: FileText,
  },
  propose_file_changes: {
    verb: "Proposing file changes",
    past: "proposed file changes",
    once: true,
    noun: (n) => (n === 1 ? "proposal" : "proposals"),
    icon: FolderInput,
  },
  maps_search: {
    verb: "Looking at the map",
    past: "looked at the map",
    noun: (n) => (n === 1 ? "search" : "searches"),
    icon: MapPin,
  },
  maps_directions: {
    verb: "Finding the way",
    past: "found the way",
    noun: (n) => (n === 1 ? "route" : "routes"),
    icon: Navigation,
  },
  maps_chargers: {
    verb: "Looking for chargers",
    past: "looked for chargers",
    noun: (n) => (n === 1 ? "search" : "searches"),
    icon: BatteryCharging,
  },
  timeline_day: {
    verb: "Reading your timeline",
    past: "read your timeline",
    noun: (n) => (n === 1 ? "look" : "looks"),
    icon: Clock,
  },
  timeline_visits: {
    verb: "Checking your timeline",
    past: "checked your timeline",
    noun: (n) => (n === 1 ? "look" : "looks"),
    icon: Clock,
  },
  search_photos: {
    verb: "Searching your photos",
    past: "searched your photos",
    noun: (n) => (n === 1 ? "search" : "searches"),
    icon: Images,
  },
  refine_photo_results: {
    verb: "Narrowing the photos",
    past: "narrowed the photos",
    noun: (n) => (n === 1 ? "follow-up" : "follow-ups"),
    icon: Images,
  },
  propose_photo_action: {
    verb: "Preparing a photo change",
    past: "proposed",
    once: true,
    noun: (n) => (n === 1 ? "photo change" : "photo changes"),
    icon: Images,
  },
  // The card of a booking says the rest (components/booking).
  book_appointment: {
    verb: "Starting a booking",
    past: "started",
    noun: (n) => (n === 1 ? "booking" : "bookings"),
    icon: CalendarCheck,
  },
  // Promptly Home (app/home).
  home_devices: {
    verb: "Checking the house",
    past: "checked the house",
    noun: (n) => (n === 1 ? "look" : "looks"),
    icon: House,
  },
  home_control: {
    verb: "Changing something at home",
    past: "changed",
    noun: (n) => (n === 1 ? "thing at home" : "things at home"),
    icon: House,
  },
  home_music: {
    verb: "Finding that music",
    past: "looked for",
    noun: (n) => (n === 1 ? "piece of music" : "pieces of music"),
    icon: House,
  },
  home_automation: {
    verb: "Running a home automation",
    past: "ran",
    noun: (n) => (n === 1 ? "home automation" : "home automations"),
    icon: House,
  },
  // Notes (app/notes).
  find_notes: {
    verb: "Looking through your notes",
    past: "looked through your notes",
    noun: (n) => (n === 1 ? "search" : "searches"),
    icon: StickyNote,
  },
  read_note: {
    verb: "Reading a note",
    past: "read",
    noun: (n) => (n === 1 ? "note" : "notes"),
    icon: StickyNote,
  },
  create_note: {
    verb: "Making a note",
    past: "made",
    noun: (n) => (n === 1 ? "note" : "notes"),
    icon: StickyNote,
  },
  add_to_note: {
    verb: "Adding to a note",
    past: "added to",
    noun: (n) => (n === 1 ? "note" : "notes"),
    icon: StickyNote,
  },
  tick_note_items: {
    verb: "Ticking off items",
    past: "ticked items on",
    noun: (n) => (n === 1 ? "list" : "lists"),
    icon: StickyNote,
  },
  change_note: {
    verb: "Changing a note",
    past: "changed",
    noun: (n) => (n === 1 ? "note" : "notes"),
    icon: StickyNote,
  },
  remind_about_note: {
    verb: "Setting a reminder on a note",
    past: "set a reminder on",
    noun: (n) => (n === 1 ? "note" : "notes"),
    icon: StickyNote,
  },
  share_note: {
    verb: "Sharing a note",
    past: "shared",
    noun: (n) => (n === 1 ? "note" : "notes"),
    icon: StickyNote,
  },
  // Your day, people and apps. Once done, what was done is said instead
  // (doneSummary): "Moved Dentist and told Sam".
  my_day: {
    verb: "Looking at your day",
    past: "looked at your day",
    once: true,
    noun: (n) => (n === 1 ? "look" : "looks"),
    icon: CalendarDays,
  },
  calendar_events: {
    verb: "Looking at your calendar",
    past: "looked at your calendar",
    once: true,
    noun: (n) => (n === 1 ? "look" : "looks"),
    icon: CalendarDays,
  },
  calendar_free_times: {
    verb: "Looking for a free time",
    past: "looked for a free time",
    once: true,
    noun: (n) => (n === 1 ? "look" : "looks"),
    icon: CalendarDays,
  },
  calendar_add_event: {
    verb: "Adding to your calendar",
    past: "added to your calendar",
    once: true,
    noun: (n) => (n === 1 ? "event" : "events"),
    icon: CalendarDays,
  },
  calendar_change_event: {
    verb: "Changing your calendar",
    past: "changed your calendar",
    once: true,
    noun: (n) => (n === 1 ? "event" : "events"),
    icon: CalendarDays,
  },
  my_tasks: {
    verb: "Looking at your tasks",
    past: "looked at your tasks",
    once: true,
    noun: (n) => (n === 1 ? "task" : "tasks"),
    icon: ListTodo,
  },
  my_money: {
    verb: "Looking at your budget",
    past: "looked at your budget",
    once: true,
    noun: () => "budget",
    icon: Wallet,
  },
  my_habits: {
    verb: "Looking at your habits",
    past: "looked at your habits",
    once: true,
    noun: (n) => (n === 1 ? "habit" : "habits"),
    icon: CircleCheckBig,
  },
  tell_person: {
    verb: "Passing it on",
    past: "passed it on",
    once: true,
    noun: (n) => (n === 1 ? "message" : "messages"),
    icon: Send,
  },
  post_to_room: {
    verb: "Posting it",
    past: "posted it",
    once: true,
    noun: (n) => (n === 1 ? "message" : "messages"),
    icon: Send,
  },
  mail_search: {
    verb: "Looking through your email",
    past: "looked through your email",
    once: true,
    noun: (n) => (n === 1 ? "look" : "looks"),
    icon: Mail,
  },
  mail_read: {
    verb: "Reading an email",
    past: "read an email",
    once: true,
    noun: (n) => (n === 1 ? "email" : "emails"),
    icon: Mail,
  },
  mail_draft_reply: {
    verb: "Writing a reply",
    past: "wrote a reply",
    once: true,
    noun: (n) => (n === 1 ? "reply" : "replies"),
    icon: Mail,
  },
  mail_write: {
    verb: "Writing an email",
    past: "wrote an email",
    once: true,
    noun: (n) => (n === 1 ? "email" : "emails"),
    icon: Mail,
  },
  mail_send_reply: {
    verb: "Sending a reply",
    past: "sent a reply",
    once: true,
    noun: (n) => (n === 1 ? "reply" : "replies"),
    icon: Mail,
  },
  read_item: {
    verb: "Looking in your apps",
    past: "looked in your apps",
    once: true,
    noun: (n) => (n === 1 ? "look" : "looks"),
    icon: LayoutGrid,
  },
  use_item: {
    verb: "Saving to your apps",
    past: "saved to your apps",
    once: true,
    noun: (n) => (n === 1 ? "change" : "changes"),
    icon: LayoutGrid,
  },
  change_item: {
    verb: "Changing it",
    past: "changed it",
    once: true,
    noun: (n) => (n === 1 ? "change" : "changes"),
    icon: PenLine,
  },
  search_apps: {
    verb: "Looking through your apps",
    past: "looked through your apps",
    once: true,
    noun: (n) => (n === 1 ? "search" : "searches"),
    icon: LayoutGrid,
  },
  save_recipe: {
    verb: "Saving the recipe",
    past: "saved the recipe",
    once: true,
    noun: (n) => (n === 1 ? "recipe" : "recipes"),
    icon: LayoutGrid,
  },
};

/** Tools whose result is best told as what was done ("told Sam"). */
const SAYS_ITSELF = new Set([
  "calendar_add_event",
  "calendar_change_event",
  "my_tasks",
  "my_habits",
  "my_money",
  "tell_person",
  "post_to_room",
  "mail_draft_reply",
  "mail_write",
  "mail_send_reply",
  "use_item",
  "change_item",
  "save_recipe",
]);

const GENERIC_INFO = {
  verb: "Running tool",
  noun: (n: number) => (n === 1 ? "tool call" : "tool calls"),
  icon: Wrench,
};

function infoFor(name: string) {
  return TOOL_INFO[name] ?? GENERIC_INFO;
}

/** A search that ran but found nothing — every provider was tried and
 *  came back empty (often a rate limit). It used to count as a success: a
 *  ✓ "Searched the web" over an answer written from stale memory (V1). */
function isEmptySearch(step: ActivityStep): boolean {
  return (
    step.status === "ok" &&
    step.name === "web_search" &&
    step.meta?.result_count === 0
  );
}

/** An action waiting on (or refused at) the approval card — not run. */
function notRun(step: ActivityStep): boolean {
  const a = step.meta?.approval;
  return a === "pending" || a === "declined";
}

/** Did this step produce something the answer could use? */
function isUseful(step: ActivityStep): boolean {
  return step.status === "ok" && !isEmptySearch(step) && !notRun(step);
}

/** The outside service a step acted on (an MCP connector), if any. Those
 *  calls used to read "ran 1 tool call" — no sign the garage door was
 *  involved (R-166). */
function connectorOf(step: ActivityStep): string | null {
  return typeof step.meta?.connector === "string" ? step.meta.connector : null;
}

/** A Promptly command run recorded into the chat ("Garage lights off"). */
function isCommandRun(step: ActivityStep): boolean {
  return step.meta?.source === "command";
}

/** Did this step change something outside Promptly? */
function actsOutside(step: ActivityStep): boolean {
  return (connectorOf(step) !== null && step.meta?.acts === true) || isCommandRun(step);
}

/** What a step did in the tool's own words ("Told Sam"), if it said. */
function doneSummary(step: ActivityStep): string | null {
  const said = step.meta?.summary;
  return isUseful(step) && typeof said === "string" && said.trim() ? said.trim() : null;
}

/** How a step is named on its row: the connector or command, else the
 *  tool's past-tense verb. */
function stepVerb(step: ActivityStep): string {
  const connector = connectorOf(step);
  if (connector) return connector;
  if (isCommandRun(step)) return `Ran “${step.name}”`;
  const said = doneSummary(step);
  if (said) return said;
  const info = infoFor(step.name);
  if ("once" in info && info.once && info.past) return capital(step.status === "ok" ? info.past : info.verb);
  return pastVerb(info.verb);
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The badge argument for a step — the search query or the fetched
 *  host — so two calls of the same tool read as distinct work. */
function stepArg(step: ActivityStep): string | null {
  const meta = step.meta;
  if (!meta) return null;
  if (connectorOf(step)) {
    const title = typeof meta.title === "string" ? meta.title : String(meta.tool ?? "");
    return typeof meta.target === "string" ? `${title}, ${meta.target}` : title;
  }
  if (step.name === "web_search" && typeof meta.query === "string") {
    return meta.query;
  }
  if (step.name === "fetch_url" && typeof meta.url === "string") {
    try {
      return new URL(meta.url).hostname.replace(/^www\./, "");
    } catch {
      return meta.url;
    }
  }
  return null;
}

/** Compact per-step trailing detail: hit count, files, or "timed out". */
function stepDetail(step: ActivityStep): string | null {
  if (step.status === "error") {
    if (step.errorKind === "timeout") return "timed out";
    // A blocked page isn't a system failure — the site refused a
    // crawler. "unreachable" reads as the benign, expected thing it is.
    if (step.name === "fetch_url") return "unreachable";
    return "failed";
  }
  if (isEmptySearch(step)) return "no results";
  if (step.meta?.approval === "pending") return "waiting for your approval";
  if (step.meta?.approval === "declined") return "not run";
  const meta = step.meta;
  const bits: string[] = [];
  if (meta) {
    // run_agents reports agent_count + merged result_count; lead with
    // the agent count so the row reads "4 agents · 12 sources".
    if (step.name === "run_agents" && typeof meta.agent_count === "number") {
      bits.push(`${meta.agent_count} agent${meta.agent_count === 1 ? "" : "s"}`);
      if (typeof meta.result_count === "number" && meta.result_count > 0) {
        bits.push(`${meta.result_count} source${meta.result_count === 1 ? "" : "s"}`);
      }
    } else if (typeof meta.result_count === "number" && meta.result_count > 0) {
      bits.push(`${meta.result_count} result${meta.result_count === 1 ? "" : "s"}`);
    }
    // The primary search provider came back empty/erroring and a
    // fallback answered — worth a quiet flag so a dying primary is
    // visible in the UI, not just the server logs.
    if (meta.failover === true && typeof meta.provider === "string") {
      bits.push(`via ${meta.provider} (fallback)`);
    } else if (meta.provider === "deepseek") {
      // A DeepSeek model searched with DeepSeek's own engine.
      bits.push("via DeepSeek");
    }
    // A page that hard-blocked the direct crawler was recovered through
    // an off-instance fetcher (Tavily Extract or Ollama web_fetch).
    // ``recovered_via`` supersedes the legacy ``via_tavily`` boolean —
    // check it first so a new backend labels Ollama recoveries correctly.
    if (meta.recovered_via === "deepseek") {
      bits.push("via DeepSeek");
    } else if (meta.recovered_via === "ollama") {
      bits.push("via Ollama");
    } else if (meta.recovered_via === "tavily" || meta.via_tavily === true) {
      bits.push("via Tavily");
    }
    if (typeof meta.chart_count === "number" && meta.chart_count > 0) {
      bits.push(`${meta.chart_count} chart${meta.chart_count === 1 ? "" : "s"}`);
    } else if (typeof meta.file_count === "number" && meta.file_count > 0) {
      bits.push(`${meta.file_count} file${meta.file_count === 1 ? "" : "s"}`);
    }
  }
  const t = formatElapsed(step.elapsedMs);
  if (t) bits.push(t);
  return bits.length ? bits.join(", ") : null;
}

function formatElapsed(ms?: number | null): string | null {
  if (ms == null || ms < 0) return null;
  if (ms < 1000) return null; // at once: nothing to say
  const s = ms / 1000;
  return s < 10 ? `${s.toFixed(1)}s` : `${Math.round(s)}s`;
}

/** "Searched the web and read 2 pages" — a sentence built by grouping
 *  the SUCCESSFUL steps per tool. Failures are deliberately NOT folded
 *  into the headline: one blocked page (those sites 403 every crawler)
 *  shouldn't make a turn that produced results read as a failure. The
 *  failed steps still show, honestly, on the expanded per-step rows.
 *  Returns "" when nothing succeeded — the caller renders a failure
 *  line in that case. */
function summarise(steps: ActivityStep[]): string {
  const okByTool = new Map<string, number>();
  // Sum of agents fanned out across any run_agents calls, from meta.
  let agentTotal = 0;
  const outside: string[] = [];
  const done: string[] = [];
  for (const s of steps) {
    if (!isUseful(s)) continue;
    const connector = connectorOf(s);
    if (connector || isCommandRun(s)) {
      const label = connector ? `used ${connector}` : `ran “${s.name}”`;
      if (!outside.includes(label)) outside.push(label);
      continue;
    }
    // Up to three things done are said as they are; more are counted below.
    const said = SAYS_ITSELF.has(s.name) ? doneSummary(s) : null;
    if (said && done.length < 3) {
      const clause = said.charAt(0).toLowerCase() + said.slice(1);
      if (!done.includes(clause)) done.push(clause);
      continue;
    }
    okByTool.set(s.name, (okByTool.get(s.name) ?? 0) + 1);
    if (s.name === "run_agents" && typeof s.meta?.agent_count === "number") {
      agentTotal += s.meta.agent_count;
    }
  }
  const clauses: string[] = [];
  for (const [name, count] of okByTool) {
    const info = infoFor(name);
    // "Searched the web", "read 2 pages" — first clause carries the
    // verb capitalised, later ones lower-case for the "and" join.
    const past = "past" in info && info.past ? info.past : pastVerb(info.verb);
    if (name === "run_agents") {
      const n = agentTotal || count;
      clauses.push(`Ran ${n} agent${n === 1 ? "" : "s"} in parallel`);
    } else if (name === "web_search" || ("once" in info && info.once)) {
      clauses.push(count === 1 ? past : `${past} (${count}×)`);
    } else {
      clauses.push(`${past} ${count} ${info.noun(count)}`);
    }
  }
  clauses.push(...done, ...outside);
  if (!clauses.length) return "";
  const sentence = joinClauses(clauses);
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** Headline for the rare case where EVERY step errored — the only
 *  time the card should read as a genuine failure. */
function failureSummary(steps: ActivityStep[]): string {
  const names = new Set(steps.map((s) => s.name));
  if (names.size === 1) {
    const only = [...names][0];
    if (only === "web_search") {
      return steps.some(isEmptySearch)
        ? "Web search found nothing, answered without it"
        : "Web search failed, answered without it";
    }
    if (only === "fetch_url") return "Couldn't read the page";
    if (only === "run_agents") return "Agents couldn't complete";
  }
  if (steps.every(notRun)) {
    return steps.some((s) => s.meta?.approval === "pending")
      ? "Waiting for your approval"
      : "Not run";
  }
  return "Tool calls didn't complete";
}

/** Map the present-participle verb to a past-tense summary verb. */
function pastVerb(verb: string): string {
  switch (verb) {
    case "Searching the web":
      return "Searched the web";
    case "Reading page":
      return "read";
    case "Generating PDF":
      return "generated";
    case "Generating image":
      return "generated";
    case "Running code":
      return "ran";
    case "Running agents":
      return "ran agents";
    default:
      return "ran";
  }
}

function joinClauses(clauses: string[]): string {
  if (clauses.length === 1) return clauses[0];
  const head = clauses.slice(0, -1).join(", ");
  const tail = clauses[clauses.length - 1];
  // First clause keeps its capital; join the rest with "and".
  return `${head} and ${tail}`;
}

/** Continuous "slow fill" for one running agent's bar. We don't have a
 *  true %, and driving the width straight off the step count made it lurch
 *  forward in fixed segments (and sit dead-still between steps). Instead we
 *  ease the width toward — but never reaching — a cap on every animation
 *  frame, decelerating as it climbs, so it reads as a smooth, always-moving
 *  fill. A busier agent (higher `activity`) creeps a touch faster. When the
 *  agent is done/failed the hook returns 100 and the loop stops. */
function useAgentFill(running: boolean, activity: number): number {
  const [width, setWidth] = useState(6);
  const activityRef = useRef(activity);
  activityRef.current = activity;
  const raf = useRef<number | null>(null);
  const last = useRef<number | null>(null);

  useEffect(() => {
    if (!running) {
      if (raf.current != null) cancelAnimationFrame(raf.current);
      last.current = null;
      return;
    }
    const CAP = 95;
    const tick = (t: number) => {
      // rAF hands us a timestamp; clamp the delta so a backgrounded tab that
      // pauses rAF doesn't jump the bar on return.
      if (last.current == null) last.current = t;
      const dt = Math.min(0.1, (t - last.current) / 1000);
      last.current = t;
      setWidth((w) => {
        if (w >= CAP) return CAP;
        const rate = 0.12 + activityRef.current * 0.015;
        return Math.min(CAP, w + (CAP - w) * rate * dt);
      });
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => {
      if (raf.current != null) cancelAnimationFrame(raf.current);
      last.current = null;
    };
  }, [running]);

  return running ? width : 100;
}

/** One sub-agent's live row — the terracotta-accented mini-card from
 *  the mockup: label + task, a status glyph, a growing progress bar,
 *  and the agent's own "reading dxomark.com" sub-status underneath. */
function AgentRow({ agent }: { agent: AgentProgress }) {
  const running = agent.status === "running";
  const failed = agent.status === "failed";
  const width = useAgentFill(running, agent.activity);
  return (
    <div className="rounded-md border border-[var(--border)] border-l-2 border-l-[var(--border-strong)] bg-[var(--bg)] px-3 py-2">
      <div className="flex items-center gap-2">
        <span className="shrink-0 text-xs font-medium text-[var(--text)]">
          {agent.label}
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--text)]">
          {agent.task}
        </span>
        {running ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--text-muted)]" />
        ) : failed ? (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
        ) : (
          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--success)] stroke-[2.5]" />
        )}
      </div>
      <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[var(--border)]">
        <div
          className={cn(
            "h-full rounded-full",
            // While running the width is stepped every frame by the rAF loop,
            // so a CSS width-transition would only add lag — apply it just for
            // the done/failed snap to 100%.
            running ? "animate-pulse" : "transition-[width] duration-500 ease-out",
            failed ? "bg-[var(--warning)]" : "bg-[var(--accent-strong)]",
          )}
          style={{ width: `${width}%` }}
        />
      </div>
      <div className="mt-1 truncate font-mono text-xs text-[var(--text-muted)]">
        {agent.detail}
        {running && "…"}
      </div>
    </div>
  );
}

/** The full live fan-out card — header pill + one AgentRow per agent. */
function AgentFanout({ agents }: { agents: AgentProgress[] }) {
  const done = agents.filter((a) => a.status !== "running").length;
  const allDone = done === agents.length;
  return (
    <div className="mt-2 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)]">
      <div className="flex items-center gap-2 border-b border-[var(--border)] px-3 py-2.5">
        <span className="shrink-0 rounded-md bg-[color-mix(in_srgb,var(--text)_7%,transparent)] px-2 py-0.5 font-mono text-xs text-[var(--text-muted)]">
          run_agents
        </span>
        <span className="text-[13px] text-[var(--text-muted)]">
          {allDone
            ? `${agents.length} agents finished`
            : `Fanning out ${agents.length} research agents…`}
        </span>
        {!allDone && (
          <span className="ml-auto shrink-0 text-xs tabular-nums text-[var(--text-muted)]">
            {done}/{agents.length}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-2 p-3">
        {agents.map((a) => (
          <AgentRow key={a.label} agent={a} />
        ))}
      </div>
    </div>
  );
}

export function ToolActivityCard({
  steps,
  streaming,
}: {
  steps: ActivityStep[];
  streaming: boolean;
}) {
  const [open, setOpen] = useState(false);

  // The card is "in progress" for the whole stream, NOT only while a tool
  // call is mid-flight. Keying the layout on "is a step pending" made it
  // strobe open/closed between tool calls: for a beat between one call
  // finishing and the next starting (and while the final answer streams),
  // no step is pending, so it fell through to the collapsed finished view,
  // then snapped back when the next call began. Gate on `streaming` so the
  // live card stays put until the turn actually ends.
  const inProgress = streaming;
  const current = inProgress
    ? steps.find((s) => s.status === "pending") ?? null
    : null;

  // A live run_agents fan-out owns the card: show the per-agent view
  // (the mockup) rather than a single "Running agents…" line.
  const liveAgents = inProgress
    ? steps.find(
        (s) =>
          s.status === "pending" &&
          s.name === "run_agents" &&
          (s.progressData?.agents?.length ?? 0) > 0,
      )?.progressData?.agents ?? null
    : null;

  const totalMs = useMemo(
    () => steps.reduce((sum, s) => sum + (s.elapsedMs ?? 0), 0),
    [steps],
  );
  const sourceCount = useMemo(
    () =>
      steps.reduce((sum, s) => {
        const rc = s.meta?.result_count;
        return sum + (typeof rc === "number" ? rc : 0);
      }, 0),
    [steps],
  );
  // Workspace items a tool touched (read_workspace_item, query_board_cards)
  // surface as clickable pills under the card. Dedupe by id across steps.
  const linkedItems = useMemo(() => collectLinkedItems(steps), [steps]);

  if (steps.length === 0) return null;

  // When the whole turn was just successful workspace-item reads (each
  // produced a pill), the "ran 1 tool call" box is pure noise — the pill
  // already names what was opened and links to it. Drop the box and let
  // the pills stand alone. This only fires in workspace chats (the pill
  // tools are gated there); web searches, mixed turns, and any failure
  // still render the full card so nothing is silently hidden.
  const pillsOnly =
    !inProgress &&
    linkedItems.length > 0 &&
    steps.every(
      (s) =>
        s.status === "ok" &&
        Array.isArray(s.meta?.items) &&
        (s.meta.items as unknown[]).length > 0,
    );
  if (pillsOnly) {
    return <ItemPillRow items={linkedItems} standalone />;
  }

  // ---- Live run_agents fan-out (the rich per-agent view) ----
  if (liveAgents) {
    return <AgentFanout agents={liveAgents} />;
  }

  // ---- While the turn is in progress: live header + settled timeline,
  //      always open. Between tool calls (and while the final answer
  //      streams) no step is pending — show a neutral "Working…" header
  //      instead of collapsing, so the card never strobes. ----
  if (inProgress) {
    const info = current ? infoFor(current.name) : null;
    const arg = current ? stepArg(current) : null;
    return (
      <>
      <div className="mt-2 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)]">
        <div className="flex items-center gap-2 px-3 py-2 text-[13px] text-[var(--text-muted)]">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--text-muted)]" />
          <span className="truncate">
            {info ? (
              <>
                <span className="text-[var(--text)]">{info.verb}</span>
                {arg && (
                  <span className="text-[var(--text-muted)]">
                    {" "}
                    <span className="text-[var(--text)]">{arg}</span>
                  </span>
                )}
                …
                {current?.progressMessage && (
                  <span className="text-[var(--text-muted)]">
                    {", "}
                    {current.progressMessage}
                  </span>
                )}
              </>
            ) : (
              <span className="text-[var(--text)]">Working…</span>
            )}
          </span>
        </div>
        {steps.some((s) => s.status !== "pending") && (
          <div className="flex flex-col gap-1 border-t border-[var(--border)] px-3 py-1.5">
            {steps
              .filter((s) => s.status !== "pending")
              .map((s) => (
                <StepRow key={s.id} step={s} />
              ))}
          </div>
        )}
      </div>
      <ItemPillRow items={linkedItems} />
      </>
    );
  }

  // A finished run_agents turn collapses to the one-liner like every
  // other tool, but its EXPANDED body is the full per-agent fan-out +
  // green summary footer (matching the mock) rather than plain rows.
  const finishedAgentStep = steps.find(
    (s) =>
      (s.status === "ok" || s.status === "error") &&
      s.name === "run_agents" &&
      Array.isArray(s.meta?.agents),
  );

  // ---- Finished: collapsed one-line summary, expandable ----
  // The card reads as a failure ONLY when nothing succeeded. A turn
  // with any successful work is a success, even if a blocked page or
  // two failed along the way (those failures stay visible on expand).
  const okCount = steps.filter(isUseful).length;
  const allFailed = okCount === 0;
  const summary = allFailed ? failureSummary(steps) : summarise(steps);
  const metaBits: string[] = [];
  if (sourceCount > 0)
    metaBits.push(`${sourceCount} source${sourceCount === 1 ? "" : "s"}`);
  const emptySearches = steps.filter(isEmptySearch).length;
  if (emptySearches > 0 && !allFailed)
    metaBits.push(
      `${emptySearches} search${emptySearches === 1 ? "" : "es"} found nothing`,
    );
  const totalT = formatElapsed(totalMs);
  if (totalT) metaBits.push(totalT);

  return (
    <>
    <div className="mt-2 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)]">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] text-[var(--text-muted)] transition hover:bg-[var(--hover)]"
      >
        <ChevronRight
          className={cn(
            "h-3.5 w-3.5 shrink-0 transition-transform",
            open && "rotate-90",
          )}
        />
        {allFailed ? (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
        ) : (
          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        )}
        <span className="truncate text-[var(--text)]">{summary}</span>
        {metaBits.length > 0 && (
          <span className="shrink-0 text-[var(--text-muted)]">
            {metaBits.join(", ")}
          </span>
        )}
      </button>
      {open &&
        (finishedAgentStep ? (
          <AgentsExpanded
            agents={finishedAgentStep.meta!.agents as FinishedAgent[]}
            sourceCount={sourceCount}
          />
        ) : (
          <div className="flex flex-col gap-1.5 border-t border-[var(--border)] px-3 py-2">
            {steps.map((s) => (
              <StepRow key={s.id} step={s} />
            ))}
          </div>
        ))}
    </div>
    <ItemPillRow items={linkedItems} />
    </>
  );
}

// ---------------------------------------------------------------------
// Item-link pills — clickable chips under the card that open a workspace
// item (a note/board/sheet/canvas a tool read) in the preview modal.
// ---------------------------------------------------------------------
interface LinkedItem {
  id: string;
  kind: string;
  ref_id: string | null;
  title: string;
  workspace_id: string;
}

/** Pull the ``items`` a tool emitted in its meta, deduped by id, in the
 *  order first seen. Tolerant of the loosely-typed ``meta`` bag. */
function collectLinkedItems(steps: ActivityStep[]): LinkedItem[] {
  const seen = new Set<string>();
  const out: LinkedItem[] = [];
  for (const s of steps) {
    const raw = s.meta?.items;
    if (!Array.isArray(raw)) continue;
    for (const r of raw) {
      if (!r || typeof r !== "object") continue;
      const o = r as Record<string, unknown>;
      const id = typeof o.id === "string" ? o.id : null;
      const workspace_id =
        typeof o.workspace_id === "string" ? o.workspace_id : null;
      if (!id || !workspace_id || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        kind: typeof o.kind === "string" ? o.kind : "note",
        ref_id: typeof o.ref_id === "string" ? o.ref_id : null,
        title: typeof o.title === "string" ? o.title : "Untitled",
        workspace_id,
      });
    }
  }
  return out;
}

const ITEM_KIND_ICON: Record<string, LucideIcon> = {
  note: FileText,
  board: LayoutGrid,
  sheet: Table,
  canvas: PenLine,
};

function ItemPillRow({
  items,
  standalone,
}: {
  items: LinkedItem[];
  /** True when the pills replace the tool card entirely (no box above),
   *  so they take the card's own top margin instead of hugging it. */
  standalone?: boolean;
}) {
  const preview = useItemPreview();
  const navigate = useNavigate();
  if (items.length === 0) return null;

  const open = (item: LinkedItem) => {
    if (preview) {
      const node: WorkspaceItemNode = {
        id: item.id,
        kind: item.kind as WorkspaceItemNode["kind"],
        ref_id: item.ref_id,
        title: item.title,
        icon: null,
        position: 0,
        indexing_status: null,
        children: [],
      };
      preview(node);
      return;
    }
    // No preview provider on this surface (chat rendered outside the
    // workspace detail page) — navigate to the item in the workspace.
    navigate(
      buildWikiHref({
        id: item.id,
        kind: item.kind,
        refId: item.ref_id,
        title: item.title,
        workspaceId: item.workspace_id,
      }),
    );
  };

  return (
    <div
      className={cn(
        "flex flex-wrap gap-1.5",
        standalone ? "mt-2" : "mt-1.5",
      )}
    >
      {items.map((item) => {
        const Icon = ITEM_KIND_ICON[item.kind] ?? FileText;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => open(item)}
            title={`Open "${item.title}"`}
            className={cn(
              "inline-flex max-w-[16rem] items-center gap-1.5 rounded-full border px-2.5 py-1",
              "border-[var(--highlight)] bg-[var(--highlight-soft)] text-[12px] font-medium text-[var(--text)]",
              "transition hover:border-[var(--highlight)] hover:bg-[var(--highlight-soft)]",
            )}
          >
            <Icon className="h-3 w-3 shrink-0" />
            <span className="truncate">{item.title}</span>
          </button>
        );
      })}
    </div>
  );
}

interface FinishedAgent {
  task?: string;
  ok?: boolean;
  tool_calls?: number;
  sources?: number;
}

/** The expanded body of a finished run_agents card — the full per-agent
 *  fan-out (reusing the settled AgentRow) plus the green summary footer,
 *  matching the mock. Container-less: it slots inside the collapsible
 *  card, so the collapsed one-liner stays the default. */
function AgentsExpanded({
  agents,
  sourceCount,
}: {
  agents: FinishedAgent[];
  sourceCount: number;
}) {
  const okCount = agents.filter((a) => a.ok !== false).length;
  const rows: AgentProgress[] = agents.map((a, i) => ({
    label: `Agent ${i + 1}`,
    task: a.task || "research task",
    status: a.ok === false ? "failed" : "done",
    detail: a.ok === false ? "couldn't complete" : "brief returned",
    activity: 0,
  }));
  return (
    <div className="border-t border-[var(--border)]">
      <div className="flex flex-col gap-2 p-3">
        {rows.map((a) => (
          <AgentRow key={a.label} agent={a} />
        ))}
      </div>
      <div className="flex items-center gap-2 border-t border-[var(--border)] px-3 py-2.5 text-[13px] text-[var(--success)]">
        <Check className="h-3.5 w-3.5 shrink-0 stroke-[2.5]" />
        <span className="truncate">
          Merged {okCount} brief{okCount === 1 ? "" : "s"}
          {sourceCount > 0 &&
            `, ${sourceCount} source${sourceCount === 1 ? "" : "s"}`}
          , doubles taken out
        </span>
      </div>
    </div>
  );
}

/** One row in the expanded / streaming timeline. */
function StepRow({ step }: { step: ActivityStep }) {
  const info = infoFor(step.name);
  const Icon = actsOutside(step) ? Zap : connectorOf(step) ? Plug : info.icon;
  const arg = stepArg(step);
  const detail = stepDetail(step);
  const isError = step.status === "error";
  const empty = isEmptySearch(step);

  // A hard failure tints the accent rail amber; everything else keeps
  // the terracotta rail so the whole card reads as one cohesive family.
  const hardError = isError && step.errorKind !== "per_turn_cap";
  return (
    <div
      className={cn(
        "rounded-md border border-[var(--border)] border-l-2 bg-[var(--bg)] px-2.5 py-1.5",
        hardError ? "border-l-[var(--warning)]" : "border-l-[var(--border-strong)]",
      )}
    >
      <div className="flex items-center gap-2 text-xs">
        {isError ? (
          step.errorKind === "timeout" || step.errorKind === "per_turn_cap" ? (
            <AlertTriangle className="h-3 w-3 shrink-0 text-[var(--warning)]" />
          ) : (
            <X className="h-3 w-3 shrink-0 text-[var(--danger)]" />
          )
        ) : empty ? (
          <AlertTriangle className="h-3 w-3 shrink-0 text-[var(--warning)]" />
        ) : (
          <Icon className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
        )}
        <span className="min-w-0 flex-1 truncate text-[var(--text-muted)]">
          <span className="text-[var(--text)]">{stepVerb(step)}</span>
          {arg && <span> {arg}</span>}
          {actsOutside(step) && step.status === "ok" && (
            <span className="sr-only"> (changed something outside Promptly)</span>
          )}
        </span>
        {detail && (
          <span
            className={cn(
              "shrink-0 tabular-nums",
              hardError || empty ? "text-[var(--warning)]" : "text-[var(--text-muted)]",
            )}
          >
            {detail}
          </span>
        )}
      </div>

      {/* The reason, when there is one. The backend writes genuinely useful
          messages here — which board to name, which label doesn't exist,
          which argument was invalid — and they were being discarded, so a
          failure read as an unexplained "failed". Only shown for real
          failures: a per-turn-cap notice is budget noise, not a problem the
          user can act on. */}
      {isError && step.error && step.errorKind !== "per_turn_cap" && (
        <p className="mt-1 pl-5 text-xs leading-snug text-[var(--text-muted)]">
          {step.error}
        </p>
      )}
    </div>
  );
}

// --------------------------------------------------------------------
// Normalisers — collapse either source shape into ``ActivityStep[]``.
// --------------------------------------------------------------------

/** Drop benign per-turn-cap failures when a same-tool call already
 *  succeeded — a capped 6th search after 5 good ones is budget noise,
 *  not something the user needs flagged. Pending entries always
 *  survive (in-flight UX). Shared by both normalisers so live and
 *  scrollback agree. */
function suppressBenignFailures(steps: ActivityStep[]): ActivityStep[] {
  const okTools = new Set(
    steps.filter((s) => s.status === "ok").map((s) => s.name),
  );
  return steps.filter(
    (s) =>
      !(
        s.status === "error" &&
        s.errorKind === "per_turn_cap" &&
        okTools.has(s.name)
      ),
  );
}

/** Live in-flight invocations (streaming bubble). */
export function stepsFromInvocations(
  invocations: ToolInvocation[] | null | undefined,
): ActivityStep[] {
  if (!invocations || invocations.length === 0) return [];
  return suppressBenignFailures(
    invocations.map((t) => ({
      id: t.id,
      name: t.name,
      status: t.status,
      error: t.error ?? null,
      errorKind: t.errorKind ?? null,
      elapsedMs: t.elapsedMs ?? null,
      progressMessage: t.progressMessage ?? null,
      progressData: t.progressData ?? null,
      meta: t.meta ?? null,
    })),
  );
}

/** Persisted per-turn log (scrollback). ``per_turn_cap`` overshoots are
 *  dropped when a same-tool call already succeeded — they're benign
 *  budget noise, exactly as the live consolidation rule treats them. */
export function stepsFromPersisted(
  calls: PersistedToolCall[] | null | undefined,
): ActivityStep[] {
  if (!calls || calls.length === 0) return [];
  return suppressBenignFailures(
    calls.map((c) => ({
      id: c.id,
      name: c.name,
      status: (c.ok ? "ok" : "error") as StepStatus,
      error: c.error ?? null,
      errorKind: c.error_kind ?? null,
      elapsedMs: c.elapsed_ms ?? null,
      meta: c.meta ?? null,
    })),
  );
}
