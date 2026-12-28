import type { Job, JobRun, JobsListResult } from "@/protocol";
import { HOUR, now } from "../ids";
import { fail, type HandlerContext, type HandlerGroup } from "./common";

type JobMethods = "jobs.list" | "jobs.limit" | "jobs.save" | "jobs.remove" | "jobs.run" | "jobs.dismiss" | "jobs.merge";

/** Repeat jobs, kept in memory. One that is done "now" plays on short timers; none starts by itself. */
export function jobHandlers(ctx: HandlerContext): HandlerGroup<JobMethods> {
  const changed = (projectId: string) => ctx.emit("jobs.changed", { project_id: projectId });
  const find = (id: string): Job => ctx.state.jobs.find((j) => j.id === id) ?? fail("not_found", "That job isn't there any more.");
  const findRun = (id: string): JobRun => ctx.state.jobRuns.find((r) => r.id === id) ?? fail("not_found", "That work isn't there any more.");
  const list = (projectId: string): JobsListResult => ({
    jobs: ctx.state.jobs.filter((j) => j.project_id === projectId),
    runs: ctx.state.jobRuns.filter((r) => r.project_id === projectId).sort((a, b) => b.started_at - a.started_at),
    problem: null,
  });
  const next = (job: Job): number | null => {
    if (!job.enabled) return null;
    if (job.before_reset) return job.reset_at! - job.before_reset * HOUR;
    const d = new Date(now());
    d.setHours(0, job.at_minute, 0, 0);
    while (d.getTime() <= now() || !job.days.includes((d.getDay() + 6) % 7)) d.setDate(d.getDate() + 1);
    return d.getTime();
  };
  const play = async (run: JobRun, review: boolean) => {
    await ctx.sleep(2000);
    if (run.state !== "working") return;
    if (ctx.state.jobs.find((j) => j.id === run.job_id)?.report) {
      Object.assign(run, { state: "reported", ended_at: now(), note: "Two features are new this week.", refused: ["open https://blog.google/products/"] } satisfies Partial<JobRun>);
      changed(run.project_id);
      return;
    }
    if (review) {
      run.state = "reviewing";
      changed(run.project_id);
      await ctx.sleep(1200);
      if ((run.state as JobRun["state"]) !== "reviewing") return;
      run.sound = true;
      run.review = "The changes do what the report says.";
    }
    run.state = "proposed";
    run.ended_at = now();
    run.note = "Two packages had known holes. Both are moved to the next safe version and the tests pass.";
    run.branch = "jobs/nightly";
    const by = ctx.state.jobs.find((j) => j.id === run.job_id)?.agent ?? { provider_id: "claude", model: null };
    const usage = { input_tokens: 24_000, output_tokens: 900, cached_input_tokens: 21_000, cost_usd: 0.12, context_used: null, context_window: null };
    run.used = [{ provider_id: by.provider_id, model: by.model, review: false, usage }];
    if (review) run.used.push({ ...run.used[0]!, review: true });
    run.limits = [
      { provider_id: by.provider_id, label: "5 hours", from_percent: 12, to_percent: 15 },
      { provider_id: by.provider_id, label: "week", from_percent: 27, to_percent: 27 },
    ];
    changed(run.project_id);
  };
  return {
    "jobs.list": ({ project_id }) => list(project_id),
    "jobs.limit": ({ agent }) => {
      const fable = agent?.model?.includes("fable") ?? false;
      const by = agent?.provider_id ?? "claude";
      const name = ctx.state.providers.find((p) => p.id === by)?.name ?? by;
      if (by !== "claude") return { agent: name, limit: null, used_percent: null, resets_at: null };
      return { agent: name, limit: fable ? "weekly Fable" : "weekly", used_percent: fable ? 43 : 27, resets_at: now() + 4 * 24 * HOUR };
    },
    "jobs.save": ({ job_id, ...p }) => {
      if (!p.name.trim() || !p.task.trim() || (!p.days.length && !p.before_reset)) fail("invalid", "Say what the job is to do, and on which days.");
      let job = job_id ? find(job_id) : null;
      if (job) Object.assign(job, p, { held: null });
      else ctx.state.jobs.push((job = { ...p, id: `job-${ctx.state.jobs.length + 1}-${now()}`, created_at: now(), next_at: null, reset_at: null, since: null, held: null }));
      job.reset_at = job.before_reset ? now() + 4 * 24 * HOUR : null;
      job.next_at = next(job);
      changed(job.project_id);
      return job;
    },
    "jobs.remove": ({ job_id }) => {
      const job = find(job_id);
      ctx.state.jobs = ctx.state.jobs.filter((j) => j !== job);
      changed(job.project_id);
      return list(job.project_id);
    },
    "jobs.run": ({ job_id }) => {
      const job = find(job_id);
      if (ctx.state.jobRuns.some((r) => r.job_id === job.id && (r.state === "working" || r.state === "reviewing"))) fail("conflict", "This job is being done already.");
      const run: JobRun = { id: `run-${ctx.state.jobRuns.length + 1}-${now()}`, job_id, project_id: job.project_id, name: job.name, state: "working", started_at: now(), ended_at: null, late: false, refused: [], rounds: 0, used: [], limits: [] };
      ctx.state.jobRuns.push(run);
      changed(job.project_id);
      void play(run, job.review).catch(() => {});
      return list(job.project_id);
    },
    "jobs.dismiss": ({ run_id }) => {
      const run = findRun(run_id);
      if (run.state === "merged") fail("conflict", "This work is merged already.");
      run.state = run.state === "reported" || run.state === "read" ? "read" : "dismissed";
      run.ended_at ??= now();
      changed(run.project_id);
      return run;
    },
    "jobs.merge": ({ run_id }) => {
      const run = findRun(run_id);
      if (run.state !== "proposed") fail("conflict", "There is no work waiting to be merged for this one.");
      run.state = "merged";
      changed(run.project_id);
      return { said: `Merged ${run.branch} into your folder.` };
    },
  };
}
