import { Check, ChevronRight, CircleCheck, CircleDashed, CircleHelp, Play, Upload } from "lucide-react";
import { useState } from "react";
import { showRightTab } from "@/app/layout";
import { href } from "@/app/router";
import { Button, toast } from "@/components/ui";
import { useOpenRequests } from "@/features/approvals/openRequests";
import { LONG_CALL } from "@/features/git/useGit";
import { tryApp } from "@/features/running/tryApp";
import { useExpanded } from "@/features/timeline/model/collapse";
import { revealItem } from "@/features/timeline/reveal";
import { isAway } from "@/lib/away";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { plural } from "@/lib/format";
import type { DoneStep, Item, WorkspaceRef } from "@/protocol";
import { useGitStatus, useProject, useThreadDetailStore, useThreadSummary } from "@/stores";

/** Whether this is the thread's latest such card: only there is it still about how things are. */
function useIsLatest(item: Item): boolean {
  return useThreadDetailStore((s) => {
    const d = s.details[item.thread_id]?.data;
    if (!d) return false;
    for (let i = d.itemIds.length - 1; i >= 0; i--) if (d.items[d.itemIds[i]!]?.kind.type === "job_done") return d.itemIds[i] === item.id;
    return false;
  });
}

const doneWords = (steps: readonly DoneStep[]) => {
  const done = steps.filter((s) => s.done).length;
  return done === steps.length ? `${plural(done, "step")} done` : `${done} of ${plural(steps.length, "step")} done`;
};

/**
 * The end of a job: what the person has now, what nobody has tried, and the two things they
 * will want next, which are to try it and to push it.
 */
export function JobDoneCard({ item }: { item: Item }) {
  const latest = useIsLatest(item);
  const [open, toggle] = useExpanded(item.id, false);
  if (item.kind.type !== "job_done") return null;
  const { summary, steps, not_tried } = item.kind;
  return (
    <section aria-label="Job done" className="overflow-hidden rounded-lg border border-success-border bg-surface text-sm">
      <header className="flex items-center gap-2 bg-success-soft px-2.5 py-[7px] text-success-text">
        <CircleCheck aria-hidden className="size-4 shrink-0" />
        <h3 className="min-w-0 flex-1 truncate font-medium">Done</h3>
      </header>
      <p className="whitespace-pre-wrap px-2.5 py-2 text-fg [overflow-wrap:anywhere]">{summary ?? "Every step of the plan is finished and in your project."}</p>
      {steps.length ? (
        <div className="border-t border-border">
          <button type="button" aria-expanded={open} onClick={toggle} className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-fg-muted hover:bg-hover focus-ring">
            <span className="min-w-0 flex-1">{doneWords(steps)}</span>
            <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-fg-subtle transition-transform duration-150", open && "rotate-90")} />
          </button>
          {open ? (
            <ol aria-label="What was done" className="pb-1">
              {steps.map((s, i) => (
                <li key={i} className="flex items-baseline gap-2 px-2.5 py-1">
                  {s.done ? <Check aria-label="Done" className="size-3.5 shrink-0 translate-y-0.5 text-success-text" /> : <CircleDashed aria-label="Not in the project" className="size-3.5 shrink-0 translate-y-0.5 text-fg-subtle" />}
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {s.title}
                    {s.done ? null : <span className="text-fg-subtle"> · not in the project</span>}
                  </span>
                  {s.run ? (
                    <a href={href({ name: "thread", threadId: s.run })} title="Open this helper's chat" className="shrink-0 rounded-sm text-xs text-fg-muted hover:text-fg hover:underline focus-ring">
                      {s.helper}
                    </a>
                  ) : (
                    <span className="shrink-0 text-xs text-fg-subtle">{s.helper}</span>
                  )}
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}
      {not_tried.length ? (
        <div className="border-t border-border px-2.5 py-1.5">
          <p className="text-fg-muted">Nobody has tried yet</p>
          <ul className="mt-0.5 list-disc pl-5 marker:text-fg-subtle">
            {not_tried.map((n, i) => (
              <li key={i} className="[overflow-wrap:anywhere]">
                {n}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {latest ? <Next item={item} /> : null}
    </section>
  );
}

/** What the person can do from here. */
function Next({ item }: { item: Item }) {
  const thread = useThreadSummary(item.thread_id);
  const project = useProject(thread?.project_id);
  const questions = useOpenRequests(item.thread_id).filter((i) => i.kind.type === "question");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!thread) return null;
  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      await tryApp(thread.project_id, thread.id);
    } catch (e) {
      setError(errorMessage(e));
    }
    setStarting(false);
  };
  // The app opens on the computer it runs on, which is not where somebody on a phone is.
  const startable = !isAway() && project?.setup?.app_kind !== "library";
  return (
    <>
      {questions.length ? (
        <div className="flex items-center gap-2 border-t border-warning-border bg-warning-soft px-2.5 py-1.5 text-warning-text">
          <CircleHelp aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1">{questions.length === 1 ? "A question is still open for you" : `${questions.length} questions are still open for you`}</span>
          <Button size="sm" onClick={() => revealItem(item.thread_id, questions[0]!.id)}>
            Answer
          </Button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 border-t border-border px-2.5 py-2">
        {startable ? (
          <Button size="sm" variant="primary" loading={starting} onClick={() => void start()}>
            <Play />
            Try it
          </Button>
        ) : null}
        <Push workspace={{ kind: "thread", thread_id: thread.id }} />
        {starting ? <span className="text-xs text-fg-subtle">Starting. The first time can take a few minutes.</span> : null}
        {error ? (
          <p role="alert" className="w-full whitespace-pre-wrap text-xs text-danger-text [overflow-wrap:anywhere]">
            {error}
          </p>
        ) : null}
      </div>
    </>
  );
}

/** Sends the commits to where the project is kept, with what that is said beside it. */
function Push({ workspace }: { workspace: WorkspaceRef }) {
  const git = useGitStatus(workspace)?.git;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!git?.is_repo) return null;
  if (!git.has_remote) return <span className="text-xs text-fg-subtle">Kept on this computer only: the project has no GitHub or other remote to push to.</span>;
  if (!git.branch) return null;
  const push = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await call("git.push", { workspace }, LONG_CALL);
      toast.success("Pushed", { description: `${out.branch} on ${out.remote}` });
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(false);
  };
  const loose = git.files.length;
  const nothing = !!git.upstream && git.ahead === 0;
  return (
    <>
      {nothing ? (
        <span className="flex items-center gap-1 text-xs text-fg-muted">
          <Check aria-hidden className="size-3.5" />
          Everything is pushed
        </span>
      ) : (
        <Button size="sm" loading={busy} onClick={() => void push()} title={git.upstream ? `To ${git.upstream}` : `Puts the branch ${git.branch} on the remote for the first time`}>
          <Upload />
          {git.upstream ? `Push ${plural(git.ahead, "commit")}` : `Publish ${git.branch}`}
        </Button>
      )}
      {loose ? (
        <button type="button" onClick={() => showRightTab("git", { toggle: false })} className="rounded-sm text-xs text-warning-text underline-offset-2 hover:underline focus-ring">
          {plural(loose, "changed file")} not committed yet
        </button>
      ) : null}
      {error ? (
        <p role="alert" className="order-last w-full whitespace-pre-wrap text-xs text-danger-text [overflow-wrap:anywhere]">
          {error}
        </p>
      ) : null}
    </>
  );
}
