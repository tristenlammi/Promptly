import { browserStep } from "@/features/browser/chat/steps";
import { basename, compactNumber, duration, plural, usd, withinFolder } from "@/lib/format";
import type { FileDiff, Item, Turn, Usage } from "@/protocol";

/** Words for what items are and did. Pure. */

type Kind<T extends Item["kind"]["type"]> = Extract<Item["kind"], { type: T }>;

/** "340ms", "12s", "2m 05s", "1h 20m": a duration that stays short however long it is. */
export function span(ms: number): string {
  if (ms < 3_600_000) return duration(ms);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

/** How long something took, from its two times; null while it runs. */
export function took(start: number, end: number | null | undefined): string | null {
  return end ? span(Math.max(0, end - start)) : null;
}

const ARRIVED_WHOLE_MS = 100;

/** "Thought for 12s", or "Thinking" while it runs. */
export function reasoningLabel(item: Pick<Item, "status" | "created_at" | "completed_at">): string {
  if (item.status === "in_progress") return "Thinking";
  // Some agents hand over their thinking whole, after the fact: the few milliseconds between
  // its two times are then how long it took to arrive, not how long the agent thought.
  if (item.completed_at && item.completed_at - item.created_at < ARRIVED_WHOLE_MS) return "Thought";
  const t = took(item.created_at, item.completed_at);
  return t ? `Thought for ${t}` : "Thought";
}

export interface ChangeSummary {
  files: number;
  added: number;
  removed: number;
}

/** Files changed across items, each file counted once; lines added up. */
export function summarizeChanges(lists: readonly (readonly FileDiff[])[]): ChangeSummary {
  const paths = new Set<string>();
  let added = 0;
  let removed = 0;
  for (const list of lists)
    for (const c of list) {
      paths.add(c.path);
      added += c.added;
      removed += c.removed;
    }
  return { files: paths.size, added, removed };
}

/** The first line of a command, for a one-line row. */
export function firstLine(s: string): string {
  const i = s.indexOf("\n");
  return i < 0 ? s : `${s.slice(0, i)} …`;
}

/** What the explore group says: "Explored 4 files, 1 search". */
export function exploreLabel(items: readonly Item[]): string {
  const files = new Set<string>();
  let searches = 0;
  for (const it of items) {
    if (it.kind.type === "file_read") for (const p of it.kind.paths) files.add(p);
    else if (it.kind.type === "search") searches++;
  }
  const running = items.some((i) => i.status === "in_progress");
  const parts: string[] = [];
  if (files.size) parts.push(plural(files.size, "file"));
  if (searches) parts.push(plural(searches, "search", "searches"));
  return `${running ? "Exploring" : "Explored"} ${parts.join(", ") || "the workspace"}`;
}

export function fileReadLabel(k: Kind<"file_read">, running: boolean, root?: string | null): string {
  const verb = running ? "Reading" : "Read";
  if (k.paths.length === 1) return `${verb} ${withinFolder(k.paths[0]!, root)}`;
  return `${verb} ${plural(k.paths.length, "file")}`;
}

export function searchLabel(k: Kind<"search">, running: boolean): string {
  return `${running ? "Searching" : "Searched"} for “${k.query}”${k.path ? ` in ${k.path}` : ""}`;
}

export function webLabel(k: Kind<"web">, running: boolean): string {
  if (k.query) return `${running ? "Searching" : "Searched"} the web for “${k.query}”`;
  if (k.url) return `${running ? "Fetching" : "Fetched"} ${shortUrl(k.url)}`;
  return running ? "Using the web" : "Used the web";
}

export function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname === "/" ? "" : u.pathname;
    return `${u.host}${path}`;
  } catch {
    return url;
  }
}

/** "postgres · query" for MCP tools, the name for others. */
export function toolName(k: Kind<"tool">): string {
  return k.server ? `${k.server} · ${k.name}` : k.name;
}

/** Pretty JSON for a value, or the text pretty-printed when it is JSON. */
export function prettyJson(value: unknown): string {
  if (typeof value === "string") {
    const t = value.trim();
    if ((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))) {
      try {
        return JSON.stringify(JSON.parse(t), null, 2);
      } catch {
        return value;
      }
    }
    return value;
  }
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/** True when a tool's input has nothing worth showing. */
export function isEmptyInput(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === "object" && Object.keys(v as object).length === 0);
}

/** What the working line says while a turn runs, from the turn's latest item. */
export function workingLabel(last: Item | undefined): { label: string; quiet: boolean } {
  // A plan shown to the person waits for them, whatever its item says of itself.
  if (last?.kind.type === "team_plan" && last.kind.state.state === "proposed") return { label: "Waiting for you", quiet: false };
  // So do versions, as soon as there is one to look at.
  if (last?.kind.type === "variants" && last.kind.state.state === "open" && last.kind.options.some((o) => o.state === "ready")) return { label: "Waiting for you", quiet: false };
  if (!last || last.status !== "in_progress") return { label: "Working", quiet: false };
  const k = last.kind;
  switch (k.type) {
    case "assistant_message":
      // The text itself is the sign of life.
      return { label: "Writing", quiet: k.text.length > 0 };
    case "reasoning":
      return { label: "Thinking", quiet: k.text.length > 0 };
    case "command":
      return { label: `Running ${firstLine(k.command)}`, quiet: false };
    case "tool":
      return { label: browserStep(k, true) ?? k.title ?? `Using ${toolName(k)}`, quiet: false };
    case "file_change":
      return { label: k.changes.length ? `Editing ${k.changes.map((c) => basename(c.path)).join(", ")}` : "Editing files", quiet: false };
    case "file_read":
      return { label: fileReadLabel(k, true), quiet: false };
    case "search":
      return { label: searchLabel(k, true), quiet: false };
    case "web":
      return { label: webLabel(k, true), quiet: false };
    case "sub_agent":
      return { label: `${k.name ?? "A helper agent"} is working`, quiet: false };
    case "approval":
    case "question":
    case "plan":
      return { label: "Waiting for you", quiet: false };
    default:
      return { label: "Working", quiet: false };
  }
}

/** How the turn ended, in words; null while it runs. */
export function turnOutcome(turn: Turn, now = Date.now()): { text: string; tone: "muted" | "warning" | "danger" } {
  const t = span(Math.max(0, (turn.completed_at ?? now) - turn.started_at));
  switch (turn.status) {
    case "running":
      return { text: t, tone: "muted" };
    case "completed":
      return { text: `Worked for ${t}`, tone: "muted" };
    case "interrupted":
      return { text: `Stopped after ${t}`, tone: "warning" };
    case "failed":
      return { text: `Failed after ${t}`, tone: "danger" };
  }
}

/**
 * "12.4k in · 310k reread · 980 out · $0.41", from what is known.
 *
 * A turn of many steps reads the whole conversation again at each step, nearly all of it from
 * the cache at a fraction of the price. Counted as "in" that makes a short turn look enormous,
 * so what was read fresh and what was read again are told apart.
 */
export function usageText(u: Usage | null | undefined): string | null {
  if (!u) return null;
  const parts: string[] = [];
  if (u.input_tokens != null) {
    const again = Math.min(u.cached_input_tokens ?? 0, u.input_tokens);
    parts.push(`${compactNumber(u.input_tokens - again)} in`);
    if (again > 0) parts.push(`${compactNumber(again)} reread`);
  }
  if (u.output_tokens != null) parts.push(`${compactNumber(u.output_tokens)} out`);
  if (u.cost_usd != null) parts.push(usd(u.cost_usd));
  return parts.length ? parts.join(" · ") : null;
}
