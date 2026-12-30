/**
 * How a cost is worded. One place, so the Usage screen, the admin
 * Analytics screen and their tests all say the same thing.
 *
 * A cost is one of four kinds (the server decides and stores which):
 *   reported   the provider sent the figure with the reply
 *   estimated  tokens x the price on file: an estimate, not a bill
 *   free       a local model, or a price of zero
 *   unknown    no reported figure and no price: NOT zero, just not known
 */
import { formatUsd } from "@/utils/currency";

export type CostKind = "reported" | "estimated" | "free" | "unknown";

export interface CostFigure {
  cost_usd_window: number;
  cost_kind?: CostKind;
  estimated_cost_usd_window?: number;
  unknown_cost_calls_window?: number;
  calls_window?: number;
}

export interface CostLabel {
  /** What goes in the cell. */
  text: string;
  /** The hover explanation. */
  title: string;
  kind: CostKind;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function costLabel(row: CostFigure): CostLabel {
  const kind: CostKind = row.cost_kind ?? "reported";
  const unknown = row.unknown_cost_calls_window ?? 0;
  if (kind === "unknown") {
    return {
      kind,
      text: "Unknown",
      title:
        "The provider reported no cost and there's no price on file for this model, so what it cost isn't known. " +
        "It is not counted as zero. An admin can add a price under Settings, This Promptly, Use and costs.",
    };
  }
  // Some of the calls had a known cost and some didn't: say so, don't hide it.
  const extra =
    unknown > 0
      ? { text: " + unknown", title: ` Plus ${plural(unknown, "call", "calls")} with no known cost (not included).` }
      : { text: "", title: "" };
  if (kind === "free") {
    return {
      kind,
      text: `Free${extra.text}`,
      title: `A local model or one priced at zero: nothing is billed per call.${extra.title}`,
    };
  }
  if (kind === "estimated") {
    const part = row.estimated_cost_usd_window ?? row.cost_usd_window;
    const all = Math.abs(part - row.cost_usd_window) < 1e-9;
    return {
      kind,
      text: `~${formatUsd(row.cost_usd_window)} est.${extra.text}`,
      title:
        (all
          ? "An estimate: tokens used x the price on file for this model."
          : `Partly an estimate: ${formatUsd(part)} of this is tokens used x the price on file; the rest was reported by the provider.`) +
        " Your provider's bill is the real figure (prices change, and discounts and caching aren't always known)." +
        extra.title,
    };
  }
  return {
    kind,
    text: `${formatUsd(row.cost_usd_window)}${extra.text}`,
    title: `Reported by the provider with each reply.${extra.title}`,
  };
}

/** Friendly names for the feature a call was made by. */
const SOURCE_NAMES: Record<string, string> = {
  chat: "Chat replies",
  chat_retry: "Chat: second attempt at an answer",
  agent: "Helper agents",
  project: "Projects",
  title: "Naming chats",
  compaction: "Shortening long chats",
  enhance: "Improve my prompt",
  summary: "Chat summaries",
  artifact: "Editing artifacts",
  vision: "Reading pictures",
  memory: "Memory",
  workspace: "Workspace Ask and memory",
  meeting: "Meeting notes",
  research: "Deep research",
  automation: "Automations",
  item_ai: "AI inside apps",
  editor: "AI in Docs, Sheets and Slides",
  forms: "Forms",
  notes: "Notes",
  mail: "Mail",
  mail_triage: "Sorting mail",
  booking: "Booking appointments",
  suggestions: "Suggestions on Today",
  brief: "Wording your day on Today",
  maps: "Maps",
  study: "Study",
  talk: "Voice conversations",
  rooms: "@promptly in Rooms",
  photos: "Photos",
  search_query: "Wording web searches",
  embedding: "Search indexing (embeddings)",
  voice_stt: "Speech to text",
  voice_tts: "Text to speech",
  search: "Web search",
  image: "Making pictures",
  bench: "Benchmarks",
  other: "Other",
};

export function sourceName(source: string): string {
  return SOURCE_NAMES[source] ?? source;
}

/** The big cost figure on a headline card. When nothing in the window has
 *  a known cost, "$0.00" would be a claim nobody can make: say Unknown. */
export function headlineCost(s: {
  cost_usd_window: number;
  estimated_cost_usd_window?: number;
  unknown_cost_calls_window?: number;
}): string {
  if (s.cost_usd_window === 0 && (s.unknown_cost_calls_window ?? 0) > 0) return "Unknown";
  return `${(s.estimated_cost_usd_window ?? 0) > 0 ? "~" : ""}${formatUsd(s.cost_usd_window)}`;
}

/** The sentences under the headline numbers: what the cost figure is made of. */
export function costNotes(s: {
  cost_usd_window: number;
  estimated_cost_usd_window?: number;
  unknown_cost_calls_window?: number;
  ledger_since?: string | null;
  window_days: number;
}): string[] {
  const notes: string[] = [];
  const est = s.estimated_cost_usd_window ?? 0;
  const unknown = s.unknown_cost_calls_window ?? 0;
  if (est > 0) {
    notes.push(
      Math.abs(est - s.cost_usd_window) < 1e-9
        ? "This cost is an estimate (tokens x the price on file), not a bill."
        : `${formatUsd(est)} of this cost is an estimate (tokens x the price on file); the rest was reported by the provider.`
    );
  }
  if (unknown > 0) {
    notes.push(
      `${plural(unknown, "call", "calls")} had no known cost and ${unknown === 1 ? "is" : "are"} not in the total, so the real figure is higher.`
    );
  }
  if (s.ledger_since) {
    const since = new Date(s.ledger_since);
    const windowStart = new Date(Date.now() - (s.window_days - 1) * 86_400_000);
    if (!Number.isNaN(since.getTime()) && since > windowStart) {
      notes.push(
        `Before ${since.toLocaleDateString()} only costs the provider reported were recorded, and there is no per-model or per-feature breakdown for those days.`
      );
    }
  }
  return notes;
}
