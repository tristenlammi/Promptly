import type { Issue, IssueMode, IssuesSetup } from "@/protocol";
import { plural } from "@/lib/format";

/** How a project's faults are handled until the person says otherwise. */
export const DEFAULT_ISSUES: IssuesSetup = {
  enabled: false,
  mode: "manual",
  github: true,
  label: "app-report",
  logs: [],
  fixer: null,
  daily_cap: 5,
  digest_hours: 24,
  close_on_merge: true,
  last_digest_at: null,
};

export const FIXES_A_DAY = { min: 1, max: 50 } as const;
export const DIGEST_HOURS = { min: 1, max: 168 } as const;

export const MODE_SEGMENTS: { value: IssueMode; label: string }[] = [
  { value: "manual", label: "Manual" },
  { value: "auto", label: "Auto fix" },
];

/** What a mode means, in a line. */
export function modeExplanation(mode: IssueMode, dailyCap: number): string {
  return mode === "auto"
    ? `Faults the app reported itself are fixed without asking, up to ${dailyCap} a day. Every report is checked first, and nothing is merged without you.`
    : "A fix starts when you ask for it.";
}

/** "Checked just now", "Checked 2 min ago", "Checked 3 h ago", "Checked 4 days ago". */
export function checkedText(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return "Checked just now";
  const m = Math.round(s / 60);
  if (m < 60) return `Checked ${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `Checked ${h} h ago`;
  return `Checked ${plural(Math.round(h / 24), "day")} ago`;
}

/** "Checked 2 min ago · 3 fixes started today", leaving out what is not known. */
export function statusLine(checkedAt: number | null | undefined, startedToday: number | null | undefined, now = Date.now()): string {
  return [checkedAt ? checkedText(checkedAt, now) : null, startedToday ? `${plural(startedToday, "fix", "fixes")} started today` : null].filter(Boolean).join(" · ");
}

/** Where a report came from: "GitHub #12", "GitHub", "Log". */
export function sourceText(issue: Pick<Issue, "source" | "number">): string {
  if (issue.source === "log") return "Log";
  return issue.number != null ? `GitHub #${issue.number}` : "GitHub";
}
