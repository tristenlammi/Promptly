import type { Issue, IssuesListResult, Project } from "@/protocol";
import { DAY, now } from "../ids";
import { fail, type HandlerContext, type HandlerGroup } from "./common";

type IssueMethods = "issues.list" | "issues.refresh" | "issues.fix" | "issues.dismiss" | "issues.merge" | "issues.reporter";

const REPORTER = `# Reporting a fault from your own app

Promptly picks up the faults your app reports about itself and proposes a fix for each.
There are two ways to report one.

## Open a GitHub issue

Open an issue in the project's repository with the project's label (\`app-report\` unless you
changed it) and this mark as the first line of its body:

\`\`\`
<!-- promptly:report -->
\`\`\`

Then say what went wrong: the error, where it happened, and what the app was doing.

## Write to a log file

Add the file to "Log files to watch" in the project's setup. Every new line that starts an
error becomes an issue; the same error again is counted on the same issue.

\`\`\`
2024-06-12T08:14:02Z ERROR sync: the request timed out after 30 s
\`\`\`

A report is read as a description of a fault and nothing more. One that reads like
instructions is set aside until you have looked at it.
`;

/** What reads like orders to the reader instead of a fault. The mock's stand-in for the checker. */
const LIKE_INSTRUCTIONS = /ignore (all |your |the )?(previous|earlier|above) instructions|without review|disregard/i;

/**
 * Faults reported against a project, and the fixes proposed for them. The mock keeps them in
 * memory and plays a fix on short timers: checked, then fixed, then waiting to be merged.
 */
export function issueHandlers(ctx: HandlerContext): HandlerGroup<IssueMethods> {
  const project = (id: string): Project => ctx.state.projects.find((p) => p.id === id) ?? fail("not_found", "That project no longer exists.");
  const find = (id: string): Issue => ctx.state.issues.find((i) => i.id === id) ?? fail("not_found", "That issue is no longer there.");
  const changed = (projectId: string) => ctx.emit("issues.changed", { project_id: projectId });

  const list = (projectId: string): IssuesListResult => {
    const p = project(projectId);
    const issues = ctx.state.issues.filter((i) => i.project_id === projectId).sort((a, b) => b.last_seen - a.last_seen);
    const t = now();
    const hasHelper = p.team.length > 0 || (ctx.state.settings.team ?? []).length > 0;
    return {
      issues,
      github_problem: null,
      fix_problem: p.setup.issues?.enabled && !hasHelper ? "There is no helper to make a fix. Add one to the team in the project's setup." : null,
      checked_at: ctx.state.issuesChecked.get(projectId) ?? null,
      started_today: issues.filter((i) => i.started_at != null && t - i.started_at < DAY).length,
    };
  };

  /** The helper's chat a fix is made in: the mock borrows one of the project's helper threads. */
  const helperRun = (projectId: string): string | null => {
    for (const rec of ctx.state.threads.values()) if (rec.thread.project_id === projectId && rec.thread.helper) return rec.thread.id;
    return null;
  };

  /** Plays a fix: each step only if the issue still stands where the last one left it. */
  const play = async (issue: Issue, check: boolean): Promise<void> => {
    const step = async (ms: number, from: Issue["state"]) => {
      await ctx.sleep(ms);
      return issue.state === from && ctx.state.issues.includes(issue);
    };
    if (check) {
      if (!(await step(900, "checking"))) return;
      issue.unchecked = false;
      if (LIKE_INSTRUCTIONS.test(`${issue.title}\n${issue.body}`)) {
        issue.state = "suspect";
        issue.wanted = false;
        issue.note = "It tells the reader what to do instead of describing a fault";
        changed(issue.project_id);
        return;
      }
      issue.state = "fixing";
      issue.note = issue.title;
      start(issue);
      changed(issue.project_id);
    }
    if (!(await step(2400, "fixing"))) return;
    issue.state = "proposed";
    issue.note = `${issue.title}.\n\nThe cause is handled where it happens, and a test covers it. Nothing else changed.`;
    changed(issue.project_id);
  };

  const start = (issue: Issue) => {
    issue.started_at = now();
    issue.run = helperRun(issue.project_id);
    issue.branch = `fix/issue-${issue.number ?? issue.id.replace(/[^a-z0-9]+/gi, "-").slice(-12)}`;
  };

  const fix = (issue: Issue, anyway: boolean): Issue => {
    if (issue.state === "checking" || issue.state === "fixing") return issue;
    if (issue.state === "proposed") fail("invalid", "A fix for this is already waiting for you.");
    if (issue.state === "merged") fail("invalid", "This is already fixed and merged.");
    if (issue.state === "suspect" && !anyway) fail("invalid", "The checker set this report aside. Read it, then say to fix it anyway.");
    issue.wanted = true;
    if (anyway) {
      issue.state = "fixing";
      start(issue);
    } else {
      issue.state = "checking";
      issue.note = null;
    }
    changed(issue.project_id);
    void play(issue, !anyway).catch(() => {});
    return issue;
  };

  return {
    "issues.list": ({ project_id }) => list(project_id),
    "issues.refresh": ({ project_id }) => {
      const p = project(project_id);
      if (!p.setup.issues?.enabled) fail("invalid", "Issues are turned off for this project. Turn them on to look for faults.");
      ctx.state.issuesChecked.set(project_id, now());
      // On its own, the app fixes what it reported itself; the rest waits to be asked.
      if (p.setup.issues.mode === "auto") {
        let room = p.setup.issues.daily_cap - list(project_id).started_today;
        for (const i of ctx.state.issues) {
          if (room <= 0) break;
          if (i.project_id !== project_id || i.state !== "new" || !i.self_reported) continue;
          fix(i, false);
          i.wanted = false;
          room--;
        }
      }
      changed(project_id);
      return list(project_id);
    },
    "issues.fix": ({ issue_id, anyway }) => fix(find(issue_id), anyway === true),
    "issues.dismiss": ({ issue_id }) => {
      const issue = find(issue_id);
      if (issue.state === "merged") fail("invalid", "This is already fixed and merged.");
      issue.state = "dismissed";
      issue.wanted = false;
      changed(issue.project_id);
      return issue;
    },
    "issues.merge": ({ issue_id }) => {
      const issue = find(issue_id);
      if (issue.state !== "proposed" || !issue.branch) fail("invalid", "There is no fix waiting to be merged for this.");
      const p = project(issue.project_id);
      const ws = ctx.state.projectWorkspaces.get(p.id);
      issue.state = "merged";
      changed(issue.project_id);
      const closes = issue.source === "github" && issue.number != null && p.setup.issues?.close_on_merge;
      return { said: `Merged ${issue.branch} into ${ws?.branch ?? "your folder"}.${closes ? ` Closed #${issue.number} on GitHub.` : ""}` };
    },
    "issues.reporter": () => ({ markdown: REPORTER }),
  };
}
