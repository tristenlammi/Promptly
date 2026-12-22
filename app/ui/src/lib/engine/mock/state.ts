import type {
  Answer,
  ApprovalDecision,
  Checkpoint,
  EventName,
  Issue,
  Item,
  Job,
  JobRun,
  Project,
  QueuedMessage,
  ProviderInfo,
  Settings,
  Terminal,
  Thread,
  Turn,
  WorkspaceRef,
} from "@/protocol";
import type { EventData } from "../types";
import type { FileMap, Workspace } from "./workspace";

export interface CheckpointRecord {
  checkpoint: Checkpoint;
  files: FileMap;
  /** Taken just before (`before`) or just after (`after`) its turn, or by hand. */
  phase: "before" | "after" | "manual";
}


/** Everything the mock keeps about one thread. */
export interface ThreadRecord {
  thread: Thread;
  turns: Turn[];
  items: Item[];
  nextSeq: number;
  workspace: Workspace;
  checkpoints: CheckpointRecord[];
  /** "Yes, and do not ask again" was given in this thread. */
  approveAll: boolean;
  /** Messages waiting to start, oldest first; held ones start only when sent again. */
  queued: QueuedMessage[];
  /** Set while a scripted turn runs: aborting it interrupts the turn. */
  running: AbortController | null;
  pendingApprovals: Map<string, (d: ApprovalDecision) => void>;
  pendingQuestions: Map<string, (a: Answer[]) => void>;
}

export interface TerminalRecord {
  terminal: Terminal;
  scrollback: string;
  line: string;
  workspace: Workspace;
}

export interface MockState {
  settings: Settings;
  providers: ProviderInfo[];
  projects: Project[];
  projectWorkspaces: Map<string, Workspace>;
  threads: Map<string, ThreadRecord>;
  terminals: Map<string, TerminalRecord>;
  /** Pictures `turns.attach` was given, by thread then path (what `turns.read_attachment` serves). */
  attachments: Map<string, Map<string, string>>;
  /** Faults reported against the projects, of every project, the newest first. */
  issues: Issue[];
  /** Repeat jobs, and every time one was done. */
  jobs: Job[];
  jobRuns: JobRun[];
  /** When a project's sources were last read, by project. */
  issuesChecked: Map<string, number>;
  dataDir: string;
  homeDir: string;
}

/** What handlers and the agent get: the state and a way to tell the UI. */
export interface MockContext {
  state: MockState;
  emit<E extends EventName>(event: E, data: EventData<E>): void;
  /** Waits, scaled by the speed. Rejects when the signal aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  instant: boolean;
}

export function workspaceRefKey(ref: WorkspaceRef): string {
  return ref.kind === "project" ? `project:${ref.project_id}` : `thread:${ref.thread_id}`;
}
