import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowUp, ChevronDown, ChevronRight, FolderTree, History as HistoryIcon, MonitorPlay, Plus, RefreshCw, Settings, Undo2, Users } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";

import { modelsApi } from "@/api/models";
import { projectsApi, type Agent, type Ask, type AskAnswer, type Attached, type CrewMember, type Gate, type Job, type Project, type Step, type TreeEntry, type Turn } from "@/api/projects";
import { TopNav } from "@/components/layout/TopNav";
import { Button } from "@/components/shared/Button";
import { Modal } from "@/components/shared/Modal";
import { Skeleton } from "@/components/shared/Skeleton";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { AttachButtons, AttachmentTray, blocked, dropHandlers, pasteFiles, toWire, useAttachments } from "./attach";
import { CrewStatusLine, FolderWhere } from "./chatParts";
import { CostByModel, CrewPrompt, SummaryJobs } from "./crew";
import { CrewSetup, type CrewMode } from "./crewSetup";
import { CrewPanel, mapMembers } from "./crewPanel";
import { crewLine, seatsByJob, shortModel } from "./crewWords";
import { askedByWords, DecisionCard, DecisionCue, tabTitle } from "./decisions";
import { ProposalContext, proposedMembers } from "./proposal";
import { dockerHint, DockerOfferCard, TurnOffDocker } from "./docker";
import { MoveProject } from "./move";
import { PreviewPane, previewKey, usePreviewStart } from "./preview";
import { RewindDialog, UndoRewindBar, type RewindTarget } from "./rewind";
import { ServicesList } from "./services";
import { clampWidth, loadWidth, PANEL_DEFAULT, saveWidth, widestWidth } from "./panelWidth";
import { PanelResizer } from "./resizer";
import { needsMove, ProjectSettings } from "./settings";
import { useThreadStream } from "./stream";
import { maskedWords } from "./workWords";
import { Away, BudgetMeter, FileTree, HistoryList, MemoryAbout, MemoryPanel, Patch, TurnView } from "./work";

/**
 * Inside one project (``/projects/p/:id``): the conversation with the agent
 * and each step as it happens, the folder's files (asked of the computer),
 * and the history with rewind. Tabs on a phone; side by side on a wide
 * screen.
 *
 * The middle is the conversation and nothing else: what the owner asked, what
 * the AI said, the decisions it asked for, and the summary Promptly wrote.
 * The crew's jobs live in the crew panel (a tab on a phone), the step-by-step
 * log folds into one line, and the project's settings are behind the gear.
 * A waiting decision is shown once, as its card in the conversation; while that
 * card is out of view one slim line by the message box brings it back.
 *
 * On a wide screen the right side is one panel with two faces, chosen by the
 * strip at its top: "Crew" (the jobs, what is still to do and the decisions
 * recorded when there are any, and a closed "History and notes" line) or "Preview" (the project running; it takes half the width).
 * The conversation, with the message box, stays in the
 * middle in both. On a phone each is a tab: Chat, Crew, Files, Preview,
 * History.
 */

type Tab = "chat" | "crew" | "files" | "history" | "preview";
/** The right side of a wide screen. */
type Side = "crew" | "preview" | "files";
/** Said after something that stops an open preview (a rewind, a change of the project's kind). */
const PREVIEW_STOPPED = "The preview was stopped; start it again when you want to see the project.";
const UNFINISHED = new Set(["running", "paused", "interrupted"]);

/** Whether the screen is wide enough for the side-by-side layout (Tailwind's ``lg``). */
function useWide(): boolean {
  const query = "(min-width: 1024px)";
  const [wide, setWide] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const heard = () => setWide(mq.matches);
    heard();
    mq.addEventListener("change", heard);
    return () => mq.removeEventListener("change", heard);
  }, []);
  return wide;
}

const NO_STEPS: Step[] = [];
const NO_OUTPUT: Record<string, string> = {};
const NO_JOBS: Job[] = [];

/** What a prompt in the conversation can ask the page for. */
interface TurnHandlers {
  rewind: (turn: Turn, what: { text: string; attachments: Attached[]; steer: boolean }) => void;
  stop: (turnId: string) => void;
  carryOn: (turnId: string) => void;
  raise: (gate: Gate, micros: number) => void;
  answer: (a: AskAnswer) => void;
  openChange: (turnId: string, path: string) => void;
  openPreview: () => void;
  showCrew: () => void;
  dockerOff: () => void;
}

/**
 * One prompt of the conversation. Drawn again only when something it shows
 * changes: a streamed event about another prompt (or another command's
 * output) leaves it, and the markdown of its replies, alone.
 */
const ConversationTurn = memo(function ConversationTurn({
  actions,
  rewindable,
  turn,
  steps,
  output,
  writing,
  gate,
  online,
  computerName,
  awaySince,
  budgetMicros,
  spentMicros,
  busy,
  asks,
  answering,
  answerError,
  error,
  puts,
  dockerOff,
  dockerBusy,
  dockerError,
  jobs,
  agents,
}: {
  actions: TurnHandlers;
  rewindable: boolean;
  turn: Turn;
  steps: Step[];
  output: Record<string, string>;
  writing: string | undefined;
  gate: Gate | null;
  online: boolean;
  computerName: string | null;
  awaySince: string | null;
  budgetMicros: number;
  spentMicros: number;
  busy: boolean;
  asks: Ask[];
  answering: boolean;
  answerError: { id: string; text: string } | null;
  error: string | null;
  puts: Record<string, { sent: number; size: number }> | undefined;
  dockerOff: boolean;
  dockerBusy: boolean;
  dockerError: string | null;
  jobs: Job[];
  agents: Agent[];
}) {
  const id = turn.id;
  const onRewind = useCallback((what: { text: string; attachments: Attached[]; steer: boolean }) => actions.rewind(turn, what), [actions, turn]);
  const onStop = useCallback(() => actions.stop(id), [actions, id]);
  const onCarryOn = useCallback(() => actions.carryOn(id), [actions, id]);
  const onOpenChange = useCallback((path: string) => actions.openChange(id, path), [actions, id]);
  const seats = useMemo(() => seatsByJob(agents), [agents]);
  return (
    <TurnView
      seats={seats}
      onRewind={rewindable ? onRewind : undefined}
      turn={turn}
      steps={steps}
      output={output}
      writing={writing}
      gate={gate}
      online={online}
      computerName={computerName}
      awaySince={awaySince}
      budgetMicros={budgetMicros}
      spentMicros={spentMicros}
      busy={busy}
      asks={asks}
      answering={answering}
      answerError={answerError}
      onAnswer={actions.answer}
      error={error}
      onStop={onStop}
      onCarryOn={onCarryOn}
      onRaise={actions.raise}
      onOpenChange={onOpenChange}
      puts={puts}
      onOpenPreview={actions.openPreview}
      dockerOff={dockerOff ? <TurnOffDocker busy={dockerBusy} error={dockerError} onConfirm={actions.dockerOff} /> : undefined}
      crewStatus={<CrewStatusLine jobs={jobs} agents={agents} live={turn.status === "running"} onOpen={actions.showCrew} />}
      jobCount={jobs.length}
      summaryCrew={
        turn.summary?.jobs ? (
          <>
            <SummaryJobs jobs={turn.summary.jobs} />
            <CostByModel rows={turn.summary.by_model ?? []} />
          </>
        ) : undefined
      }
    />
  );
});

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
  // On a wide screen the right side shows the crew (with the history) or the preview: one at a time, both one press away.
  const [side, setSide] = useState<Side>("crew");
  const beside = side === "preview";
  // The pane asks the computer things only while it is on screen: beside the conversation, or as the open tab on a phone.
  const wide = useWide();
  const openPreview = () => {
    setTab("preview");
    setSide("preview");
  };
  // The job whose detail is open in the Crew tab.
  const [openJob, setOpenJob] = useState<string | null>(null);
  // ---- the right panel's width: dragged by its edge, remembered in this browser for this person
  const userId = useAuthStore((st) => st.user?.id ?? null);
  const row = useRef<HTMLDivElement | null>(null);
  const rowWidth = () => row.current?.clientWidth ?? (typeof window !== "undefined" ? window.innerWidth : 1280);
  const [panelWidth, setPanelWidth] = useState(() => loadWidth(userId) ?? PANEL_DEFAULT);
  const [dragging, setDragging] = useState(false);
  // The preview's own "widen": nearly the whole width, and back.
  const [widened, setWidened] = useState(false);
  const [, reflow] = useState(0);
  useEffect(() => {
    if (!wide) return;
    const heard = () => reflow((n) => n + 1);
    window.addEventListener("resize", heard);
    return () => window.removeEventListener("resize", heard);
  }, [wide]);
  const sideWidth = widened && side === "preview" ? widestWidth(rowWidth()) : clampWidth(panelWidth, rowWidth());
  // A service's "Preview" in the settings: the same start the Preview pane uses, then the pane itself.
  const startPreview = usePreviewStart(project.id);
  const forgetPreview = () => void qc.invalidateQueries({ queryKey: previewKey(project.id) });
  // "Tell the orchestrator instead", from an agent's page, arrives with what was being written there.
  const arrived = useLocation().state as { draft?: string } | null;
  const [prompt, setPrompt] = useState(() => (typeof arrived?.draft === "string" ? arrived.draft : ""));
  // ---- files on the message being written (dropped, pasted, picked, or a phone's camera)
  const attached = useAttachments(project.id);
  const [dropping, setDropping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSetup, setShowSetup] = useState(false);
  const projectChecks = project.check_commands ?? (project.check_command ? [project.check_command] : []);
  // A check for this one request (optional). Null: the box is closed and the project's own check is used.
  const [once, setOnce] = useState<string | null>(null);
  const [diff, setDiff] = useState<{ turnId: string; path: string } | null>(null);
  const [file, setFile] = useState<string | null>(null);

  // ---- the crew: which models work on this project, and as what
  const crew = useQuery({ queryKey: ["projects", "crew", project.id], queryFn: () => projectsApi.crew(project.id), staleTime: 60_000, retry: false });
  const hasCrew = crew.data?.has_crew === true;
  const [picking, setPicking] = useState(false);
  // Which way of setting the crew up was asked for (the first time: "Simple" or "Advanced"); null: as last time.
  const [pickMode, setPickMode] = useState<CrewMode | null>(null);
  // The map needs more room than the simple form: the dialog widens while it shows.
  const [crewMap, setCrewMap] = useState(false);
  const onCrewMode = useCallback((m: CrewMode) => setCrewMap(m === "advanced"), []);
  // A team the orchestrator proposed, being changed on the crew map: what is saved there answers its card.
  const [proposalAsk, setProposalAsk] = useState<Ask | null>(null);
  useEffect(() => {
    if (!picking) {
      setPickMode(null);
      setProposalAsk(null);
    }
  }, [picking]);
  const proposalActions = useMemo(
    () => ({
      change: (ask: Ask) => {
        setProposalAsk(ask);
        setPickMode("advanced");
        setPicking(true);
      },
    }),
    []
  );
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
  const saveCheck = useMutation({
    mutationFn: (commands: string[]) => projectsApi.update(project.id, { check_commands: commands }),
    onSuccess: refreshProject,
    onError: (e) => toast.error(apiErrorMessage(e, "The check couldn't be saved. Try again.")),
  });
  const saveSpeed = useMutation({
    mutationFn: (fast: boolean) => projectsApi.update(project.id, { prefer_speed: fast }),
    onSuccess: refreshProject,
    onError: (e) => toast.error(apiErrorMessage(e, "That couldn't be saved. Try again.")),
  });
  const saveDefault = useMutation({
    mutationFn: (minutes: number) => projectsApi.update(project.id, { decision_default_minutes: minutes }),
    onSuccess: refreshProject,
    onError: (e) => toast.error(apiErrorMessage(e, "That couldn't be saved. Try again.")),
  });

  // ---- "This project uses Docker": the kind of sandbox. Changed only by the owner's yes, and only while nothing is going.
  const [dockerError, setDockerError] = useState<string | null>(null);
  const setDocker = useMutation({
    mutationFn: (uses: boolean) => projectsApi.update(project.id, { uses_docker: uses }),
    onMutate: () => setDockerError(null),
    onSuccess: (p) => {
      qc.setQueryData(["projects", "one", project.id], p);
      refreshProject();
      toast.success(
        (p.uses_docker ? "This is a Docker project now. Its sandbox is made again when it is next needed." : "This is an ordinary project again. Its sandbox is made again when it is next needed.") +
          (p.preview_closed ? ` ${PREVIEW_STOPPED}` : "")
      );
      forgetPreview();
    },
    // The server's own sentence (it refuses while the project is working, paused or waiting).
    onError: (e) => setDockerError(apiErrorMessage(e, "That couldn't be changed. Try again.")),
  });
  // The one-time offer: the folder has Docker files. Asked of the computer once; never shown again after an answer.
  const dockerOffer = useQuery({
    queryKey: ["projects", "docker-offer", project.id],
    queryFn: () => projectsApi.dockerFiles(project.id),
    // Not offered where the computer says it can't make Docker sandboxes.
    enabled: project.docker_offer === true && project.uses_docker !== true && online && !dockerHint(project.computer).blocks,
    staleTime: Infinity,
    retry: false,
  });
  const noDockerOffer = useMutation({
    mutationFn: () => projectsApi.update(project.id, { docker_offer: false }),
    onSuccess: (p) => {
      qc.setQueryData(["projects", "one", project.id], p);
      refreshProject();
    },
    onError: (e) => toast.error(apiErrorMessage(e, "That couldn't be saved. Try again.")),
  });

  // ---- decisions the AI is waiting on the owner for
  const openAsks = work.asks.filter((a) => a.status === "open");
  const [answerError, setAnswerError] = useState<{ id: string; text: string } | null>(null);
  const answer = useMutation({
    mutationFn: (answers: AskAnswer[]) => projectsApi.answerAsks(project.id, answers),
    onMutate: () => setAnswerError(null),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["projects"] }),
    onError: (e, answers) => setAnswerError({ id: answers[0]?.id ?? "", text: apiErrorMessage(e, "Your answer couldn't be sent. Try again.") }),
  });
  // The count is in the browser tab too, so it is seen from another tab.
  const waitingCount = work.connected ? openAsks.length : (project.open_decisions ?? 0);
  useEffect(() => {
    const before = document.title;
    document.title = tabTitle(project.name, waitingCount);
    return () => {
      document.title = before;
    };
  }, [project.name, waitingCount]);

  const ask = useMutation({
    mutationFn: () => projectsApi.ask(threadId, { prompt: prompt.trim(), attachments: toWire(attached.items, project.binary_puts), ...(once !== null && once.trim() && !busyTurn ? { check_command: once.trim() } : {}) }),
    onMutate: () => setError(null),
    onSuccess: () => {
      setPrompt("");
      setOnce(null);
      attached.clear();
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
  // Rewind is asked from a message in the conversation (or from the history list): a question first, then the folder
  // goes back and the message is put back in the box, with what was attached to it, to change and send again.
  const [rewindTarget, setRewindTarget] = useState<RewindTarget | null>(null);
  const [rewindError, setRewindError] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [showTakenBack, setShowTakenBack] = useState(false);
  const rewind = useMutation({
    mutationFn: (target: RewindTarget) => projectsApi.rewind(project.id, target.turnId, !!busyTurn),
    onMutate: () => setRewindError(null),
    onSuccess: (r, target) => {
      afterRewind();
      setPrompt(target.text);
      attached.load(target.steer || target.attachments.length ? target.attachments : (r.restore?.attachments ?? []));
      setRewindTarget(null);
      setShowHistory(false);
      setTab("chat");
      forgetPreview();
      const stopped = r.preview_closed ? ` ${PREVIEW_STOPPED}` : "";
      toast.success((r.not_restored.length ? `Rewound, but ${r.not_restored.length} files couldn't be put back.` : "The folder is back to how it was. Your message is in the box to change and send again.") + stopped);
    },
    onError: (e) => setRewindError(apiErrorMessage(e, "The rewind didn't work. Nothing was changed.")),
  });
  const undo = useMutation({
    mutationFn: () => projectsApi.undoRewind(project.id),
    onSuccess: (r) => {
      afterRewind();
      forgetPreview();
      toast.success("The rewind was undone." + (r?.preview_closed ? ` ${PREVIEW_STOPPED}` : ""));
    },
    onError: (e) => toast.error(apiErrorMessage(e, "The rewind couldn't be undone.")),
  });
  const askRewind = (target: RewindTarget) => {
    setRewindError(null);
    setRewindTarget(target);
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

  // ---- a waiting decision is shown once, as its card in the conversation
  const conversation = useRef<HTMLDivElement | null>(null);
  const openIds = openAsks.map((a) => a.id).join(",");
  const openCards = () => Array.from(conversation.current?.querySelectorAll<HTMLElement>('[data-testid="decision-card"][data-status="open"]') ?? []);
  // A card that has just appeared is brought into view, once.
  const shownCards = useRef(new Set<string>());
  useEffect(() => {
    if (tab !== "chat" && !wide) return;
    const fresh = openCards().filter((el) => !shownCards.current.has(el.dataset.ask ?? ""));
    if (!fresh.length) return;
    for (const el of fresh) shownCards.current.add(el.dataset.ask ?? "");
    fresh[0].scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [openIds, stepCount, tab, wide]);
  // While one is scrolled out of view, a slim line by the message box says so and brings it back.
  const [unseen, setUnseen] = useState<string[]>([]);
  useEffect(() => {
    const root = conversation.current;
    const cards = openCards();
    if (!root || !cards.length || typeof IntersectionObserver === "undefined") {
      setUnseen((was) => (was.length ? [] : was));
      return;
    }
    const seen = new Map<string, boolean>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set((e.target as HTMLElement).dataset.ask ?? "", e.isIntersecting);
        setUnseen([...seen].filter(([, on]) => !on).map(([id]) => id));
      },
      { root, threshold: 0.15 }
    );
    for (const el of cards) io.observe(el);
    return () => io.disconnect();
  }, [openIds, stepCount, tab]);
  const showDecision = () => {
    const cards = openCards();
    (cards.find((el) => unseen.includes(el.dataset.ask ?? "")) ?? cards[0])?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  };
  // One asked in another conversation of this project has no card of its own here: it is drawn at the end, so it can still be answered.
  const askedElsewhere = work.connected ? openAsks.filter((a) => !work.turns.some((t) => t.id === a.turn_id)) : [];
  const seats = useMemo(() => seatsByJob(work.agents), [work.agents]);

  const cantAsk = !project.model ? "Choose a model first." : null;
  const whoWorks = hasCrew
    ? crewLine(crew.data?.members ?? [], (m) => crew.data?.models.find((x) => x.provider_id === m.provider_id && x.model_id === m.model_id)?.name ?? shortModel(m.model_id))
    : project.model
      ? (usable.find((m) => `${m.provider_id}|${m.model_id}` === modelKey)?.display_name ?? project.model.model_id)
      : "No model chosen";
  // "Move to another computer" is put in front of the owner only when it is needed.
  const moveWhy = needsMove(project, online, work.awaySince);
  // The slim crew line in the conversation leads to the crew panel: a tab on a phone, already beside the chat on a wide screen.
  const crewPanel = useRef<HTMLDivElement | null>(null);
  const crewMembers = useMemo(
    () => mapMembers(crew.data?.members ?? [], (m) => crew.data?.models.find((x) => x.provider_id === m.provider_id && x.model_id === m.model_id)?.name ?? shortModel(m.model_id)),
    [crew.data]
  );
  const showCrew = () => {
    setTab("crew");
    setSide("crew");
    requestAnimationFrame(() => crewPanel.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  };
  // While it works, what is typed goes to the work that is going: no model or computer needed to keep it.
  // Whether the model a message goes to sees pictures, and which crew members do when the orchestrator doesn't.
  const sees = project.sees_images === true;
  const crewSees = (project.crew_sees_images ?? []).map((m) => crew.data?.models.find((x) => x.model_id === m.model_id)?.name ?? shortModel(m.model_id));
  const filesWhy = blocked(attached.items, sees);
  const canSend = !!prompt.trim() && !ask.isPending && !filesWhy && (busyTurn ? true : !!project.model && online);
  // Messages taken back by a rewind stay, greyed out, until something new is sent; after that they fold into one line.
  // Each prompt's own live output and jobs: a prompt is drawn again only when what it shows changes.
  const outputOf = useMemo(() => {
    const mine: Record<string, Record<string, string>> = {};
    if (Object.keys(work.output).length === 0) return mine;
    for (const t of work.turns) {
      for (const s of work.steps[t.id] ?? []) {
        if (s.request_id && s.request_id in work.output) (mine[t.id] ??= {})[s.request_id] = work.output[s.request_id];
      }
    }
    return mine;
  }, [work.output, work.steps, work.turns]);
  const jobsOf = useMemo(() => {
    const mine: Record<string, Job[]> = {};
    for (const j of work.jobs) (mine[j.turn_id] ??= []).push(j);
    return mine;
  }, [work.jobs]);
  // What a prompt can ask for, as functions that never change (each reads the page as it is now).
  const latest = useRef<TurnHandlers | null>(null);
  latest.current = {
    rewind: (t, what) => askRewind({ turnId: t.id, request: t.prompt, ...what }),
    stop: (turnId) => stop.mutate(turnId),
    carryOn: (turnId) => carryOn.mutate(turnId),
    raise: (gate, micros) => raise.mutate({ gate, micros }),
    answer: (a) => answer.mutate([a]),
    openChange: (turnId, path) => setDiff({ turnId, path }),
    openPreview,
    showCrew,
    dockerOff: () => setDocker.mutate(false),
  };
  const turnActions = useMemo<TurnHandlers>(
    () => ({
      rewind: (t, what) => latest.current?.rewind(t, what),
      stop: (turnId) => latest.current?.stop(turnId),
      carryOn: (turnId) => latest.current?.carryOn(turnId),
      raise: (gate, micros) => latest.current?.raise(gate, micros),
      answer: (a) => latest.current?.answer(a),
      openChange: (turnId, path) => latest.current?.openChange(turnId, path),
      openPreview: () => latest.current?.openPreview(),
      showCrew: () => latest.current?.showCrew(),
      dockerOff: () => latest.current?.dockerOff(),
    }),
    []
  );
  const lastKept = work.turns.reduce((at, t, i) => (t.rewound ? at : i), -1);
  const takenBackBefore = work.turns.filter((t, i) => t.rewound && i < lastKept).length;
  const send = () => {
    if (canSend) ask.mutate();
  };

  const chat = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div ref={conversation} className="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto px-3 py-4 md:px-5" data-testid="conversation">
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
        {takenBackBefore > 0 && (
          <button type="button" data-testid="taken-back" aria-expanded={showTakenBack} onClick={() => setShowTakenBack(!showTakenBack)} className="flex items-center gap-1.5 self-start rounded-lg px-1 py-1 text-xs text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)]">
            <Undo2 className="h-3.5 w-3.5" aria-hidden />
            {takenBackBefore} earlier request{takenBackBefore === 1 ? " was" : "s were"} taken back by a rewind · {showTakenBack ? "Hide" : "Show"}
          </button>
        )}
        {work.turns.map((t, i) => (t.rewound && i < lastKept && !showTakenBack) ? null : (
          <ConversationTurn
            key={t.id}
            actions={turnActions}
            rewindable={online || !!busyTurn}
            turn={t}
            steps={work.steps[t.id] ?? NO_STEPS}
            output={outputOf[t.id] ?? NO_OUTPUT}
            writing={work.writing[t.id]}
            gate={work.gates.find((g) => g.turn_id === t.id && g.status === "pending") ?? null}
            online={online}
            computerName={computerName}
            awaySince={work.awaySince ?? project.computer?.last_seen_at ?? null}
            // Only a paused prompt shows the budget (its question): the others are not drawn again for every cent spent.
            budgetMicros={t.status === "paused" ? budget : 0}
            spentMicros={t.status === "paused" ? spent : 0}
            busy={stop.isPending || carryOn.isPending || raise.isPending}
            asks={work.asks}
            answering={answer.isPending}
            answerError={answerError}
            error={busyTurn?.id === t.id && !ask.isError ? error : null}
            puts={work.puts[t.id]}
            dockerOff={project.uses_docker === true && !busyTurn}
            dockerBusy={setDocker.isPending}
            dockerError={dockerError}
            jobs={jobsOf[t.id] ?? NO_JOBS}
            agents={work.agents}
          />
        ))}
        {askedElsewhere.length > 0 && (
          <div data-testid="asked-elsewhere" className="flex flex-col gap-2">
            <p className="text-xs text-[var(--text-muted)]">Asked in another conversation of this project</p>
            {askedElsewhere.map((a) => (
              <DecisionCard key={a.id} ask={a} by={askedByWords(a, seats)} busy={answer.isPending} error={answerError} onAnswer={(one) => answer.mutate([one])} />
            ))}
          </div>
        )}
        <div ref={bottom} aria-hidden className="h-px" />
      </div>

      <div className="shrink-0 border-t border-[var(--border)] bg-[var(--bg)] px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 md:px-5">
        {!online && !busyTurn && project.computer && (
          <div className="mb-2">
            <Away name={computerName} working={false} since={work.awaySince} />
          </div>
        )}
        {moveWhy && (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-card border border-[var(--border)] bg-[var(--hover)] p-3" data-testid={moveWhy === "removed" ? "no-computer" : "long-away"} role="status">
            <p className="min-w-0 text-sm text-[var(--text)]">
              {moveWhy === "removed"
                ? "This project's computer was removed, so nothing can be done in its folder. If the folder is on another of your computers now, move the project there. You can still read everything here."
                : "This project's computer has been away for more than a day. If the folder is on another of your computers now, you can move the project there."}
            </p>
            <Button size="sm" onClick={() => setMoving(true)}>
              Move to another computer
            </Button>
          </div>
        )}
        {!work.connected && work.turns.length > 0 && <p className="mb-2 text-xs text-[var(--text-muted)]">Reconnecting to Promptly…</p>}
        {!busyTurn && crew.isSuccess && !hasCrew && !noCrewPrompt && (crew.data?.models.length ?? 0) > 0 && (
          <CrewPrompt
            onSetUp={(mode) => {
              setPickMode(mode);
              setPicking(true);
            }}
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
        {!busyTurn && project.docker_offer === true && project.uses_docker !== true && !dockerHint(project.computer).blocks && dockerOffer.data?.offer === true && dockerOffer.data.found.length > 0 && (
          <DockerOfferCard
            found={dockerOffer.data.found}
            busy={setDocker.isPending || noDockerOffer.isPending}
            error={dockerError}
            onUse={() => setDocker.mutate(true)}
            onNotNow={() => noDockerOffer.mutate()}
          />
        )}
        <DecisionCue count={unseen.length ? openAsks.length : 0} onShow={showDecision} />
        {history.data?.can_undo && <UndoRewindBar busy={undo.isPending} onUndo={() => undo.mutate()} />}
        <AttachmentTray items={attached.items} sees={sees} crewSees={crewSees} binaryPuts={project.binary_puts} onRemove={attached.remove} onChange={attached.patch} onChooseModel={() => setShowSetup(true)} />
        <form
          className={cn("flex items-end gap-1 rounded-2xl", dropping && "outline-dashed outline-2 outline-[var(--accent)]")}
          data-testid="composer"
          {...dropHandlers(attached.add, setDropping)}
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <AttachButtons onFiles={attached.add} disabled={ask.isPending} />
          <label htmlFor="proj-prompt" className="sr-only">
            What do you want done?
          </label>
          <textarea
            id="proj-prompt"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onPaste={(e) => pasteFiles(e, attached.add)}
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
        {filesWhy && <p className="mt-1.5 text-xs text-[var(--text-muted)]" data-testid="files-why">{filesWhy}</p>}
        {busyTurn && (
          <p className="mt-1.5 text-xs text-[var(--text-muted)]" data-testid="steer-hint">
            {busyTurn.status === "running"
              ? "It is still working. What you send now is read by the AI before its next step; it doesn't start anything new."
              : busyTurn.pause_reason === "decision"
                ? "It is waiting on you. Answer the decisions above, or send a message: the AI reads it, and the decisions stay open until you answer them."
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
          {/* One quiet line: who does the work and whether it is checked. The settings themselves are behind it. */}
          <button type="button" onClick={() => (hasCrew ? setPicking(true) : setShowSetup(true))} data-testid="setup-line" className="min-w-0 truncate text-left hover:text-[var(--text)] hover:underline">
            {whoWorks}
            {once !== null && once.trim() ? " · a different check for the next request" : ""}
          </button>
          {projectChecks.length === 0 && (once === null || !once.trim()) && (
            <button type="button" onClick={() => setShowSetup(true)} data-testid="setup-check" className="shrink-0 font-medium text-[#D97757] hover:underline">
              No check set: add one
            </button>
          )}
          {cantAsk && <span>{cantAsk}</span>}
        </div>
      </div>
    </div>
  );

  const files = (
    <div className="flex min-w-0 flex-col" data-testid="files">
      <div className="flex items-center justify-between gap-2 px-3 pt-3" title="Read from your computer, to look at only. A dot marks what the last prompt changed.">
        <p className="min-w-0 truncate text-sm font-medium text-[var(--text)]">{project.folder.name}</p>
        {changed.size > 0 && (
          <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-xs text-[var(--text-muted)]">
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" /> changed last time
          </span>
        )}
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
      <p className="px-3 pb-3 text-xs text-[var(--text-muted)]">To look at only.</p>
    </div>
  );

  const crewPane = (
    <div className="p-3" ref={crewPanel}>
      <CrewPanel
        projectId={project.id}
        jobs={work.jobs}
        agents={work.agents}
        hasCrew={hasCrew}
        members={crewMembers}
        open={openJob}
        onOpen={setOpenJob}
        onSetUp={busyTurn ? undefined : () => setPicking(true)}
        onTellOrchestrator={(draft) => {
          setPrompt(draft);
          setTab("chat");
        }}
      />
    </div>
  );

  // Under the jobs: what is still to do and the decisions recorded, each only when it has something in it. The History
  // entry (rewinding is done from the messages themselves; the list of every request is one tap away) and what the AI
  // is always told are behind one quiet line, closed until asked for. On a phone this is the History tab, so it is open.
  const notesOpen = showNotes || !wide;
  const past = (
    <div className="flex min-w-0 flex-col gap-4 p-3">
      {memory.data && <MemoryPanel memory={memory.data} onStrike={(did, struck) => strike.mutate({ did, struck })} />}
      {wide && (
        <button
          type="button"
          data-testid="project-notes"
          aria-expanded={showNotes}
          onClick={() => setShowNotes(!showNotes)}
          className="flex items-center gap-1 self-start rounded-lg py-1 pr-2 text-xs text-[var(--text-muted)] hover:text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          {showNotes ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
          History and notes
        </button>
      )}
      {notesOpen && (
        <button
          type="button"
          data-testid="open-history"
          onClick={() => setShowHistory(true)}
          className="flex w-full items-center gap-2 rounded-card border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-left text-sm text-[var(--text)] hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <HistoryIcon className="h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block font-medium">History</span>
            <span className="block text-xs text-[var(--text-muted)]">
              {history.data ? `${history.data.turns.length} request${history.data.turns.length === 1 ? "" : "s"} in this project` : "Every request in this project"}. To rewind, use the control on a message you sent.
            </span>
          </span>
        </button>
      )}
      {notesOpen && memory.data && <MemoryAbout memory={memory.data} />}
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

  const sideButton = (which: Side, label: string, icon: ReactNode, testId: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={side === which}
      data-testid={testId}
      onClick={() => {
        setSide(which);
        // (Kept in step, so narrowing the window lands on the same thing.)
        setTab(which);
      }}
      className={cn(
        "inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 border-b-2 px-3 text-xs font-medium",
        side === which ? "border-[var(--accent)] text-[var(--text)]" : "border-transparent text-[var(--text-muted)] hover:text-[var(--text)]"
      )}
    >
      {icon}
      {label}
    </button>
  );

  return (
    <ProposalContext.Provider value={proposalActions}>
      <TopNav
        title={project.name}
        actions={
          <>
            <Button size="sm" variant="ghost" onClick={() => setShowSetup(true)} aria-label="Project settings" title="Project settings" data-testid="open-settings" className="!px-2">
              <Settings className="h-4 w-4" />
            </Button>
            <Button size="sm" onClick={onNewThread} leftIcon={<Plus className="h-3.5 w-3.5" />}>
              <span className="hidden sm:inline">New conversation</span>
              <span className="sm:hidden">New</span>
            </Button>
          </>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* One line: back, the conversation, where the folder is, the budget. The computer's name is on hover and in the settings. */}
        <div className="flex shrink-0 items-center gap-x-3 border-b border-[var(--border)] px-3 py-1.5 md:px-5">
          <Link to="/projects" className="inline-flex shrink-0 items-center gap-1 text-sm text-[var(--text-muted)] hover:text-[var(--text)]" aria-label="Back to your projects">
            <ArrowLeft className="h-4 w-4" /> <span className="hidden sm:inline">Projects</span>
          </Link>
          {threads.length > 1 && (
            <select aria-label="Conversation" value={threadId} onChange={(e) => onThread(e.target.value)} className="h-8 max-w-[11rem] shrink-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-sm text-[var(--text)]">
              {threads.map((t, i) => (
                <option key={t.id} value={t.id}>
                  {t.title || `Conversation ${threads.length - i}`}
                </option>
              ))}
            </select>
          )}
          <FolderWhere className="min-w-0 flex-1" path={project.folder.path} name={project.folder.name} computer={computerName} away={!!project.computer && !online} quiet />
          <div className="w-32 shrink-0 sm:w-40">
            <BudgetMeter spentMicros={spent} budgetMicros={budget} compact />
          </div>
        </div>
        <div role="tablist" aria-label="Project" className="flex shrink-0 border-b border-[var(--border)] lg:hidden">
          {tabButton("chat", waitingCount > 0 ? `Chat (${waitingCount})` : "Chat")}
          {tabButton("crew", "Crew")}
          {tabButton("preview", "Preview")}
          {tabButton("files", "Files")}
          {tabButton("history", "History")}
        </div>
        <div className="flex min-h-0 flex-1" ref={row}>
          <div className={cn("min-h-0 min-w-0 flex-1", wide || tab === "chat" ? "flex" : "hidden")}>{chat}</div>
          {wide && (
            <PanelResizer
              width={sideWidth}
              total={rowWidth}
              onWidth={(w) => {
                setWidened(false);
                setPanelWidth(w);
              }}
              onDone={(w) => saveWidth(w, userId)}
              onDragging={setDragging}
            />
          )}
          {/* The right side: Crew, Preview and Files. On a phone each is a tab of its own; from lg it is one panel, switched by the strip at its top, as wide as it was left. */}
          <div
            data-testid="side-panel"
            data-side={side}
            style={wide ? { width: sideWidth } : undefined}
            className={cn("relative min-h-0 w-full min-w-0 flex-col lg:shrink-0", wide || tab === "preview" || tab === "crew" || tab === "history" || tab === "files" ? "flex" : "hidden")}
          >
            {wide && (
              <div role="tablist" aria-label="Beside the conversation" className="flex shrink-0 border-b border-[var(--border)]">
                {sideButton("crew", "Crew", <Users className="h-3.5 w-3.5" aria-hidden />, "side-crew")}
                {sideButton("preview", "Preview", <MonitorPlay className="h-3.5 w-3.5" aria-hidden />, "preview-toggle")}
                {sideButton("files", "Files", <FolderTree className="h-3.5 w-3.5" aria-hidden />, "side-files")}
              </div>
            )}
            <div className={cn("min-h-0 min-w-0 flex-1", (wide ? side === "preview" : tab === "preview") ? "flex" : "hidden")}>
              <PreviewPane
                projectId={project.id}
                projectName={project.name}
                folderName={project.folder.name}
                online={online}
                computerName={computerName}
                active={wide ? beside : tab === "preview"}
                usesDocker={project.uses_docker === true}
                widened={wide ? widened : undefined}
                onWiden={wide ? () => setWidened((v) => !v) : undefined}
              />
            </div>
            <aside className={cn("min-h-0 w-full flex-1 overflow-y-auto", (wide ? side === "files" : tab === "files") ? "block" : "hidden")}>{files}</aside>
            <aside className={cn("min-h-0 w-full flex-1 overflow-y-auto", (wide ? side === "crew" : tab === "crew" || tab === "history") ? "block" : "hidden")}>
              <div className={cn(wide || tab === "crew" ? "block" : "hidden", "border-b border-[var(--border)]")}>{crewPane}</div>
              {!openJob && <div className={cn(wide || tab === "history" ? "block" : "hidden")}>{past}</div>}
            </aside>
            {/* While the edge is dragged the preview's frame would take the pointer: a sheet lies over the panel until it is let go. */}
            {dragging && <div data-testid="drag-sheet" className="absolute inset-0 z-20 cursor-col-resize" />}
          </div>
        </div>
      </div>

      <Modal
        open={showSetup}
        onClose={() => {
          setShowSetup(false);
          setDockerError(null);
        }}
        title="Project settings" description={project.name} widthClass="max-w-xl">
        {showSetup && (
          <ProjectSettings
            project={project}
            hasCrew={hasCrew}
            crewWords={whoWorks}
            models={usable}
            anyCustom={(models.data ?? []).some((m) => m.is_custom)}
            busy={!!busyTurn}
            online={online}
            awaySince={work.awaySince}
            suggestions={suggestions.data ?? []}
            saving={saveCheck.isPending || noSuggestions.isPending || saveDefault.isPending || saveSpeed.isPending}
            once={busyTurn ? null : once}
            onModel={(key) => setModel.mutate(key)}
            onCrew={() => {
              setShowSetup(false);
              setPicking(true);
            }}
            onChecks={(commands) => saveCheck.mutate(commands, { onSuccess: () => commands.length === 1 && projectChecks.length === 0 && toast.success(`Saved. Promptly will run "${commands[0]}" after each request.`) })}
            onNoSuggestions={() => noSuggestions.mutate()}
            onOnce={setOnce}
            onDefaultMinutes={(m) => saveDefault.mutate(m)}
            onSpeed={(fast) => saveSpeed.mutate(fast)}
            onMove={() => {
              setShowSetup(false);
              setMoving(true);
            }}
            dockerSaving={setDocker.isPending}
            dockerError={dockerError}
            onDocker={(uses) => setDocker.mutate(uses)}
            services={
              <ServicesList
                projectId={project.id}
                busy={startPreview.isPending}
                onPreview={(port) => {
                  // The real thing: preview.open {port}, then the pane it shows in.
                  startPreview.mutate({ port });
                  setShowSetup(false);
                  openPreview();
                }}
              />
            }
          />
        )}
      </Modal>
      <Modal open={showHistory} onClose={() => setShowHistory(false)} title="History" description="Every request in this project, newest first." widthClass="max-w-xl">
        {showHistory &&
          (history.data ? (
            <HistoryList
              history={history.data}
              busy={rewind.isPending || undo.isPending}
              onRewind={(tid, text) => askRewind({ turnId: tid, text, attachments: [], steer: false, request: text })}
              onUndo={() => undo.mutate()}
            />
          ) : (
            <Skeleton className="h-24 rounded-2xl" />
          ))}
      </Modal>
      <RewindDialog
        target={rewindTarget}
        working={!!busyTurn}
        limits={history.data?.rewind_does_not_restore ?? []}
        busy={rewind.isPending}
        error={rewindError}
        onConfirm={() => rewindTarget && rewind.mutate(rewindTarget)}
        onClose={() => setRewindTarget(null)}
      />
      <Modal
        open={picking}
        onClose={() => !saveCrew.isPending && setPicking(false)}
        title={hasCrew ? "This project's crew" : "Set up a crew"}
        description="Which models work on this project, and what each one does."
        widthClass={crewMap ? "max-w-[min(96vw,1700px)]" : "max-w-3xl"}
      >
        {crew.data ? (
          <CrewSetup
            key={picking ? `open-${proposalAsk?.id ?? ""}` : "closed"}
            projectId={project.id}
            initial={pickMode}
            onMode={onCrewMode}
            // Changing a proposed team: the map opens with that team in it. Nothing is saved until Save.
            info={proposalAsk ? { ...crew.data, members: proposedMembers(proposalAsk), has_crew: true } : crew.data}
            saveLabel={proposalAsk ? "Save and use this team" : undefined}
            busy={saveCrew.isPending}
            error={crewError}
            onSave={(members) => {
              const asked = proposalAsk;
              saveCrew.mutate(members, { onSuccess: () => asked && answer.mutate([{ id: asked.id, option: 1 }]) });
            }}
            onCancel={() => setPicking(false)}
          />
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
    </ProposalContext.Provider>
  );
}
