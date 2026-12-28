import { limitName } from "@/features/usage/usage";
import type { Job, JobRun, JobSaveParams } from "@/protocol";

export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

/** What the person fills in for a job. */
export type JobDraft = Omit<JobSaveParams, "project_id">;

export const BLANK: JobDraft = { name: "", task: "", days: EVERY_DAY, at_minute: 120, before_reset: null, enabled: true, helper: null, agent: null, reviewer: null, web: false, sites: [], packages: false, review: true, report: false };

/** What the audit is called until the person names it: before a weekly reset it is not nightly. */
export const auditName = (weekly: boolean) => (weekly ? "Weekly security audit" : "Nightly security audit");
export const isAuditName = (name: string) => name === auditName(true) || name === auditName(false);

/** A job that looks for security holes every night, for the person to change as they like. */
export const SECURITY_AUDIT: JobDraft = {
  ...BLANK,
  name: auditName(false),
  web: true,
  packages: true,
  task: `Go over this project for security problems and put right what can be put right safely.

1. Packages: list the ones it uses, run the package manager's own audit (npm audit, cargo audit, pip-audit and the like), and look up the published advisories for what turns up.
2. Our own code: sign-in and permissions, anything that takes input from outside (SQL, shell commands, file paths, HTML), secrets in the code, unsafe settings, and data that is sent or logged when it should not be. Start with what changed since the last audit, then go through a part that was not looked at lately.
3. For each problem, check that it really applies here before changing anything.

Fix the ones that are real, the most serious first, with the smallest change that does it and a test where one makes sense. Run the project's tests afterwards. Leave big upgrades and anything that changes how the app behaves for me to decide, and say what they are.`,
};

export function draftOf(job: Job): JobDraft {
  const { name, task, days, at_minute, before_reset, enabled, helper, agent, reviewer, web, sites, packages, review, report } = job;
  return { job_id: job.id, name, task, days, at_minute, before_reset, enabled, helper, agent, reviewer, web, sites, packages, review, report };
}

/** "https://Blog.Google/x" as "blog.google"; null when it is no site. The engine judges the same way. */
export function siteOf(text: string): string | null {
  const host = text
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .split(/[/?#]/)[0]!
    .replace(/\.+$/, "");
  return /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+(?=[0-9-]*[a-z])[a-z0-9-]*[a-z0-9]$/.test(host) ? host : null;
}

/** The sites a run wanted to open a page of and was refused, that the job may not open yet. */
export function refusedSites(refused: readonly string[], allowed: readonly string[]): string[] {
  const wanted = refused.flatMap((r) => /^open (https:\/\/[^\s]+)$/.exec(r)?.[1] ?? []).flatMap((u) => siteOf(u) ?? []);
  return [...new Set(wanted)].filter((h) => !allowed.some((a) => h === a || h.endsWith(`.${a}`)));
}

/** Said when a job is set up, and for as long as one is switched on. */
export const ASLEEP = "If the PC is asleep or off, the job can't run. Set it to stay awake at that time. A missed job runs once when the PC is awake and the app is open.";

/** The same for a job that is done before a reset: it is not made up for afterwards. */
export const ASLEEP_RESET = "If the PC is asleep or off, the job can't run. Set it to stay awake at that time. If the limit resets first, the job waits for the next reset.";

/** How long before a reset a job can be done, in hours. */
export const BEFORE = [1, 2, 3, 6, 12];

export const hoursText = (hours: number) => (hours === 1 ? "1 hour" : `${hours} hours`);

/**
 * "about 3% of the 5-hour limit and under 1% of the weekly limit (Claude Code)": what a run took
 * of the person's subscriptions. Null when no agent said.
 */
export function limitsText(run: Pick<JobRun, "limits">, nameOf: (providerId: string) => string): string | null {
  const by = new Map<string, string[]>();
  for (const l of run.limits) {
    const took = Math.round(l.to_percent - l.from_percent);
    by.set(l.provider_id, [...(by.get(l.provider_id) ?? []), `${took >= 1 ? `about ${took}%` : "under 1%"} of the ${limitName(l.label)} limit`]);
  }
  return by.size ? [...by].map(([id, parts]) => `${parts.join(" and ")} (${nameOf(id)})`).join(", ") : null;
}

/** 125 as "02:05", for a time field. */
export function timeField(minute: number): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(minute / 60))}:${two(minute % 60)}`;
}

/** "02:05" as 125; null when it is no time. */
export function fromTimeField(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(text);
  if (!m) return null;
  const at = Number(m[1]) * 60 + Number(m[2]);
  return at < 24 * 60 ? at : null;
}

function clock(date: Date): string {
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** "Every day at 2:00 AM", "Mon, Thu at 2:00 AM", "2 hours before the weekly limit resets". */
export function whenText(job: Pick<Job, "days" | "at_minute" | "before_reset">): string {
  if (job.before_reset) return `${hoursText(job.before_reset)} before the weekly limit resets`;
  const days = [...job.days].sort((a, b) => a - b);
  const key = days.join("");
  const on = key === "0123456" ? "Every day" : key === "01234" ? "Weekdays" : key === "56" ? "Weekends" : days.map((d) => DAYS[d]).join(", ");
  return `${on} at ${clock(new Date(2026, 0, 1, Math.floor(job.at_minute / 60), job.at_minute % 60))}`;
}

/** "Next: today at 2:00 AM". Null when it is not due at all. */
export function nextText(at: number | null | undefined, now = Date.now()): string | null {
  if (!at) return null;
  if (at <= now) return "Starts as soon as it can";
  return `Next: ${dayText(at, now)}`;
}

/** "today at 2:00 AM", "Saturday at 4:00 PM". */
export function dayText(at: number, now = Date.now()): string {
  const d = new Date(at);
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const ahead = Math.round((midnight(d) - midnight(new Date(now))) / 86_400_000);
  const day = ahead === 0 ? "today" : ahead === 1 ? "tomorrow" : d.toLocaleDateString(undefined, { weekday: "long" });
  return `${day} at ${clock(d)}`;
}
