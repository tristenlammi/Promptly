import { apiClient } from "./client";

/**
 * Projects (``/api/projects``): a model works in one folder on one of your own
 * computers. So far: connecting a computer, and making a project on it.
 *
 * For admin accounts only, and only once an admin has turned it on: for
 * everyone else every call here is a 404 and ``available`` says no.
 * Mirrors ``backend/app/projects/router.py`` and ``runner_router.py``.
 */

export interface Computer {
  id: string;
  name: string;
  platform: string;
  online: boolean;
  version: string | null;
  last_seen_at: string | null;
  created_at: string | null;
  /** Whether Docker projects work on this computer, as it said when its sandbox engine last started. A hint only.
   *  null (or absent): an older Promptly Desktop that doesn't say. ``reason``: its plain words when not available. */
  docker?: { available: boolean; reason: string } | null;
}

/** A folder on a computer: the id that computer gave it and its name.
 *  ``path``: where it is on that computer, when the computer said so. Text to
 *  show its owner and nothing else: nothing is ever opened or addressed by it. */
export interface Folder {
  id: string;
  name: string;
  git?: boolean;
  path?: string | null;
}

/** A decision the AI asked the owner for (``ask_owner``). */
export interface AskOption {
  label: string;
  /** One line: what choosing this leads to. */
  leads_to: string;
}

/** One member of a team the orchestrator proposed (a decision card's ``proposal``). */
export interface ProposedMember {
  key: string;
  parent: string | null;
  role: Role;
  provider_id: string;
  model_id: string;
  /** The member's own name ("UI builder"). (A team proposed before members had names has the model's name here, and no ``model_name``.) */
  name?: string;
  /** The model's name, as people know it. */
  model_name?: string;
  good_at?: string;
  prompt?: string;
}

/** A saved team: a crew's shape under a name, to start another project from. */
export interface CrewTemplate {
  id: string;
  name: string;
  members: CrewMember[];
  created_at: string | null;
}

export interface Ask {
  id: string;
  /** Its number in the project: "decision 3". */
  n: number;
  turn_id: string;
  title: string;
  question: string;
  options: AskOption[];
  /** Which option the AI recommends (0 is the first), if it said. */
  recommended: number | null;
  /** Whether the owner may answer in their own words. */
  allow_other: boolean;
  blocks: { everything: boolean; work: string };
  /** Asked by a head for its own part of the work (its job), not by the orchestrator. */
  job_id?: string | null;
  /** A team the orchestrator proposed: its members and a rough word for its cost. Nothing is saved from it until the owner says so. */
  proposal?: { members: ProposedMember[]; tier?: { name: string; words: string } } | null;
  /** What the AI said it keeps doing that depends on none of the answers. */
  meanwhile: string;
  status: "open" | "answered" | "cancelled";
  /** ``by: "default"``: nobody answered in time, so the recommended option was taken ("chosen for you"). */
  answer: { option: number | null; text: string; by: "owner" | "default"; changed?: boolean; minutes?: number } | null;
  /** When the recommended option is taken by itself, if the project is set up to. */
  auto_at: string | null;
  created_at: string | null;
  answered_at: string | null;
}

export interface AskAnswer {
  id: string;
  option?: number;
  text?: string;
}

/** A file as it was taken when attached (before it is sent). */
export interface Attachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** ``image``: given to a model that sees as a picture. ``document``: read into text. ``file``: only named. */
  kind: "image" | "document" | "file";
  /** A PDF's pages. */
  pages: number | null;
  /** How much text the document had, and whether only the first part of it is given to the AI. */
  chars: number | null;
  cut: boolean;
  read_chars: number | null;
  /** Whether "Put this in the project" is possible (any file, up to a size). */
  can_put: boolean;
  /** How it would be put: ``text`` in one write, or ``file`` in pieces (which needs a newer Promptly Desktop). */
  put_as?: "text" | "file";
  default_path: string;
}

/** An attachment as it is kept on a message. */
export interface Attached {
  id: string;
  name: string;
  kind: "image" | "document" | "file";
  size?: number;
  mime?: string;
  pages?: number | null;
  chars?: number | null;
  cut?: boolean;
  /** Where in the project folder it was put, when the owner asked for that. */
  put?: string | null;
  /** A picture sent to a model that can't see it, described by the owner. */
  unseen?: boolean;
  /** A picture the orchestrator can't see, for a crew member that can. */
  hand?: boolean;
}

/** What is sent with a message for each attachment. */
export interface AttachedIn {
  id: string;
  put_path?: string | null;
  unseen_ok?: boolean;
  hand?: boolean;
}

export interface Project {
  id: string;
  name: string;
  folder: Folder;
  /** Whether the model a message goes to can see pictures, and which other crew members can. */
  sees_images?: boolean;
  crew_sees_images?: { role: string; model_id: string }[];
  /** null once its computer has been removed. */
  computer: Computer | null;
  /** US dollars × 1,000,000. */
  budget_micros: number;
  spent_micros: number;
  network_mode: "open" | "allowed";
  /** The model that works in it, once one is chosen. */
  model?: { provider_id: string; model_id: string } | null;
  /** The command Promptly runs after each prompt to see that the work is right (the first, if several). */
  check_command?: string | null;
  /** All of them, run in order; all must pass. */
  check_commands?: string[];
  /** False once the owner said "not now" to check commands found in the folder. */
  suggest_checks?: boolean;
  /** Where a provider has several hosts for a model: the fastest (the default) or the cheapest. */
  prefer_speed?: boolean;
  /** Decisions the AI is waiting on the owner for. */
  open_decisions?: number;
  /** "If I don't answer in N minutes, go with the recommended option." null: off. */
  decision_default_minutes?: number | null;
  /** "This project uses Docker": its sandbox has a container engine of its own. */
  uses_docker?: boolean;
  /** On the answer to a change of kind only: an open preview was stopped with the old sandbox. */
  preview_closed?: boolean;
  /** True while the one-time "this folder has Docker files" offer may still be shown. */
  docker_offer?: boolean;
  /** False: this computer's Promptly Desktop is known to be too old to take files that aren't plain text. */
  binary_puts?: boolean | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface BudgetFloor {
  min_micros: number;
  /** One plain sentence: what the smallest budget is and why. */
  why: string;
}

/** What is asking to be connected, behind a code. */
export interface ConnectRequest {
  name: string;
  platform: string;
  status: "pending" | "approved" | "denied";
  /** Set when this is a computer you connected before: allowing it connects that one again. */
  again?: { name: string; removed: boolean };
}

/** A folder already chosen on a computer, and the project of yours that is on it (if any). */
export interface KnownFolder extends Folder {
  project?: { id: string; name: string } | null;
}

/** What has become of the folder window opened on a computer. */
export interface PickState {
  state: "none" | "waiting" | "picked" | "cancelled" | "refused" | "failed" | "expired";
  folder?: Folder;
  /** Why it ended without a folder, in plain words. */
  error?: string;
  /** How long it has been open, and how long it stays open, in seconds. */
  seconds?: number;
  wait_seconds?: number;
  online?: boolean;
}

export interface Thread {
  id: string;
  project_id: string;
  title: string;
  turns: number;
  updated_at: string | null;
}

export type TurnStatus = "running" | "done" | "stopped" | "failed" | "interrupted" | "paused";
/** What code can say about how a prompt ended. Never the model's own claim. */
export type TurnState = "checked" | "check_failed" | "not_checked" | "stopped" | "failed";

export interface ChangedFile {
  path: string;
  change: "added" | "modified" | "deleted";
  added?: number | null;
  removed?: number | null;
}

export interface CheckResult {
  command: string;
  ran: number;
  passed: boolean;
  exit: number | null;
  timed_out: boolean;
  tail: string | null;
  /** The folder at the end is the folder the check ran on. */
  after_last_change: boolean;
  passed_on_rerun: boolean;
  fix_rounds: number;
  /** Each command of the last round, in order. One that wasn't reached has ``ran`` false. */
  parts?: { command: string; ran: boolean; passed?: boolean; exit?: number | null; timed_out?: boolean; tail?: string | null }[];
}

/** A check command the folder looks set up for, found by code in its own files. */
export interface CheckSuggestion {
  command: string;
  why: string;
}

export interface TurnSummary {
  state: TurnState;
  check?: CheckResult | null;
  /** null: the computer couldn't be asked what changed. Absent: stopped while paused, never asked. */
  files?: ChangedFile[] | null;
  counts?: { model_calls: number; tool_calls: number; edits: number; commands: number; failed_calls: number };
  tokens?: { input: number; output: number };
  cost_micros?: number | null;
  /** By how much replies ran past what was set aside for them, in all. */
  over_hold_micros?: number;
  model?: string | null;
  flags?: { code: string; files?: string[] }[];
  /** The model's own closing words: shown apart from the summary. */
  words?: string | null;
  error?: string;
  /** The computer's own reason for the failure (its engine's error line), secrets hidden and cut to size. */
  error_detail?: string;
  /** Why a Docker project's sandbox couldn't be used, when that is what failed. */
  error_code?: "docker_unavailable" | "docker_not_ready" | "docker_wall" | "docker_old" | string;
  /** Set when it ended before anything was done in the folder: the sandbox never started, or the work never got that far. */
  not_started?: "sandbox" | "work";
  /** With a crew: each job's record as code kept it. */
  jobs?: SummaryJob[];
  /** With a crew: what each model used for this prompt. */
  by_model?: ModelUse[];
}

// ------------------------------------------------------------------ the crew

export type Role = "orchestrator" | "builder" | "scout" | "reviewer" | "adviser";
export type JobState = "waiting" | "running" | "checked" | "landing" | "landed" | "sent_back" | "done" | "failed" | "stopped";
export type AgentState = "waiting" | "running" | "paused" | "interrupted" | "done" | "failed" | "stopped" | "handed_over";

export interface JobCheck {
  command?: string | null;
  passed?: boolean | null;
  exit?: number | null;
  timed_out?: boolean | null;
  tail?: string | null;
  /** It passed on this job's work together with what landed before it. */
  combined?: boolean;
  after_last_change?: boolean;
}

export interface Review {
  ok?: boolean | null;
  notes?: string;
  model?: string;
  /** On a reviewer's own job: the job it read. */
  of?: string;
}

/** What an agent was asked to do for a prompt. Its state is set by code only. */
export interface Job {
  id: string;
  turn_id: string;
  n: number;
  role: Role;
  title: string;
  brief: string;
  files: string[];
  check_command: string | null;
  state: JobState;
  reason: string | null;
  /** Why it went to the model it did: the orchestrator's few words, or the strengths that matched. */
  pick_why?: string | null;
  /** The number of the job of this prompt this one replaces (one the orchestrator stopped and started again). */
  replaces?: number | null;
  /** The job of the head that handed this one out (null: the orchestrator did). */
  parent?: string | null;
  check: JobCheck | null;
  check_rounds: number;
  sent_back: number;
  handovers: number;
  rebriefed?: number;
  stopped_by: string | null;
  files_changed: ChangedFile[] | null;
  review: Review | null;
  /** The agent's own closing words. Its account, not checked. */
  report: string | null;
  clean: boolean | null;
  timeline: { at: string; state: JobState; why?: string }[];
  started_at: string | null;
  ended_at: string | null;
}

/** One subagent run: a model working on a job. */
export interface Agent {
  id: string;
  turn_id: string;
  job_id: string;
  role: Role;
  model: { provider_id: string | null; model_id: string };
  state: AgentState;
  reason: string | null;
  /** One line, written by code, saying what it is doing right now. */
  now: string;
  in_copy: boolean;
  in_folder: boolean;
  tokens: { input: number; output: number };
  cost_micros: number;
  model_calls: number;
  handover_from: string | null;
  /** The crew member it was started as (its key in the crew), when known. */
  member?: string | null;
  /** That member's name when the job was given to it. */
  seat?: string | null;
  running: boolean;
  started_at: string | null;
  ended_at: string | null;
}

export interface AgentDetail extends Agent {
  brief: string;
  /** The name of the head of the crew that gave it this job (null: the orchestrator did). */
  given_by?: string | null;
  job: Job | null;
  steps: Step[];
  live: { request_id: string | null; out: string; text: string } | null;
}

export interface SummaryJob {
  n: number;
  id: string;
  role: Role;
  title: string;
  state: JobState;
  reason: string | null;
  models: string[];
  check: (JobCheck & { ran?: boolean; fix_rounds?: number }) | null;
  files: ChangedFile[] | null;
  tokens: { input: number; output: number };
  cost_micros: number;
  sent_back: number;
  handovers: number;
  clean: boolean | null;
  review: Review | null;
  words: string | null;
}

export interface ModelUse {
  provider_id: string | null;
  model_id: string | null;
  role: string;
  input: number;
  output: number;
  cost_micros: number;
  agents: number;
}

export interface Judged {
  ok: boolean;
  why: string | null;
  code: string | null;
  name: string;
  tools: "yes" | "checked" | "failed" | "no" | "unknown";
  context: number | null;
  price: { input_micros_per_mtok: number; output_micros_per_mtok: number } | null;
}

/** One member of a crew: one named agent on one model, doing one job at a time. The same model can be several members. */
export interface CrewMember {
  role: Role;
  fallback: boolean;
  provider_id: string;
  model_id: string;
  /** The member's own name ("UI builder"): one of its own within the crew. Blank: the server gives it one ("Builder 2"). */
  name?: string;
  /** The owner's own note about this model. The orchestrator is shown it. */
  note: string;
  /** What the owner uses this member for ("creative writing, page copy"). Apart from its role; on the orchestrator's team sheet. */
  good_at?: string;
  /** The tree: this member's key, and the key of the member it reports to (null: the orchestrator). */
  key?: string;
  parent?: string | null;
  /** The owner's own instructions for this member (added to its role's prompt; they change nothing it may do). */
  prompt?: string;
  /** An optional cap on what this member's branch may spend, inside the project's budget. */
  budget_micros?: number | null;
  /** From the server only: the model's name, and the short notes this member has kept from its earlier jobs in this project. */
  model_name?: string;
  notebook?: string;
}

/** A model this person could put in a crew, with what it can be and why not. */
export interface CrewModel {
  provider_id: string;
  provider_name: string;
  model_id: string;
  name: string;
  context: number | null;
  tools: Judged["tools"];
  price: Judged["price"];
  roles: { builder: Judged; adviser: Judged };
}

/** This owner's own runs with a model. Counts and shares, never a ranking. */
export interface Score {
  provider_id: string | null;
  model_id: string;
  role: string;
  enough: boolean;
  need: number;
  jobs: number;
  clean: number | null;
  clean_share: number | null;
}

export interface CrewInfo {
  /** (``name`` here is the member's own name, not the model's: that is ``model_name``.) */
  members: (CrewMember & Partial<Omit<Judged, "name">>)[];
  has_crew: boolean;
  roles: Role[];
  tool_roles: Role[];
  models: CrewModel[];
  /** A crew to start from, worked out by code. Never saved unless the owner confirms it. */
  suggestion: CrewMember[];
  scores: Score[];
  /** The most agents that work at the same time in this project (fewer when it uses Docker). */
  max_at_once: number;
  uses_docker?: boolean;
}

/** A server from before members had names sends the model's name as ``name`` (and no ``model_name``): that is not the
 *  member's name, so it is dropped and the page gives each member one, as a newer server would. */
export function crewInfo(info: CrewInfo): CrewInfo {
  if (!info?.members?.some((m) => m.model_name === undefined)) return info;
  return { ...info, members: info.members.map((m) => (m.model_name === undefined ? { ...m, name: "" } : m)) };
}

export interface Turn {
  id: string;
  thread_id: string;
  seq: number;
  prompt: string;
  status: TurnStatus;
  pause_reason: string | null;
  model: { provider_id: string; model_id: string } | null;
  check_command: string | null;
  check_commands?: string[];
  has_checkpoint: boolean;
  /** What the owner attached to this prompt. */
  attachments?: Attached[];
  rewound: boolean;
  summary: TurnSummary | null;
  created_at: string | null;
  finished_at: string | null;
}

export interface Step {
  seq: number;
  kind: "checkpoint" | "model" | "tool" | "result" | "check" | "check_result" | "note" | "gate" | "end" | string;
  request_id: string | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  payload: Record<string, any>;
  at: string | null;
}

export interface Gate {
  id: string;
  turn_id: string;
  kind: "budget" | string;
  status: "pending" | "approved" | "denied";
  payload: { budget_micros?: number; spent_micros?: number; held_micros?: number; needed_micros?: number };
}

export interface TreeEntry {
  path: string;
  dir: boolean;
  size: number | null;
}

export interface HistoryTurn {
  id: string;
  thread_id: string;
  thread_title: string;
  seq: number;
  prompt: string;
  status: TurnStatus;
  state: TurnState | null;
  files: number;
  rewound: boolean;
  can_rewind: boolean;
  created_at: string | null;
  /** What the owner sent while this prompt was running. */
  messages?: { text: string; state: SentState }[];
}

/** What became of a message sent while a prompt was running. */
export type SentState = "waiting" | "read" | "new_prompt" | "not_read";

export interface History {
  turns: HistoryTurn[];
  can_undo: boolean;
  rewind_does_not_restore: string[];
}

export interface Memory {
  rules_file: string;
  decisions: { id: string; n: number; text: string; struck: boolean }[];
  work: { id: string; n: number; text: string; done: boolean }[];
}

export type Picked = { picked: true; folder: Folder } | { picked: false; waiting?: boolean };

const code = (typed: string) => encodeURIComponent(typed.trim());

export const projectsApi = {
  /** Whether to show Projects to this person at all. */
  available: () => apiClient.get<{ available: boolean }>("/projects/available").then((r) => r.data.available === true).catch(() => false),
  list: () => apiClient.get<{ projects: Project[] }>("/projects").then((r) => r.data.projects),
  create: (body: { name: string; runner_id: string; folder_id: string; budget_micros: number; model?: { provider_id: string; model_id: string }; uses_docker?: boolean }) =>
    apiClient.post<Project>("/projects", body).then((r) => r.data),
  /** The smallest budget a new project may have with this model (or with none chosen), and why. */
  budgetFloor: (model?: { provider_id: string; model_id: string } | null) =>
    apiClient.get<BudgetFloor>("/projects/budget-floor", { params: model ?? {} }).then((r) => r.data),
  remove: (id: string) => apiClient.delete(`/projects/${id}`).then(() => undefined),
  get: (id: string) => apiClient.get<Project>(`/projects/${id}`).then((r) => r.data),
  update: (
    id: string,
    body: {
      budget_micros?: number;
      check_command?: string;
      check_commands?: string[];
      suggest_checks?: boolean;
      prefer_speed?: boolean;
      /** 0 turns it off. */
      decision_default_minutes?: number;
      model?: { provider_id: string; model_id: string };
      /** Only while the project is idle (409 with a plain sentence otherwise). Also ends the offer. */
      uses_docker?: boolean;
      /** ``false``: don't offer Docker for this folder again. */
      docker_offer?: false;
    }
  ) =>
    apiClient.patch<Project>(`/projects/${id}`, body).then((r) => r.data),
  /** Which Docker files are at the top of a folder on a computer (for the new-project page). Empty on any trouble. */
  folderDockerFiles: (computerId: string, folderId: string) =>
    apiClient
      .get<{ found: string[] }>(`/projects/runners/${computerId}/folders/${folderId}/docker-files`)
      .then((r) => (Array.isArray(r.data.found) ? r.data.found : []))
      .catch(() => [] as string[]),
  /** The one-time offer inside a project: whether it may be shown, and the Docker files found in its folder. */
  dockerFiles: (projectId: string) =>
    apiClient
      .get<{ offer: boolean; found: string[] }>(`/projects/${projectId}/docker-files`)
      .then((r) => ({ offer: r.data.offer === true, found: Array.isArray(r.data.found) ? r.data.found : [] }))
      .catch(() => ({ offer: false, found: [] as string[] })),

  threads: (projectId: string) => apiClient.get<{ threads: Thread[] }>(`/projects/${projectId}/threads`).then((r) => r.data.threads),
  newThread: (projectId: string) => apiClient.post<Thread>(`/projects/${projectId}/threads`, {}).then((r) => r.data),
  /** Ask for something. The work starts at once; the thread's stream shows it.
   *  While the conversation is still working, this is a message to that work
   *  instead (``steered``): the AI reads it before its next step. */
  ask: (threadId: string, body: { prompt: string; model?: { provider_id: string; model_id: string }; check_command?: string; attachments?: AttachedIn[] }) =>
    apiClient.post<Turn | { steered: true; turn: Turn; step: Step }>(`/projects/threads/${threadId}/turns`, body).then((r) => r.data),
  stop: (turnId: string) => apiClient.post(`/projects/turns/${turnId}/stop`).then(() => undefined),
  carryOn: (turnId: string) => apiClient.post(`/projects/turns/${turnId}/resume`).then(() => undefined),
  /** One changed file's differences, asked of the computer. */
  patch: (turnId: string, path: string) =>
    apiClient.get<{ path: string; change: string; patch: string; truncated: boolean; masked?: number }>(`/projects/turns/${turnId}/changes`, { params: { path } }).then((r) => r.data),
  answerGate: (gateId: string, body: { approve: boolean; budget_micros?: number }) => apiClient.post(`/projects/gates/${gateId}/answer`, body).then(() => undefined),

  /** The decisions this project has asked for, newest first. */
  asks: (projectId: string) => apiClient.get<{ asks: Ask[]; open: number }>(`/projects/${projectId}/asks`).then((r) => r.data),
  /** Answer one decision or several together. Answering one again changes the answer (the AI is told; nothing is undone). */
  answerAsks: (projectId: string, answers: AskAnswer[]) =>
    apiClient.post<{ asks: Ask[]; open: number }>(`/projects/${projectId}/asks/answer`, { answers }).then((r) => r.data),

  tree: (projectId: string, path = "") =>
    apiClient.get<{ entries: TreeEntry[]; truncated: boolean }>(`/projects/${projectId}/tree`, { params: { path, depth: 1 } }).then((r) => r.data),
  file: (projectId: string, path: string) =>
    apiClient.get<{ path: string; text: string; truncated: boolean; masked?: number }>(`/projects/${projectId}/file`, { params: { path } }).then((r) => r.data),
  /** Check commands found in the folder's own files, for a project with none. Asks the computer. */
  checkSuggestions: (projectId: string) =>
    apiClient.get<{ suggestions: CheckSuggestion[] }>(`/projects/${projectId}/check-suggestions`).then((r) => r.data.suggestions),
  history: (projectId: string) => apiClient.get<History>(`/projects/${projectId}/history`).then((r) => r.data),
  /** ``stop``: work that is going is stopped first, and waited for. */
  rewind: (projectId: string, turnId: string, stop = false) =>
    apiClient
      .post<{ files_restored: number | null; taken_back: number; not_restored: string[]; stopped_first?: boolean; preview_closed?: boolean; restore?: { text: string; attachments: Attached[] } }>(
        `/projects/${projectId}/rewind`,
        { turn_id: turnId, stop },
        { timeout: 320_000 }
      )
      .then((r) => r.data),
  /** Attach a file to the message being written. It is checked, kept, and (a document) read into text now. */
  attach: (projectId: string, file: File, signal?: AbortSignal) => {
    const form = new FormData();
    form.append("file", file, file.name);
    return apiClient.post<Attachment>(`/projects/${projectId}/attachments`, form, { timeout: 120_000, headers: { "Content-Type": "multipart/form-data" }, signal }).then((r) => r.data);
  },
  attachment: (attachmentId: string) => apiClient.get<Attachment>(`/projects/attachments/${attachmentId}`).then((r) => r.data),
  /** Take back a file that was attached but not sent. */
  removeAttachment: (attachmentId: string) => apiClient.delete(`/projects/attachments/${attachmentId}`).then(() => undefined),
  /** The file itself; with ``width``, a picture's small copy that wide (what a message draws: 96). */
  attachmentBlob: (attachmentId: string, width?: number) =>
    apiClient.get<Blob>(`/projects/attachments/${attachmentId}/content`, { responseType: "blob", params: width ? { w: width } : undefined }).then((r) => r.data),
  /** Write to one job's agent while it works. The orchestrator is told. */
  tellJob: (jobId: string, text: string, attachments: AttachedIn[] = []) => apiClient.post(`/projects/jobs/${jobId}/tell`, { text, attachments }).then(() => undefined),
  undoRewind: (projectId: string) => apiClient.post<{ preview_closed?: boolean }>(`/projects/${projectId}/rewind/undo`, null, { timeout: 320_000 }).then((r) => r.data),
  memory: (projectId: string) => apiClient.get<Memory>(`/projects/${projectId}/memory`).then((r) => r.data),
  strike: (projectId: string, decisionId: string, struck: boolean) =>
    apiClient.patch(`/projects/${projectId}/decisions/${decisionId}`, { struck }).then(() => undefined),

  /** The project's crew, every model that could be in it, and a suggestion to start from. */
  crew: (projectId: string) => apiClient.get<CrewInfo>(`/projects/${projectId}/crew`).then((r) => crewInfo(r.data)),
  /** Save the crew (an empty list: back to one agent). A model whose tool use isn't known is asked once, so this can take a moment. */
  crewTemplates: () => apiClient.get<{ templates: CrewTemplate[] }>(`/projects/crew/templates`).then((r) => r.data.templates),
  saveCrewTemplate: (projectId: string, name: string, members?: CrewMember[]) => apiClient.post<CrewTemplate>(`/projects/${projectId}/crew/template`, { name, members }).then((r) => r.data),
  deleteCrewTemplate: (id: string) => apiClient.delete(`/projects/crew/templates/${id}`).then(() => undefined),
  saveCrew: (projectId: string, members: CrewMember[]) => apiClient.put<CrewInfo>(`/projects/${projectId}/crew`, { members }, { timeout: 180_000 }).then((r) => crewInfo(r.data)),
  agent: (agentId: string) => apiClient.get<AgentDetail>(`/projects/agents/${agentId}`).then((r) => r.data),
  agentChanges: (agentId: string) =>
    apiClient.get<{ files: ChangedFile[] | null; known: boolean; where: "copy" | "folder" | "landed" | "none" }>(`/projects/agents/${agentId}/changes`).then((r) => r.data),
  agentPatch: (agentId: string, path: string) =>
    apiClient.get<{ path: string; change: string; patch: string; truncated: boolean; masked?: number }>(`/projects/agents/${agentId}/changes`, { params: { path } }).then((r) => r.data),
  stopJob: (jobId: string) => apiClient.post(`/projects/jobs/${jobId}/stop`).then(() => undefined),
  rebriefJob: (jobId: string, text: string) => apiClient.post(`/projects/jobs/${jobId}/rebrief`, { text }).then(() => undefined),
  handOver: (agentId: string, model: { provider_id: string; model_id: string }) => apiClient.post(`/projects/agents/${agentId}/handover`, model).then(() => undefined),

  computers: () => apiClient.get<{ runners: Computer[] }>("/projects/runners").then((r) => r.data.runners),
  removeComputer: (id: string) => apiClient.delete(`/projects/runners/${id}`).then(() => undefined),
  /** Opens the folder window on that computer. Answers at once: the choice is watched with ``pickState``. */
  pickFolder: (computerId: string) => apiClient.post<Picked>(`/projects/runners/${computerId}/pick-folder`, null, { params: { wait: 0 } }).then((r) => r.data),
  /** What has become of that window. A folder chosen late still counts (for fifteen minutes). */
  pickState: (computerId: string) => apiClient.get<PickState>(`/projects/runners/${computerId}/pick-folder`).then((r) => r.data),
  /** Stop waiting: the window on the computer is told to close. */
  cancelPick: (computerId: string) => apiClient.delete(`/projects/runners/${computerId}/pick-folder`).then(() => undefined),
  /** Folders already chosen on that computer (each with where it is there, when the computer said). */
  folders: (computerId: string) =>
    apiClient.get<{ online: boolean; folders: KnownFolder[] }>(`/projects/runners/${computerId}/folders`).then((r) => r.data.folders),
  /** Point a project at a folder on another of your connected computers. Only while nothing is being worked on. */
  move: (projectId: string, body: { runner_id: string; folder_id: string }) => apiClient.post<Project>(`/projects/${projectId}/move`, body).then((r) => r.data),

  lookUpCode: (typed: string) => apiClient.get<ConnectRequest>(`/projects/runners/connect/code/${code(typed)}`).then((r) => r.data),
  allow: (typed: string) => apiClient.post(`/projects/runners/connect/code/${code(typed)}/approve`).then(() => undefined),
  refuse: (typed: string) => apiClient.post(`/projects/runners/connect/code/${code(typed)}/deny`).then(() => undefined),
};

export interface ProjectsAdminSettings {
  enabled: boolean;
  /** Where a live preview gets an address of its own (``*.preview.example.org``). */
  preview_domain: string | null;
  /** Plain words when it can't be used. */
  preview_problem: string | null;
}

export const projectsAdminApi = {
  settings: () => apiClient.get<ProjectsAdminSettings>("/admin/projects/settings").then((r) => r.data),
  setEnabled: (enabled: boolean) => apiClient.patch<ProjectsAdminSettings>("/admin/projects/settings", { enabled }).then((r) => r.data),
  /** ``*.preview.example.org``, or "" for none. */
  setPreviewDomain: (preview_domain: string) => apiClient.patch<ProjectsAdminSettings>("/admin/projects/settings", { preview_domain }).then((r) => r.data),
};
