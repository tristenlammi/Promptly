import { X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button, Callout, Checkbox, Dialog, Field, Input, SegmentedControl, Select, Textarea } from "@/components/ui";
import { mergeTeam } from "@/features/team/team";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { JobLimitResult, Project } from "@/protocol";
import { useProviders, useSettings } from "@/stores";
import { AgentChoice, agentName } from "./AgentChoice";
import { ASLEEP, ASLEEP_RESET, auditName, BEFORE, dayText, DAYS, fromTimeField, hoursText, isAuditName, siteOf, timeField, type JobDraft } from "./words";

/** Select items need a value: this one stands for "as the project does it". */
const USUAL = "usual";
const HELPER = "helper:";

/** Makes a repeat job, or changes one. */
export function JobDialog({ project, draft, onClose, onSaved }: { project: Project; draft: JobDraft; onClose: () => void; onSaved: () => Promise<void> }) {
  const id = useId();
  const [job, setJob] = useState(draft);
  const [time, setTime] = useState(timeField(draft.at_minute));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<JobDraft>) => setJob((j) => ({ ...j, ...patch }));
  const providers = useProviders();
  const team = mergeTeam(useSettings()?.team ?? [], project.team);
  const first = team[0];
  // With one helper on the team, "the project's usual" is that helper.
  const helpers = (team.length > 1 ? team : []).map((h) => ({ value: HELPER + h.name, label: h.name, description: `Helper: ${agentName(providers, h)}` }));
  if (job.helper && !helpers.some((h) => h.value === HELPER + job.helper)) helpers.push({ value: HELPER + job.helper, label: job.helper, description: team.some((h) => h.name === job.helper) ? "Helper" : "Not on the team any more" });
  const at = fromTimeField(time);
  const before = job.before_reset ?? null;
  const limit = useLimit(project.id, job, before !== null);
  const ready = !!job.name.trim() && !!job.task.trim() && (before !== null ? !limit?.failed && limit?.known?.limit !== null : job.days.length > 0 && at !== null);

  const save = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await call("jobs.save", { ...job, at_minute: at ?? draft.at_minute, project_id: project.id });
      await onSaved();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      size="lg"
      title={draft.job_id ? "Change the job" : "New repeat job"}
      description={job.report ? "It looks into something by itself and writes you a report. It changes nothing." : "It works by itself in a copy of the project. You decide afterwards whether to merge what it did."}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!ready} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 pb-1">
        <div className="flex flex-col items-start gap-1">
          <span className="text-xs font-medium text-fg-muted">What you get</span>
          <SegmentedControl
            aria-label="What you get"
            value={job.report ? "report" : "changes"}
            onChange={(v) => set({ report: v === "report" })}
            segments={[
              { value: "changes", label: "Changes to the project" },
              { value: "report", label: "A report" },
            ]}
          />
        </div>
        <Field label="Name" htmlFor={`${id}-name`}>
          <Input id={`${id}-name`} value={job.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="What to do" htmlFor={`${id}-task`}>
          <Textarea id={`${id}-task`} value={job.task} minRows={5} maxRows={12} className="text-sm" onChange={(e) => set({ task: e.target.value })} />
        </Field>
        <div className="flex flex-col items-start gap-1">
          <span className="text-xs font-medium text-fg-muted">When</span>
          <SegmentedControl
            aria-label="When"
            value={before !== null ? "reset" : "days"}
            onChange={(v) => set({ before_reset: v === "reset" ? 2 : null, ...(isAuditName(job.name) ? { name: auditName(v === "reset") } : {}) })}
            segments={[
              { value: "days", label: "On set days" },
              { value: "reset", label: "Just before the limit resets" },
            ]}
          />
        </div>
        {before !== null ? (
          <div className="flex flex-col items-start gap-1.5">
            <Field label="Start" htmlFor={`${id}-before`}>
              <Select
                id={`${id}-before`}
                aria-label="Start before the reset"
                value={String(before)}
                onChange={(v) => set({ before_reset: Number(v) })}
                options={(BEFORE.includes(before) ? BEFORE : [...BEFORE, before]).map((h) => ({ value: String(h), label: `${hoursText(h)} before` }))}
              />
            </Field>
            <p role="status" className={cn("text-xs", limit?.failed || limit?.known?.limit === null ? "text-danger-text" : "text-fg-subtle")}>
              {limitText(limit, before)}
            </p>
          </div>
        ) : null}
        <div className={cn("flex flex-wrap items-end gap-x-6 gap-y-3", before !== null && "hidden")}>
          <div role="group" aria-label="Days" className="flex flex-col gap-1">
            <span className="text-xs font-medium text-fg-muted">Days</span>
            <span className="flex gap-1">
              {DAYS.map((name, d) => {
                const on = job.days.includes(d);
                return (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={on}
                    onClick={() => set({ days: on ? job.days.filter((x) => x !== d) : [...job.days, d] })}
                    className={cn(
                      "h-7 min-w-10 rounded-md border px-1.5 text-xs focus-ring",
                      on ? "border-accent-border bg-accent-soft font-medium text-accent-text" : "border-border bg-surface text-fg-muted hover:border-border-strong",
                    )}
                  >
                    {name}
                  </button>
                );
              })}
            </span>
          </div>
          <Field label="Time" htmlFor={`${id}-time`}>
            <Input id={`${id}-time`} type="time" className="w-32" value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>
        </div>
        <Callout tone="warning">{before !== null ? ASLEEP_RESET : ASLEEP}</Callout>
        <div className="flex flex-col gap-1.5">
          <AgentChoice
            id={`${id}-work`}
            what="Work"
            providers={providers}
            agent={job.agent ?? null}
            other={job.helper ? HELPER + job.helper : USUAL}
            others={[{ value: USUAL, label: "The project's usual", description: first ? agentName(providers, first) : "The same as your main chat" }, ...helpers]}
            onChange={(p) => set("agent" in p ? { agent: p.agent, helper: null } : { agent: null, helper: p.other.startsWith(HELPER) ? p.other.slice(HELPER.length) : null })}
          />
          <p className="text-xs text-fg-subtle">
            {job.agent || job.helper ? null : first ? `Now ${agentName(providers, first)}. ` : "Now the same as your main chat. "}A smaller model uses less of your limit but may miss more. After each run you see how much it used.
          </p>
        </div>
        <fieldset className="flex flex-col gap-2.5">
          <legend className="mb-1.5 text-xs font-medium text-fg-muted">Without asking, it may also</legend>
          <Checkbox
            checked={job.web}
            onChange={(web) => set({ web })}
            label="Look things up"
            description="Search the web, and open pages from places like GitHub, the NVD, OSV and the package registries. Other sites are refused, unless you add them."
          />
          {job.web ? <Sites id={`${id}-sites`} sites={job.sites} onChange={(sites) => set({ sites })} /> : null}
          {job.report ? null : (
            <Checkbox
              checked={job.packages}
              onChange={(packages) => set({ packages })}
              label="Install and update packages"
              description="Needed to fix a package with a known hole. Installing one can run its maker's code on this computer."
            />
          )}
        </fieldset>
        {job.report ? null : <Checkbox checked={job.review} onChange={(review) => set({ review })} label="Have a second agent check the work" description="Its verdict is shown to you with the result. Uses more of your limit." />}
        {job.review && !job.report ? (
          <div className="-mt-2 pl-6">
            <AgentChoice
              id={`${id}-check`}
              what="Check"
              providers={providers}
              agent={job.reviewer ?? null}
              other={USUAL}
              others={[{ value: USUAL, label: "Same as the work" }]}
              onChange={(p) => set({ reviewer: "agent" in p ? p.agent : null })}
            />
          </div>
        ) : null}
        <Callout tone="neutral">
          {job.report
            ? "Nobody has to say yes while it works. It can look through the project and run its tests; anything else is refused, and listed in the result. It knows its earlier reports, so it doesn't tell you the same twice."
            : "Nobody has to say yes while it works. It can edit its own copy, commit there and run the project's tests; anything else is refused, and listed in the result."}
        </Callout>
        {error ? (
          <p role="alert" className="text-sm text-danger-text">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/** The sites a job may open pages of besides the usual ones: typed, one after another. */
function Sites({ id, sites, onChange }: { id: string; sites: string[]; onChange: (sites: string[]) => void }) {
  const [text, setText] = useState("");
  const [wrong, setWrong] = useState(false);
  const add = () => {
    const parts = text.split(/[\s,]+/).filter(Boolean);
    const found = parts.flatMap((p) => siteOf(p) ?? []);
    setWrong(found.length < parts.length);
    if (found.length) onChange([...new Set([...sites, ...found])]);
    if (found.length === parts.length) setText("");
  };
  return (
    <div className="flex flex-col gap-1.5 pl-6">
      <Input
        id={id}
        aria-label="Another site it may open"
        placeholder="Add a site, such as blog.google"
        value={text}
        invalid={wrong}
        onChange={(e) => {
          setText(e.target.value);
          setWrong(false);
        }}
        onBlur={add}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          add();
        }}
      />
      {wrong ? <p className="text-xs text-danger-text">Write it like example.com.</p> : null}
      {sites.length ? (
        <ul aria-label="Sites it may open" className="flex flex-wrap gap-1">
          {sites.map((s) => (
            <li key={s} className="flex h-6 items-center gap-1 rounded-full border border-border bg-subtle pl-2 pr-1 text-xs text-fg-muted">
              {s}
              <button type="button" aria-label={`Remove ${s}`} className="rounded-full p-0.5 text-fg-subtle hover:bg-hover hover:text-fg focus-ring" onClick={() => onChange(sites.filter((x) => x !== s))}>
                <X className="size-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

interface KnownLimit {
  known?: JobLimitResult;
  failed?: string;
}

/** The weekly limit the job would count against, asked again when another subscription or model is picked. */
function useLimit(projectId: string, job: Pick<JobDraft, "agent" | "helper">, on: boolean): KnownLimit | null {
  const who = JSON.stringify({ project_id: projectId, helper: job.helper ?? null, agent: job.agent ? { ...job.agent, effort: null } : null });
  const [got, setGot] = useState<(KnownLimit & { who: string }) | null>(null);
  useEffect(() => {
    if (!on) return;
    let gone = false;
    call("jobs.limit", JSON.parse(who), { timeoutMs: 40_000 }).then(
      (known) => gone || setGot({ who, known }),
      (e) => gone || setGot({ who, failed: errorMessage(e) }),
    );
    return () => {
      gone = true;
    };
  }, [who, on]);
  return got?.who === who ? got : null;
}

function limitText(limit: KnownLimit | null, hours: number): string {
  if (!limit) return "Asking when the limit resets…";
  if (!limit.known) return limit.failed ?? "";
  const { agent, limit: name, used_percent: used, resets_at: resets } = limit.known;
  if (!name) return `${agent} does not say when its weekly limit resets. Choose days and a time instead, or another subscription.`;
  const now = used != null ? `, ${Math.round(used)}% used now` : "";
  if (!resets) return `${agent}'s ${name} limit is not in use yet${now}. Until it is, the job runs once a week.`;
  const start = resets - hours * 3_600_000;
  return `${agent}'s ${name} limit resets ${dayText(resets)}${now}. ${start > Date.now() ? `The job starts ${dayText(start)}.` : "That is too soon: the job starts before the reset after it."} It uses what would be lost, also past the point where you hold work back.`;
}
