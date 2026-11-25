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
}

/** A folder on a computer: the id that computer gave it and its name. The
 *  server never knows where on the computer it is. */
export interface Folder {
  id: string;
  name: string;
  git?: boolean;
}

export interface Project {
  id: string;
  name: string;
  folder: Folder;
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

export type Picked = { picked: true; folder: Folder } | { picked: false };

const code = (typed: string) => encodeURIComponent(typed.trim());

export const projectsApi = {
  /** Whether to show Projects to this person at all. */
  available: () => apiClient.get<{ available: boolean }>("/projects/available").then((r) => r.data.available === true).catch(() => false),
  list: () => apiClient.get<{ projects: Project[] }>("/projects").then((r) => r.data.projects),
  create: (body: { name: string; runner_id: string; folder_id: string; budget_micros: number; model?: { provider_id: string; model_id: string } }) =>
    apiClient.post<Project>("/projects", body).then((r) => r.data),
  /** The smallest budget a new project may have with this model (or with none chosen), and why. */
  budgetFloor: (model?: { provider_id: string; model_id: string } | null) =>
    apiClient.get<BudgetFloor>("/projects/budget-floor", { params: model ?? {} }).then((r) => r.data),
  remove: (id: string) => apiClient.delete(`/projects/${id}`).then(() => undefined),
  get: (id: string) => apiClient.get<Project>(`/projects/${id}`).then((r) => r.data),
  update: (
    id: string,
    body: { budget_micros?: number; check_command?: string; check_commands?: string[]; suggest_checks?: boolean; model?: { provider_id: string; model_id: string } }
  ) =>
    apiClient.patch<Project>(`/projects/${id}`, body).then((r) => r.data),

  threads: (projectId: string) => apiClient.get<{ threads: Thread[] }>(`/projects/${projectId}/threads`).then((r) => r.data.threads),
  newThread: (projectId: string) => apiClient.post<Thread>(`/projects/${projectId}/threads`, {}).then((r) => r.data),
  /** Ask for something. The work starts at once; the thread's stream shows it.
   *  While the conversation is still working, this is a message to that work
   *  instead (``steered``): the AI reads it before its next step. */
  ask: (threadId: string, body: { prompt: string; model?: { provider_id: string; model_id: string }; check_command?: string }) =>
    apiClient.post<Turn | { steered: true; turn: Turn; step: Step }>(`/projects/threads/${threadId}/turns`, body).then((r) => r.data),
  stop: (turnId: string) => apiClient.post(`/projects/turns/${turnId}/stop`).then(() => undefined),
  carryOn: (turnId: string) => apiClient.post(`/projects/turns/${turnId}/resume`).then(() => undefined),
  /** One changed file's differences, asked of the computer. */
  patch: (turnId: string, path: string) =>
    apiClient.get<{ path: string; change: string; patch: string; truncated: boolean; masked?: number }>(`/projects/turns/${turnId}/changes`, { params: { path } }).then((r) => r.data),
  answerGate: (gateId: string, body: { approve: boolean; budget_micros?: number }) => apiClient.post(`/projects/gates/${gateId}/answer`, body).then(() => undefined),

  tree: (projectId: string, path = "") =>
    apiClient.get<{ entries: TreeEntry[]; truncated: boolean }>(`/projects/${projectId}/tree`, { params: { path, depth: 1 } }).then((r) => r.data),
  file: (projectId: string, path: string) =>
    apiClient.get<{ path: string; text: string; truncated: boolean; masked?: number }>(`/projects/${projectId}/file`, { params: { path } }).then((r) => r.data),
  /** Check commands found in the folder's own files, for a project with none. Asks the computer. */
  checkSuggestions: (projectId: string) =>
    apiClient.get<{ suggestions: CheckSuggestion[] }>(`/projects/${projectId}/check-suggestions`).then((r) => r.data.suggestions),
  history: (projectId: string) => apiClient.get<History>(`/projects/${projectId}/history`).then((r) => r.data),
  rewind: (projectId: string, turnId: string) =>
    apiClient.post<{ files_restored: number | null; taken_back: number; not_restored: string[] }>(`/projects/${projectId}/rewind`, { turn_id: turnId }, { timeout: 320_000 }).then((r) => r.data),
  undoRewind: (projectId: string) => apiClient.post(`/projects/${projectId}/rewind/undo`, null, { timeout: 320_000 }).then(() => undefined),
  memory: (projectId: string) => apiClient.get<Memory>(`/projects/${projectId}/memory`).then((r) => r.data),
  strike: (projectId: string, decisionId: string, struck: boolean) =>
    apiClient.patch(`/projects/${projectId}/decisions/${decisionId}`, { struck }).then(() => undefined),

  computers: () => apiClient.get<{ runners: Computer[] }>("/projects/runners").then((r) => r.data.runners),
  removeComputer: (id: string) => apiClient.delete(`/projects/runners/${id}`).then(() => undefined),
  /** Opens the folder window on that computer and waits for a choice (up to three minutes). */
  pickFolder: (computerId: string) => apiClient.post<Picked>(`/projects/runners/${computerId}/pick-folder`, null, { timeout: 200_000 }).then((r) => r.data),

  lookUpCode: (typed: string) => apiClient.get<ConnectRequest>(`/projects/runners/connect/code/${code(typed)}`).then((r) => r.data),
  allow: (typed: string) => apiClient.post(`/projects/runners/connect/code/${code(typed)}/approve`).then(() => undefined),
  refuse: (typed: string) => apiClient.post(`/projects/runners/connect/code/${code(typed)}/deny`).then(() => undefined),
};

export const projectsAdminApi = {
  settings: () => apiClient.get<{ enabled: boolean }>("/admin/projects/settings").then((r) => r.data),
  setEnabled: (enabled: boolean) => apiClient.patch<{ enabled: boolean }>("/admin/projects/settings", { enabled }).then((r) => r.data),
};
