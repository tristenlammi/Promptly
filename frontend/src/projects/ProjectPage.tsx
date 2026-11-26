import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowUp, MonitorPlay, Plus, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { modelsApi } from "@/api/models";
import { projectsApi, type CrewMember, type Gate, type Project, type TreeEntry } from "@/api/projects";
import { TopNav } from "@/components/layout/TopNav";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Modal } from "@/components/shared/Modal";
import { Skeleton } from "@/components/shared/Skeleton";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { CostByModel, CrewColumn, CrewPicker, CrewPrompt, JobLines, SummaryJobs } from "./crew";
import { crewLine, shortModel } from "./crewWords";
import { MoveProject } from "./move";
import { PreviewPane } from "./preview";
import { useThreadStream } from "./stream";
import { NO_CUSTOM_MODELS } from "./views";
import { maskedWords } from "./workWords";
import { Away, BudgetMeter, CheckSuggestions, FileTree, HistoryList, MemoryPanel, Patch, TurnView } from "./work";

/**
 * Inside one project (``/projects/p/:id``): the conversation with the agent
 * and each step as it happens, the folder's files (asked of the computer),
 * and the history with rewind. Three tabs on a phone; side by side on a wide
 * screen.
 */

type Tab = "chat" | "crew" | "files" | "history" | "preview";
const UNFINISHED = new Set(["running", "paused", "interrupted"]);
const field =
  "h-10 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-[16px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none md:text-sm";

export function ProjectPage() {
  const { id = "", threadId } = useParams();
  const go = useNavigate();
  const project = useQuery({ queryKey: ["projects", "one", id], queryFn: () => projectsApi.get(id), refetchInterval: 15_000, retry: false });
  const threads = useQuery({ queryKey: ["projects", "threads", id], queryFn: () => projectsApi.threads(id), enabled: project.isSuccess });
  const made = useRef(false);
  const qc = useQueryClient();
  const newThread = useMutation({
    mutationFn: () => projectsApi.newThread(id),
    onSuccess: (t) => {
      void qc.invalidateQueries({ queryKey: ["projects", "threads", id] });
      go(`/projects/p/${id}/${t.id}`, { replace: true });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "A new conversation couldn't be started. Try again.")),
  });
  // A project always has a conversation to type into.
  useEffect(() => {
    if (threads.data && threads.data.length === 0 && !made.current) {
      made.current = true;
      newThread.mutate();
    }
  }, [threads.data, newThread]);
  const current = threadId ?? threads.data?.[0]?.id ?? null;

  if (project.isError) {
    return (
      <>
        <TopNav title="Projects" />
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-3 px-4 py-6">
          <p className="text-sm text-[var(--text)]">That project isn't here. It may have been deleted.</p>
          <Link to="/projects" className="text-sm font-medium text-[var(--accent-text,var(--accent))] hover:underline">
            Back to your projects
          </Link>
        </div>
      </>
    );
  }
  if (!project.data || !current) {
    return (
      <>
        <TopNav title="Projects" />
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-4 py-4">
          <Skeleton className="h-10 rounded-xl" />
          <Skeleton className="h-40 rounded-2xl" />
        </div>
      </>
    );
  }
  return (
    <Inside
      key={current}
      project={project.data}
      threadId={current}
      threads={(threads.data ?? []).map((t) => ({ id: t.id, title: t.title }))}
      onNewThread={() => newThread.mutate()}
      onThread={(t) => go(`/projects/p/${id}/${t}`)}
    />
  );
}

function Inside({
  project,
  threadId,
  threads,
  onNewThread,
  onThread,
}: {
  project: Project;
  threadId: string;
  threads: { id: string; title: string }[];
  onNewThread: () => void;
  onThread: (id: string) => void;
}) {
  const qc = useQueryClient();
  const work = useThreadStream(threadId);
  const [tab, setTab] = useState<Tab>("chat");
  // On a wide screen the preview sits beside the conversation, where the history was.
  const [beside, setBeside] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [showSetup, setShowSetup] = useState(false);
  const projectChecks = project.check_commands ?? (project.check_command ? [project.check_command] : []);
  const [check, setCheck] = useState(projectChecks.join("\n"));
  // A check for this one request (optional). Null: the box is closed and the project's own check is used.
  const [once, setOnce] = useState<string | null>(null);
  const [diff, setDiff] = useState<{ turnId: string; path: string } | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const go = useNavigate();

  // ---- the crew: which models work on this project, and as what
  const crew = useQuery({ queryKey: ["projects", "crew", project.id], queryFn: () => projectsApi.crew(project.id), staleTime: 60_000, retry: false });
  const hasCrew = crew.data?.has_crew === true;
  const [picking, setPicking] = useState(false);
  // "Move to another computer": the way out when this project's computer is gone for good.
  const [moving, setMoving] = useState(false);
  const [crewError, setCrewError] = useState<string | null>(null);
  const promptKey = `promptly.projects.crew-prompt.${project.id}`;
  const [noCrewPrompt, setNoCrewPrompt] = useState(() => {
    try {
      return localStorage.getItem(promptKey) === "no";
    } catch {
      return false;
    }
  });
  const saveCrew = useMutation({
    mutationFn: (members: CrewMember[]) => projectsApi.saveCrew(project.id, members),
    onMutate: () => setCrewError(null),
    onSuccess: (info) => {
      qc.setQueryData(["projects", "crew", project.id], info);
      void qc.invalidateQueries({ queryKey: ["projects", "one", project.id] });
      setPicking(false);
      toast.success(info.has_crew ? "The crew is set. The next thing you ask for goes to the orchestrator." : "This project works with one model again.");
    },
    onError: (e) => setCrewError(apiErrorMessage(e, "The crew couldn't be saved. Try again.")),
  });
  const openAgent = (agentId: string) => go(`/projects/p/${project.id}/agent/${agentId}`);

  const online = work.connected ? work.online : project.computer?.online === true;
  // While the computer is away, "away since 14:32 (12 minutes)" keeps counting.
  const [, tick] = useState(0);
  useEffect(() => {
    if (online) return;
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [online]);
  const computerName = project.computer?.name ?? null;
  const spent = work.connected ? work.spentMicros : project.spent_micros;
  const budget = work.connected ? work.budgetMicros : project.budget_micros;
  const busyTurn = work.turns.find((t) => UNFINISHED.has(t.status) && !t.rewound) ?? null;
  const lastDone = [...work.turns].reverse().find((t) => !t.rewound && t.summary?.files);
  const changed = useMemo(() => new Set((lastDone?.summary?.files ?? []).map((f) => f.path)), [lastDone]);

  const models = useQuery({ queryKey: ["projects", "models"], queryFn: modelsApi.available, staleTime: 60_000 });
  // Only plain chat models the person may use: the same list the chat picker is given.
  const usable = (models.data ?? []).filter((m) => !m.is_custom && !m.supports_image_output);
  const modelKey = project.model ? `${project.model.provider_id}|${project.model.model_id}` : "";

  const refreshProject = () => void qc.invalidateQueries({ queryKey: ["projects", "one", project.id] });
  const setModel = useMutation({
    mutationFn: (key: string) => {
      const [provider_id, ...rest] = key.split("|");
      return projectsApi.update(project.id, { model: { provider_id, model_id: rest.join("|") } });
    },
    onSuccess: refreshProject,
    onError: (e) => toast.error(apiErrorMessage(e, "That model couldn't be chosen. Try again.")),
  });
  const typedChecks = check.split("\n").map((c) => c.trim()).filter(Boolean);
  const saveCheck = useMutation({
    mutationFn: (commands: string[]) => projectsApi.update(project.id, { check_commands: commands }),
    onSuccess: (p) => {
      setCheck((p.check_commands ?? []).join("\n"));
      refreshProject();
    },
    onError: (e) => toast.error(apiErrorMessage(e, "The check command couldn't be saved. Try again.")),
  });

  const ask = useMutation({
    mutationFn: () => projectsApi.ask(threadId, { prompt: prompt.trim(), ...(once !== null && once.trim() && !busyTurn ? { check_command: once.trim() } : {}) }),
    onMutate: () => setError(null),
    onSuccess: () => {
      setPrompt("");
      setOnce(null);
    },
    onError: (e) => setError(apiErrorMessage(e, busyTurn ? "That couldn't be sent. Try again." : "That couldn't be started. Try again.")),
  });
  const stop = useMutation({ mutationFn: (turnId: string) => projectsApi.stop(turnId), onError: (e) => setError(apiErrorMessage(e, "It couldn't be stopped. Try again.")) });
  const carryOn = useMutation({
    mutationFn: (turnId: string) => projectsApi.carryOn(turnId),
    onMutate: () => setError(null),
    onError: (e) => setError(apiErrorMessage(e, "It couldn't be carried on. Try again.")),
  });
  const raise = useMutation({
    mutationFn: ({ gate, micros }: { gate: Gate; micros: number }) => projectsApi.answerGate(gate.id, { approve: true, budget_micros: micros }),
    onMutate: () => setError(null),
    onSuccess: refreshProject,
    onError: (e) => setError(apiErrorMessage(e, "The budget couldn't be raised. Try again.")),
  });

  // ---- a project with no check is offered ones found in its folder (by code on the server); never set without a tap
  const suggestions = useQuery({
    queryKey: ["projects", "check-suggestions", project.id],
    queryFn: () => projectsApi.checkSuggestions(project.id),
    enabled: online && projectChecks.length === 0 && project.suggest_checks !== false,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const noSuggestions = useMutation({ mutationFn: () => projectsApi.update(project.id, { suggest_checks: false }), onSuccess: refreshProject });

  // ---- history and rewind
  const ended = work.turns.filter((t) => !UNFINISHED.has(t.status)).length;
  const rewoundCount = work.turns.filter((t) => t.rewound).length;
  const history = useQuery({ queryKey: ["projects", "history", project.id, work.turns.length, ended, rewoundCount], queryFn: () => projectsApi.history(project.id) });
  const memory = useQuery({ queryKey: ["projects", "memory", project.id, ended], queryFn: () => projectsApi.memory(project.id) });
  const afterRewind = () => {
    void qc.invalidateQueries({ queryKey: ["projects", "history", project.id] });
    setTree({});
  };
  const rewind = useMutation({
    mutationFn: (turnId: string) => projectsApi.rewind(project.id, turnId),
    onSuccess: (r) => {
      afterRewind();
      toast.success(r.not_restored.length ? `Rewound, but ${r.not_restored.length} files couldn't be put back.` : "The folder is back to how it was before that prompt.");
    },
    onError: (e) => toast.error(apiErrorMessage(e, "The rewind didn't work. Nothing was changed.")),
  });
  const undo = useMutation({
    mutationFn: () => projectsApi.undoRewind(project.id),
    onSuccess: () => {
      afterRewind();
      toast.success("The rewind was undone.");
    },
    onError: (e) => toast.error(apiErrorMessage(e, "The rewind couldn't be undone.")),
  });
  const askRewind = async (turnId: string, text: string) => {
    const ok = await confirm({
      title: "Rewind the folder to before this prompt?",
      message: `The files go back to how they were just before "${text.slice(0, 80)}". This prompt and the ones after it stay in the history, greyed out. It can't put back anything pushed or published, databases, or files the project ignores. You can undo the rewind until you ask for something new.`,
      confirmLabel: "Rewind to here",
      danger: true,
    });
    if (ok) rewind.mutate(turnId);
  };
  const strike = useMutation({
    mutationFn: ({ did, struck }: { did: string; struck: boolean }) => projectsApi.strike(project.id, did, struck),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["projects", "memory", project.id] }),
  });

  // ---- the folder's files, asked of the computer one folder at a time
  const [tree, setTree] = useState<Record<string, TreeEntry[] | undefined>>({});
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [treeError, setTreeError] = useState<string | null>(null);
  const load = useCallback(
    async (path: string) => {
      setLoading((s) => new Set(s).add(path));
      try {
        const got = await projectsApi.tree(project.id, path);
        setTree((t) => ({ ...t, [path]: got.entries }));
        setTreeError(null);
      } catch (e) {
        setTreeError(apiErrorMessage(e, "The files couldn't be read from your computer."));
      } finally {
        setLoading((s) => {
          const next = new Set(s);
          next.delete(path);
          return next;
        });
      }
    },
    [project.id]
  );
  // Read again whenever a prompt ends (the folder has changed) and when the computer comes back.
  useEffect(() => {
    if (!online) return;
    void load("");
    open.forEach((p) => void load(p));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, ended, rewoundCount, load]);
  const toggle = (path: string) => {
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(path)) next.delete(path);
      else {
        next.add(path);
        if (!tree[path]) void load(path);
      }
      return next;
    });
  };
  const fileText = useQuery({ queryKey: ["projects", "file", project.id, file, ended], queryFn: () => projectsApi.file(project.id, file ?? ""), enabled: !!file, retry: false });
  const patch = useQuery({
    queryKey: ["projects", "patch", diff?.turnId, diff?.path],
    queryFn: () => projectsApi.patch(diff!.turnId, diff!.path),
    enabled: !!diff,
    retry: false,
  });

  // ---- keep the newest step in view while the person is at the bottom
  const bottom = useRef<HTMLDivElement | null>(null);
  const atBottom = useRef(true);
  useEffect(() => {
    const el = bottom.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => (atBottom.current = entry.isIntersecting), { rootMargin: "160px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const stepCount = work.turns.reduce((n, t) => n + (work.steps[t.id]?.length ?? 0), 0);
  const liveSize = Object.values(work.output).reduce((n, s) => n + s.length, 0) + Object.values(work.writing).reduce((n, s) => n + s.length, 0);
  useEffect(() => {
    if (atBottom.current && tab === "chat") bottom.current?.scrollIntoView({ block: "end" });
  }, [stepCount, liveSize, work.turns.length, tab]);

  const cantAsk = !project.model ? "Choose a model first." : null;
  // While it works, what is typed goes to the work that is going: no model or computer needed to keep it.
  const canSend = !!prompt.trim() && !ask.isPending && (busyTurn ? true : !!project.model && online);
  const send = () => {
    if (canSend) ask.mutate();
  };

  const chat = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto px-3 py-4 md:px-5" data-testid="conversation">
        {!work.connected && work.turns.length === 0 && !work.gone && <Skeleton className="h-24 rounded-2xl" />}
        {work.gone && <p className="text-sm text-[var(--text)]">This conversation isn't here any more.</p>}
        {work.connected && work.turns.length === 0 && (
          <div className="mx-auto max-w-md py-10 text-center">
            <p className="text-base font-semibold text-[var(--text)]">Ask for something to be done in {project.folder.name}</p>
            <p className="mt-1 text-sm text-[var(--text-muted)]">
              The AI reads and changes files in that folder and runs commands in a sandbox on {computerName ?? "your computer"}. You see each step as it
              happens, and you can stop it at any time.
            </p>
          </div>
        )}
        {work.turns.map((t) => (
          <TurnView
            key={t.id}
            turn={t}
            steps={work.steps[t.id] ?? []}
            output={work.output}
            writing={work.writing[t.id]}
            gate={work.gates.find((g) => g.turn_id === t.id && g.status === "pending") ?? null}
            online={online}
            computerName={computerName}
            awaySince={work.awaySince ?? project.computer?.last_seen_at ?? null}
            budgetMicros={budget}
            spentMicros={spent}
            busy={stop.isPending || carryOn.isPending || raise.isPending}
            error={busyTurn?.id === t.id && !ask.isError ? error : null}
            onStop={() => stop.mutate(t.id)}
            onCarryOn={() => carryOn.mutate(t.id)}
            onRaise={(gate, micros) => raise.mutate({ gate, micros })}
            onOpenChange={(path) => setDiff({ turnId: t.id, path })}
            jobs={<JobLines jobs={work.jobs.filter((j) => j.turn_id === t.id)} agents={work.agents} onOpen={openAgent} />}
            summaryCrew={
              t.summary?.jobs ? (
                <>
                  <SummaryJobs jobs={t.summary.jobs} />
                  <CostByModel rows={t.summary.by_model ?? []} />
                </>
              ) : undefined
            }
          />
        ))}
        <div ref={bottom} aria-hidden className="h-px" />
      </div>

      <div className="shrink-0 border-t border-[var(--border)] bg-[var(--bg)] px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 md:px-5">
        {!online && !busyTurn && project.computer && (
          <div className="mb-2">
            <Away name={computerName} working={false} since={work.awaySince} />
          </div>
        )}
        {!project.computer && (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-card border border-[var(--border)] bg-[var(--hover)] p-3" data-testid="no-computer" role="status">
            <p className="min-w-0 text-sm text-[var(--text)]">
              This project's computer was removed, so nothing can be done in its folder. If the folder is on another of your computers now, move the project
              there. You can still read everything here.
            </p>
            <Button size="sm" onClick={() => setMoving(true)}>
              Move to another computer
            </Button>
          </div>
        )}
        {!work.connected && work.turns.length > 0 && <p className="mb-2 text-xs text-[var(--text-muted)]">Reconnecting to Promptly…</p>}
        {!busyTurn && crew.isSuccess && !hasCrew && !noCrewPrompt && (crew.data?.models.length ?? 0) > 0 && (
          <CrewPrompt
            onSetUp={() => setPicking(true)}
            onDismiss={() => {
              setNoCrewPrompt(true);
              try {
                localStorage.setItem(promptKey, "no");
              } catch {
                // Private mode: it is asked again next time.
              }
            }}
          />
        )}
        {!busyTurn && projectChecks.length === 0 && project.suggest_checks !== false && (
          <CheckSuggestions
            suggestions={suggestions.data ?? []}
            busy={saveCheck.isPending || noSuggestions.isPending}
            onChoose={(command) => saveCheck.mutate([command], { onSuccess: () => toast.success(`Saved. Promptly will run "${command}" after each request.`) })}
            onDismiss={() => noSuggestions.mutate()}
          />
        )}
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <label htmlFor="proj-prompt" className="sr-only">
            What do you want done?
          </label>
          <textarea
            id="proj-prompt"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia("(pointer: fine)").matches) {
                e.preventDefault();
                send();
              }
            }}
            rows={Math.min(6, Math.max(1, prompt.split("\n").length))}
            placeholder={busyTurn ? "Tell it something while it works…" : "What do you want done?"}
            className="min-h-[44px] flex-1 resize-none rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-[16px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none disabled:opacity-60"
          />
          <Button type="submit" variant="primary" disabled={!canSend} loading={ask.isPending} aria-label="Send" className="h-11 w-11 shrink-0 !px-0">
            <ArrowUp className="h-5 w-5" />
          </Button>
        </form>
        {busyTurn && (
          <p className="mt-1.5 text-xs text-[var(--text-muted)]" data-testid="steer-hint">
            {busyTurn.status === "running"
              ? "It is still working. What you send now is read by the AI before its next step; it doesn't start anything new."
              : busyTurn.pause_reason === "stuck" || busyTurn.pause_reason === "ceiling"
                ? "This work is paused. Sending a message carries it on, and the AI reads it first."
                : "This work is paused. What you send now is read when it carries on."}
          </p>
        )}
        {error && (!busyTurn || ask.isError) && (
          <p role="alert" className="mt-2 text-sm text-[var(--danger)]">
            {error}
          </p>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-muted)]">
          <button type="button" onClick={() => setShowSetup(!showSetup)} aria-expanded={showSetup} className="font-medium text-[var(--accent-text,var(--accent))] hover:underline">
            {hasCrew
              ? "Crew: " + crewLine(crew.data?.members ?? [], (m) => crew.data?.models.find((x) => x.provider_id === m.provider_id && x.model_id === m.model_id)?.name ?? shortModel(m.model_id))
              : project.model
                ? (usable.find((m) => `${m.provider_id}|${m.model_id}` === modelKey)?.display_name ?? project.model.model_id)
                : "Choose a model"}
            {" · "}
            {projectChecks.length > 1 ? `${projectChecks.length} checks` : projectChecks.length === 1 ? "check set" : "no check"}
          </button>
          {!busyTurn && once === null && (
            <button type="button" onClick={() => setOnce("")} className="font-medium text-[var(--accent-text,var(--accent))] hover:underline">
              A different check for this request
            </button>
          )}
          {cantAsk && <span>{cantAsk}</span>}
        </div>
        {!busyTurn && once !== null && (
          <div className="mt-2" data-testid="check-once">
            <label htmlFor="proj-check-once" className="mb-1 block text-xs font-medium text-[var(--text)]">
              Check for this request only (optional)
            </label>
            <div className="flex items-center gap-2">
              <input
                id="proj-check-once"
                value={once}
                onChange={(e) => setOnce(e.target.value)}
                placeholder={projectChecks[0] ?? "npm test"}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                className={cn(field, "font-mono")}
              />
              <button type="button" onClick={() => setOnce(null)} className="shrink-0 text-xs font-medium text-[var(--text-muted)] hover:underline">
                Cancel
              </button>
            </div>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Promptly runs this instead of the project's own check after this one request. The project's check stays as it is.
            </p>
          </div>
        )}
        {showSetup && (
          <div className="mt-2 grid gap-3 rounded-card border border-[var(--border)] bg-[var(--surface)] p-3 sm:grid-cols-2" data-testid="setup">
            <div>
              <label htmlFor="proj-model" className="mb-1 block text-xs font-medium text-[var(--text)]">
                Model
              </label>
              <select id="proj-model" value={modelKey} onChange={(e) => e.target.value && setModel.mutate(e.target.value)} className={field} disabled={!!busyTurn || hasCrew}>
                <option value="">Choose a model</option>
                {usable.map((m) => (
                  <option key={`${m.provider_id}|${m.model_id}`} value={`${m.provider_id}|${m.model_id}`}>
                    {m.display_name} ({m.provider_name})
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                {hasCrew ? "This project has a crew: this is its orchestrator. Change it with the crew." : "Only models you may use are listed. A model needs a price, or the budget can't be kept."}
              </p>
              <button type="button" onClick={() => setPicking(true)} disabled={!!busyTurn} data-testid="open-crew" className="mt-1 text-xs font-medium text-[var(--accent-text,var(--accent))] hover:underline disabled:opacity-50">
                {hasCrew ? "Change the crew" : "Work with a crew of several models"}
              </button>
              {(models.data ?? []).some((m) => m.is_custom) && (
                <p className="mt-1 text-xs text-[var(--text-muted)]" data-testid="no-custom-models">
                  {NO_CUSTOM_MODELS}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="proj-check" className="mb-1 block text-xs font-medium text-[var(--text)]">
                Check commands (one per line, up to 5)
              </label>
              <textarea
                id="proj-check"
                value={check}
                onChange={(e) => setCheck(e.target.value)}
                onBlur={() => typedChecks.join("\n") !== projectChecks.join("\n") && saveCheck.mutate(typedChecks.slice(0, 5))}
                rows={Math.min(5, Math.max(1, check.split("\n").length))}
                placeholder="npm test"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                className={cn(field, "h-auto resize-none py-2 font-mono")}
              />
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                Promptly runs these itself after each prompt, in order, and tells you whether they passed. All must pass for work to be marked "checked".
                Leave it empty and work is marked "not checked".
              </p>
            </div>
            <div className="sm:col-span-2" data-testid="setup-computer">
              <p className="text-xs font-medium text-[var(--text)]">Computer</p>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                {project.computer ? `${project.computer.name}, in the folder ${project.folder.name}.` : `Its computer was removed. The folder was ${project.folder.name}.`}{" "}
                If that computer is gone for good, or the folder is on another of your computers now, the project can be moved there.
              </p>
              <button type="button" onClick={() => setMoving(true)} data-testid="open-move" className="mt-1 text-xs font-medium text-[var(--accent-text,var(--accent))] hover:underline">
                Move to another computer
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  const files = (
    <div className="flex min-w-0 flex-col" data-testid="files">
      <div className="flex items-center justify-between px-3 pt-3">
        <p className="truncate text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">{project.folder.name}</p>
        <button
          type="button"
          onClick={() => {
            void load("");
            open.forEach((p) => void load(p));
          }}
          disabled={!online}
          aria-label="Read the files again"
          title="Read the files again"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--hover)] disabled:opacity-40"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>
      {!online ? (
        <div className="p-3">
          <Away name={computerName} working={false} />
        </div>
      ) : treeError ? (
        <p role="alert" className="p-3 text-sm text-[var(--text-muted)]">
          {treeError}
        </p>
      ) : (
        <FileTree byFolder={tree} open={open} loading={loading} changed={changed} selected={file} onToggle={toggle} onOpen={setFile} />
      )}
      <p className="px-3 pb-3 text-xs text-[var(--text-muted)]">Read from your computer, to look at only. A dot marks what the last prompt changed.</p>
    </div>
  );

  const crewPane = (
    <div className="p-3">
      <CrewColumn jobs={work.jobs} agents={work.agents} hasCrew={hasCrew} onOpen={openAgent} onSetUp={busyTurn ? undefined : () => setPicking(true)} />
    </div>
  );

  const past = (
    <div className="flex min-w-0 flex-col gap-5 p-3">
      {history.data ? (
        <HistoryList history={history.data} busy={rewind.isPending || undo.isPending} onRewind={(tid, text) => void askRewind(tid, text)} onUndo={() => undo.mutate()} />
      ) : (
        <Skeleton className="h-24 rounded-2xl" />
      )}
      {memory.data && <MemoryPanel memory={memory.data} onStrike={(did, struck) => strike.mutate({ did, struck })} />}
    </div>
  );

  const tabButton = (which: Tab, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === which}
      onClick={() => setTab(which)}
      className={cn(
        "min-h-[40px] flex-1 border-b-2 px-3 text-sm font-medium",
        tab === which ? "border-[var(--accent)] text-[var(--text)]" : "border-transparent text-[var(--text-muted)] hover:text-[var(--text)]"
      )}
    >
      {label}
    </button>
  );

  return (
    <>
      <TopNav
        title={project.name}
        subtitle={`${project.folder.name} · ${computerName ?? "no computer"}${online ? "" : " (away)"}`}
        actions={
          <Button size="sm" onClick={onNewThread} leftIcon={<Plus className="h-3.5 w-3.5" />}>
            <span className="hidden sm:inline">New conversation</span>
            <span className="sm:hidden">New</span>
          </Button>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--border)] px-3 py-2 md:px-5">
          <Link to="/projects" className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)] hover:text-[var(--text)]">
            <ArrowLeft className="h-4 w-4" /> Projects
          </Link>
          {threads.length > 1 && (
            <select aria-label="Conversation" value={threadId} onChange={(e) => onThread(e.target.value)} className="h-8 max-w-[14rem] rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-sm text-[var(--text)]">
              {threads.map((t, i) => (
                <option key={t.id} value={t.id}>
                  {t.title || `Conversation ${threads.length - i}`}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            aria-pressed={beside}
            onClick={() => setBeside((v) => !v)}
            data-testid="preview-toggle"
            className={cn(
              "ml-auto hidden h-8 items-center gap-1.5 rounded-lg border px-2.5 text-sm font-medium lg:inline-flex",
              beside ? "border-[var(--accent)] text-[var(--text)]" : "border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]"
            )}
          >
            <MonitorPlay className="h-4 w-4" aria-hidden /> Preview
          </button>
          <div className="ml-auto w-44 max-w-full lg:ml-0">
            <BudgetMeter spentMicros={spent} budgetMicros={budget} />
          </div>
        </div>
        <div role="tablist" aria-label="Project" className="flex shrink-0 border-b border-[var(--border)] lg:hidden">
          {tabButton("chat", "Chat")}
          {tabButton("crew", "Crew")}
          {tabButton("files", "Files")}
          {tabButton("preview", "Preview")}
          {tabButton("history", "History")}
        </div>
        <div className="flex min-h-0 flex-1">
          <aside className={cn("w-full shrink-0 overflow-y-auto lg:block lg:w-64 lg:border-r lg:border-[var(--border)]", tab === "files" ? "block" : "hidden")}>{files}</aside>
          <div className={cn("min-h-0 min-w-0 flex-1 lg:flex", tab === "chat" ? "flex" : "hidden")}>{chat}</div>
          <div className={cn("min-h-0 min-w-0 w-full lg:w-1/2 lg:shrink-0 lg:border-l lg:border-[var(--border)]", tab === "preview" ? "flex" : "hidden", beside ? "lg:flex" : "lg:hidden")}>
            <PreviewPane projectId={project.id} projectName={project.name} folderName={project.folder.name} online={online} computerName={computerName} active={tab === "preview" || beside} />
          </div>
          <aside
            className={cn(
              "w-full shrink-0 overflow-y-auto lg:w-80 lg:border-l lg:border-[var(--border)]",
              tab === "history" || tab === "crew" ? "block" : "hidden",
              beside ? "lg:hidden" : "lg:block"
            )}
          >
            <div className={cn("lg:block lg:border-b lg:border-[var(--border)]", tab === "crew" ? "block" : "hidden")}>{crewPane}</div>
            <div className={cn("lg:block", tab === "history" ? "block" : "hidden")}>{past}</div>
          </aside>
        </div>
      </div>

      <Modal
        open={picking}
        onClose={() => !saveCrew.isPending && setPicking(false)}
        title={hasCrew ? "This project's crew" : "Set up a crew"}
        description="Which models work on this project, and what each one does."
        widthClass="max-w-2xl"
      >
        {crew.data ? (
          <CrewPicker key={picking ? "open" : "closed"} info={crew.data} busy={saveCrew.isPending} error={crewError} onSave={(members) => saveCrew.mutate(members)} onCancel={() => setPicking(false)} />
        ) : (
          <Skeleton className="h-40 rounded-xl" />
        )}
      </Modal>
      <Modal open={moving} onClose={() => setMoving(false)} title="Move to another computer" description="Point this project at its folder on another of your connected computers." widthClass="max-w-xl">
        {moving && (
          <MoveProject
            project={project}
            busy={!!busyTurn}
            onClose={() => setMoving(false)}
            onMoved={(p) => {
              setMoving(false);
              setTree({});
              void qc.invalidateQueries({ queryKey: ["projects"] });
              toast.success(`${p.name} is now on ${p.computer?.name ?? "that computer"}, in the folder ${p.folder.name}.`);
            }}
          />
        )}
      </Modal>
      <Modal open={!!diff} onClose={() => setDiff(null)} title={diff?.path} description="What this prompt changed in the file." widthClass="max-w-3xl">
        {patch.isLoading ? (
          <Skeleton className="h-32 rounded-xl" />
        ) : patch.isError ? (
          <p className="text-sm text-[var(--text-muted)]">{apiErrorMessage(patch.error, "The differences couldn't be read from your computer.")}</p>
        ) : (
          <>
            <Patch text={patch.data?.patch ?? ""} />
            {(patch.data?.masked ?? 0) > 0 && <p className="mt-2 text-xs text-[var(--text-muted)]" data-testid="masked">{maskedWords(patch.data?.masked ?? 0, false)}</p>}
            {patch.data?.truncated && <p className="mt-2 text-xs text-[var(--text-muted)]">This is long; only the first part is shown.</p>}
          </>
        )}
      </Modal>
      <Modal open={!!file} onClose={() => setFile(null)} title={file ?? undefined} description="As it is on your computer now. To look at only." widthClass="max-w-3xl">
        {fileText.isLoading ? (
          <Skeleton className="h-32 rounded-xl" />
        ) : fileText.isError ? (
          <p className="text-sm text-[var(--text-muted)]">{apiErrorMessage(fileText.error, "The file couldn't be read from your computer.")}</p>
        ) : (
          <>
            <pre data-testid="file-text" className="max-h-[65vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2 font-mono text-[12.5px] leading-relaxed text-[var(--text)]">
              {fileText.data?.text}
            </pre>
            {(fileText.data?.masked ?? 0) > 0 && <p className="mt-2 text-xs text-[var(--text-muted)]" data-testid="masked">{maskedWords(fileText.data?.masked ?? 0, false)}</p>}
          </>
        )}
      </Modal>
    </>
  );
}
