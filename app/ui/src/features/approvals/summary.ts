import type { ApprovalDecision, ApprovalRequest } from "@/protocol";

/** A use of the person's own Promptly, in the words their server asks it with. */
export function promptlyAsk(r: ApprovalRequest): { title: string; text: string } | null {
  if (r.type !== "tool" || r.server !== "promptly-apps" || !r.reason) return null;
  const [title = "", ...rest] = r.reason.split("\n");
  return { title, text: rest.join("\n") };
}

/** One short phrase for what a request is about. */
export function requestSummary(r: ApprovalRequest): string {
  switch (r.type) {
    case "command":
      return commandSummary(r.command);
    case "file_change":
      return r.changes.length === 1 ? (r.changes[0]?.path ?? "1 file") : `${r.changes.length} files`;
    case "tool":
      return promptlyAsk(r)?.title.replace(/\?$/, "") ?? (r.server ? `${r.server} · ${r.name}` : r.name);
    case "plan":
      return "the plan";
  }
}

export function requestTitle(r: ApprovalRequest): string {
  switch (r.type) {
    case "command":
      return "Run a command?";
    case "file_change":
      return r.changes.length === 1 ? "Change a file?" : `Change ${r.changes.length} files?`;
    case "tool":
      return promptlyAsk(r)?.title ?? `Use ${r.server ? `${r.server} · ` : ""}${r.name}?`;
    case "plan":
      return "Start building from this plan?";
  }
}

/** What "approve for this thread" covers, in one line, for each kind. */
export function forThreadExplanation(r: ApprovalRequest): string | null {
  switch (r.type) {
    case "command":
      return "Later commands like this run without asking again in this thread.";
    case "file_change":
      return "Later file changes inside this project are made without asking again in this thread. Outside it, you are still asked.";
    case "tool":
      if (promptlyAsk(r)) return "Later uses of this kind of your Promptly go ahead without asking again in this thread.";
      return `Later calls to ${r.name} run without asking again in this thread.`;
    case "plan":
      return null;
  }
}

/** What "always for the team" covers, in one line, for each kind. */
export function forTeamExplanation(r: ApprovalRequest): string | null {
  switch (r.type) {
    case "command":
      return "The agent you talk to and every helper in this thread run commands like this without asking again. Commands that delete, reach the network or run other programs still ask each time.";
    case "file_change":
      return "The agent you talk to and every helper in this thread change files without asking again.";
    case "tool":
      return `The agent you talk to and every helper in this thread use ${r.name} without asking again.`;
    case "plan":
      return null;
  }
}

export function decisionText(d: ApprovalDecision, r: ApprovalRequest): string {
  if (r.type === "plan") return d.type === "deny" ? "Kept planning" : "Plan approved, building";
  if (d.type === "deny") return "Denied";
  if (d.type === "approve_for_team") return "Allowed for the team";
  return d.type === "approve_for_thread" ? "Approved for this thread" : "Approved";
}

export const DEFAULT_PLAN_NOTE = "Keep planning: do not start building yet. Ask me what to change.";

/**
 * A command in one line, for where there is room for no more, without hiding any of what it
 * runs. A command of several lines runs every one of them, so each is named; only the text
 * fed to a command (a here-document's body) is left out, and said to be. Showing the first
 * line alone would let a yes to "write this file" also be a yes to whatever followed it.
 */
export function commandSummary(command: string): string {
  const lines = command.split("\n");
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!line.trim()) continue;
    const here = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(line);
    if (!here) {
      kept.push(line.trim());
      continue;
    }
    const end = here[2];
    let body = 0;
    let j = i + 1;
    while (j < lines.length && (lines[j] ?? "").trim() !== end) {
      body++;
      j++;
    }
    kept.push(`${line.trim()} (${body} ${body === 1 ? "line" : "lines"} of text)`);
    i = j;
  }
  if (kept.length <= 1) return kept[0] ?? command.trim();
  return `${kept.join(" ⏎ ")} (${kept.length} commands)`;
}
