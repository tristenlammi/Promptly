import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { modelsApi } from "@/api/models";
import { projectsApi } from "@/api/projects";
import { TopNav } from "@/components/layout/TopNav";
import { Modal } from "@/components/shared/Modal";
import { Skeleton } from "@/components/shared/Skeleton";
import { apiErrorMessage } from "@/utils/apiError";

import { AttachButtons, AttachmentTray, blocked, dropHandlers, pasteFiles, toWire, useAttachments } from "./attach";
import { AgentMessageBox, AgentView } from "./crew";
import { jobEnded, memberKey, roleName, shortModel } from "./crewWords";
import { useAgentStream } from "./stream";
import { Patch } from "./work";
import { maskedWords } from "./workWords";

/** How long the agent's steps must have gone quiet before what it changed is asked of the computer again. */
export const CHANGES_SETTLE_MS = 1500;

/** ``value``, once it has stayed the same for ``ms`` (its first value at once). */
export function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (Object.is(value, settled)) return;
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, settled, ms]);
  return settled;
}

/**
 * One agent of the crew (``/projects/p/:id/agent/:agentId``): its brief, every
 * step it took as it happens, its command output live, what it has changed in
 * its own copy, the reviewer's verdict, and Stop, Re-brief and "Hand to
 * another model".
 */
export function AgentPage() {
  const { id = "", agentId = "" } = useParams();
  const work = useAgentStream(agentId);
  const first = useQuery({ queryKey: ["projects", "agent", agentId], queryFn: () => projectsApi.agent(agentId), retry: false });
  const crew = useQuery({ queryKey: ["projects", "crew", id], queryFn: () => projectsApi.crew(id), staleTime: 60_000, retry: false });
  const [error, setError] = useState<string | null>(null);
  const [diff, setDiff] = useState<string | null>(null);

  const agent = work.who ?? first.data ?? null;
  const job = work.job ?? first.data?.job ?? null;
  const steps = work.steps.length ? work.steps : (first.data?.steps ?? []);
  const going = !!job && !jobEnded(job.state);
  // What it changed: asked of the computer again when its job moves on, and when a step of its has
  // ended (once things go quiet for a moment, not for every one of a run of steps).
  const ended = useSettled(steps.reduce((n, s) => (s.kind === "result" || s.kind === "check_part" ? n + 1 : n), 0), CHANGES_SETTLE_MS);
  const changes = useQuery({
    queryKey: ["projects", "agent-changes", agentId, ended, job?.state],
    queryFn: () => projectsApi.agentChanges(agentId),
    enabled: !!agent,
    retry: false,
  });
  const patch = useQuery({ queryKey: ["projects", "agent-patch", agentId, diff, job?.state], queryFn: () => projectsApi.agentPatch(agentId, diff ?? ""), enabled: !!diff, retry: false });

  const fail = (fallback: string) => (e: unknown) => setError(apiErrorMessage(e, fallback));
  const stop = useMutation({ mutationFn: () => projectsApi.stopJob(job?.id ?? ""), onMutate: () => setError(null), onError: fail("It couldn't be stopped. Try again.") });
  // ---- writing to this agent while it works (with files, like the project's own box)
  const go = useNavigate();
  const [say, setSay] = useState("");
  const [sayError, setSayError] = useState<string | null>(null);
  const files = useAttachments(id);
  const models = useQuery({ queryKey: ["projects", "models"], queryFn: modelsApi.available, staleTime: 60_000 });
  const sees = (models.data ?? []).some((m) => m.provider_id === agent?.model.provider_id && m.model_id === agent?.model.model_id && m.supports_vision === true);
  const tell = useMutation({
    mutationFn: () => projectsApi.tellJob(job?.id ?? "", say.trim(), toWire(files.items)),
    onMutate: () => setSayError(null),
    onSuccess: () => {
      setSay("");
      files.clear();
    },
    onError: (e) => setSayError(apiErrorMessage(e, "That couldn't be sent. Try again.")),
  });
  const hand = useMutation({
    mutationFn: (key: string) => {
      const [provider_id, ...rest] = key.split("|");
      return projectsApi.handOver(agentId, { provider_id, model_id: rest.join("|") });
    },
    onMutate: () => setError(null),
    onError: fail("It couldn't be handed over. Try again."),
  });

  const back = (
    <Link to={`/projects/p/${id}`} className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)] hover:text-[var(--text)]">
      <ArrowLeft className="h-4 w-4" /> Back to the project
    </Link>
  );
  if (first.isError || work.gone) {
    return (
      <>
        <TopNav title="Projects" />
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-3 px-4 py-6">
          <p className="text-sm text-[var(--text)]">That agent isn't here. Its project may have been deleted.</p>
          {back}
        </div>
      </>
    );
  }
  if (!agent) {
    return (
      <>
        <TopNav title="Projects" />
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-4 py-4">
          <Skeleton className="h-24 rounded-2xl" />
          <Skeleton className="h-40 rounded-2xl" />
        </div>
      </>
    );
  }
  // Another model of the crew that could take this job: any member that isn't the model it is on.
  const seen = new Set<string>();
  const others = (crew.data?.members ?? [])
    .filter((m) => m.ok !== false && memberKey(m) !== `${agent.model.provider_id}|${agent.model.model_id}`)
    .filter((m) => (seen.has(memberKey(m)) ? false : (seen.add(memberKey(m)), true)))
    .map((m) => ({ key: memberKey(m), name: m.name ?? shortModel(m.model_id), modelId: m.model_id }));
  return (
    <>
      <TopNav title={`${roleName(agent.role)}${job ? ` · job ${job.n}` : ""}`} subtitle={shortModel(agent.model.model_id)} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-3 py-4 md:px-5">
          {back}
          {!work.connected && going && <p className="text-xs text-[var(--text-muted)]">Connecting to Promptly…</p>}
          <AgentView
            agent={agent}
            job={job}
            brief={first.data?.brief ?? ""}
            steps={steps}
            output={work.output}
            writing={work.writing}
            changes={changes.isError ? null : (changes.data?.files ?? (changes.isLoading ? [] : null))}
            changesWhere={changes.data?.where ?? "none"}
            models={others}
            busy={stop.isPending || hand.isPending}
            error={error}
            turnRunning={going || agent.state === "failed"}
            onStop={() => stop.mutate()}
            onHandOver={(key) => hand.mutate(key)}
            onOpenChange={setDiff}
            messageBox={
              job ? (
                <AgentMessageBox
                  over={!going}
                  jobNumber={job.n}
                  text={say}
                  busy={tell.isPending}
                  error={sayError}
                  blockedWhy={blocked(files.items, sees)}
                  tray={<AttachmentTray items={files.items} sees={sees} canPut={false} onRemove={files.remove} onChange={files.patch} />}
                  attach={<AttachButtons onFiles={files.add} disabled={tell.isPending} />}
                  onText={setSay}
                  onSend={() => tell.mutate()}
                  onTellOrchestrator={() => go(`/projects/p/${id}`, { state: { draft: say.trim() ? say.trim() : `About job ${job.n} (${job.title}): ` } })}
                  onPaste={(e) => pasteFiles(e, files.add)}
                  drop={dropHandlers(files.add)}
                />
              ) : undefined
            }
          />
        </div>
      </div>
      <Modal open={!!diff} onClose={() => setDiff(null)} title={diff ?? undefined} description="What this agent changed in the file." widthClass="max-w-3xl">
        {patch.isLoading ? (
          <Skeleton className="h-32 rounded-xl" />
        ) : patch.isError ? (
          <p className="text-sm text-[var(--text-muted)]">{apiErrorMessage(patch.error, "The differences couldn't be read from your computer.")}</p>
        ) : (
          <>
            <Patch text={patch.data?.patch ?? ""} />
            {(patch.data?.masked ?? 0) > 0 && <p className="mt-2 text-xs text-[var(--text-muted)]">{maskedWords(patch.data?.masked ?? 0, false)}</p>}
            {patch.data?.truncated && <p className="mt-2 text-xs text-[var(--text-muted)]">This is long; only the first part is shown.</p>}
          </>
        )}
      </Modal>
    </>
  );
}
