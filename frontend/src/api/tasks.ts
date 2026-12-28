import { apiClient } from "./client";

export type TaskFrequency = "minutes" | "hourly" | "daily" | "weekly" | "monthly";
/** Overlap policy for a task's scheduled fires (A3). */
export type TaskConcurrency = "allow" | "skip";
/** "warning" = the run completed but its output self-reports a dead end
 *  (empty searches, missing data) — surfaced amber, not green. */
export type TaskRunStatus =
  | "pending"
  | "running"
  | "success"
  | "warning"
  | "failed";

export interface TaskRunSummary {
  id: string;
  status: TaskRunStatus;
  trigger: "schedule" | "manual";
  title: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  cost_usd: number | null;
}

export interface NodeRun {
  node_id: string;
  type: string;
  label: string;
  status: string;
  input?: string;
  output: string;
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  /** Template variables this step referenced that had no value. */
  unresolved?: string[];
}

export interface TaskRun extends TaskRunSummary {
  task_id: string;
  output_markdown: string | null;
  error: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  sources: Array<{ title?: string; url?: string; snippet?: string }>;
  node_runs?: NodeRun[] | null;
}

export interface Task {
  id: string;
  title: string;
  prompt: string;
  provider_id: string | null;
  model_id: string | null;
  reasoning_effort: string | null;
  use_web_search: boolean;
  workspace_id: string | null;
  /** Home workspace title — populated by the ``scope=all`` list so the
   *  Automations page can group by home. Null for personal automations. */
  workspace_title: string | null;
  connector_ids: string[];
  frequency: TaskFrequency;
  hour: number | null;
  minute: number;
  weekday: number | null;
  day_of_month: number | null;
  interval_minutes: number | null;
  weekdays: number[] | null;
  timezone: string;
  schedule_label: string;
  enabled: boolean;
  notify: boolean;
  notify_mode?: TaskNotifyMode;
  retention_runs: number;
  /** Overlap policy: "allow" fires even if the last run is still going;
   *  "skip" holds a scheduled fire while a run is still in flight. */
  concurrency: TaskConcurrency;
  /** True when the automation has a stored Advanced flow (opens the flow
   *  editor); false = a Simple single-prompt task. */
  is_advanced: boolean;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: TaskRunStatus | null;
  latest_run: TaskRunSummary | null;
  /** Credential segment of the inbound-hook URL. Minted on first save of a
   *  flow containing a webhook trigger; only ever returned to the owner. */
  webhook_secret: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskInput {
  title: string;
  prompt: string;
  provider_id: string | null;
  model_id: string | null;
  reasoning_effort?: string | null;
  use_web_search: boolean;
  workspace_id?: string | null;
  connector_ids?: string[];
  frequency: TaskFrequency;
  hour: number | null;
  minute: number;
  weekday: number | null;
  day_of_month: number | null;
  interval_minutes?: number | null;
  weekdays?: number[] | null;
  timezone: string;
  enabled: boolean;
  notify: boolean;
  notify_mode?: TaskNotifyMode;
  retention_runs: number;
  concurrency?: TaskConcurrency;
}

/** When an automation notifies (R-152). */
export type TaskNotifyMode = "never" | "failures" | "every" | "changes";

export interface ConnectorTool {
  name: string;
  description: string;
}

export interface AvailableTaskConnector {
  id: string;
  name: string;
  slug: string;
  kind: string;
  tool_count: number;
  /** The connector's callable tools (A2 MCP-action picker). */
  tools: ConnectorTool[];
}

export const tasksApi = {
  async list(scope: "personal" | "all" = "personal"): Promise<Task[]> {
    const { data } = await apiClient.get<Task[]>("/tasks", {
      params: scope === "all" ? { scope } : undefined,
    });
    return data;
  },
  async get(id: string): Promise<Task> {
    const { data } = await apiClient.get<Task>(`/tasks/${id}`);
    return data;
  },
  async create(input: TaskInput): Promise<Task> {
    const { data } = await apiClient.post<Task>("/tasks", input);
    return data;
  },
  async update(id: string, input: Partial<TaskInput>): Promise<Task> {
    const { data } = await apiClient.patch<Task>(`/tasks/${id}`, input);
    return data;
  },
  async remove(id: string): Promise<void> {
    await apiClient.delete(`/tasks/${id}`);
  },
  /** Copy an automation (same prompt/schedule/flow/connectors) — arrives
   *  paused so it never double-fires next to its source. */
  async duplicate(id: string): Promise<Task> {
    const { data } = await apiClient.post<Task>(`/tasks/${id}/duplicate`);
    return data;
  },
  async availableConnectors(
    workspaceId?: string | null
  ): Promise<AvailableTaskConnector[]> {
    const { data } = await apiClient.get<AvailableTaskConnector[]>(
      "/tasks/connectors/available",
      { params: workspaceId ? { workspace_id: workspaceId } : undefined }
    );
    return data;
  },
  async runNow(id: string): Promise<TaskRun> {
    const { data } = await apiClient.post<TaskRun>(`/tasks/${id}/run`);
    return data;
  },
  async listRuns(id: string, limit = 50, offset = 0): Promise<TaskRunSummary[]> {
    const { data } = await apiClient.get<TaskRunSummary[]>(
      `/tasks/${id}/runs`,
      { params: { limit, offset } }
    );
    return data;
  },
  async getRun(taskId: string, runId: string): Promise<TaskRun> {
    const { data } = await apiClient.get<TaskRun>(
      `/tasks/${taskId}/runs/${runId}`
    );
    return data;
  },
  async deleteRun(taskId: string, runId: string): Promise<void> {
    await apiClient.delete(`/tasks/${taskId}/runs/${runId}`);
  },
  async toChat(taskId: string, runId: string): Promise<{ conversation_id: string }> {
    const { data } = await apiClient.post<{ conversation_id: string }>(
      `/tasks/${taskId}/runs/${runId}/to-chat`
    );
    return data;
  },
  async downloadPdf(taskId: string, runId: string): Promise<Blob> {
    const { data } = await apiClient.get<Blob>(
      `/tasks/${taskId}/runs/${runId}/pdf`,
      { responseType: "blob" }
    );
    return data;
  },
  // ---- Flow graph (Automations Phase 1) ----
  async getGraph(id: string): Promise<FlowGraph> {
    const { data } = await apiClient.get<FlowGraph>(`/tasks/${id}/graph`);
    return data;
  },
  async saveGraph(id: string, graph: FlowGraph): Promise<FlowGraph> {
    const { data } = await apiClient.put<FlowGraph>(`/tasks/${id}/graph`, graph);
    return data;
  },
  async promote(id: string): Promise<FlowGraph> {
    const { data } = await apiClient.post<FlowGraph>(`/tasks/${id}/promote`);
    return data;
  },
  async testGraph(
    id: string,
    graph: FlowGraph,
    targetNodeId: string,
    pinned: Record<string, string>,
    executeActions = false
  ): Promise<GraphTestResult> {
    const { data } = await apiClient.post<GraphTestResult>(
      `/tasks/${id}/graph/test`,
      { graph, target_node_id: targetNodeId, pinned, execute_actions: executeActions },
      // The server stops a test at 110 s; wait a little longer than that.
      { timeout: 125_000 }
    );
    return data;
  },
  /** Copilot (A2): draft a flow from a plain-language description. Returns
   *  the graph for review — does NOT persist. */
  async draftGraph(id: string, description: string): Promise<FlowGraph> {
    const { data } = await apiClient.post<FlowGraph>(
      `/tasks/${id}/graph/draft`,
      { description },
      { timeout: 120_000 }
    );
    return data;
  },
  /** Copilot: plain-language walkthrough of a (possibly unsaved) flow. */
  async explainGraph(id: string, graph: FlowGraph): Promise<string> {
    const { data } = await apiClient.post<{ text: string }>(
      `/tasks/${id}/graph/explain`,
      { graph },
      { timeout: 60_000 }
    );
    return data.text;
  },
  /** An incomplete flow kept as a draft — never run (R-149). */
  async getGraphDraft(id: string): Promise<{ graph: FlowGraph | null; saved_at: string | null }> {
    const { data } = await apiClient.get(`/tasks/${id}/graph/draft`);
    return data;
  },
  async saveGraphDraft(id: string, graph: FlowGraph): Promise<{ saved_at: string | null }> {
    const { data } = await apiClient.put(`/tasks/${id}/graph/draft`, graph);
    return data;
  },
  async deleteGraphDraft(id: string): Promise<void> {
    await apiClient.delete(`/tasks/${id}/graph/draft`);
  },
  /** A new webhook URL; the old one stops working (R-195). */
  async rotateWebhook(id: string): Promise<Task> {
    const { data } = await apiClient.post<Task>(`/tasks/${id}/webhook/rotate`);
    return data;
  },
  /** Copilot: why a failed run failed and how to fix it. */
  async diagnoseRun(id: string, runId: string): Promise<string> {
    const { data } = await apiClient.post<{ text: string }>(
      `/tasks/${id}/runs/${runId}/diagnose`,
      undefined,
      { timeout: 60_000 }
    );
    return data.text;
  },
  /** Version history (A3): saved graph snapshots, newest first. */
  async listGraphVersions(id: string): Promise<FlowGraphVersion[]> {
    const { data } = await apiClient.get<FlowGraphVersion[]>(
      `/tasks/${id}/graph/versions`
    );
    return data;
  },
  /** Restore a saved snapshot as the current graph (itself re-snapshotted). */
  async restoreGraphVersion(id: string, versionId: string): Promise<FlowGraph> {
    const { data } = await apiClient.post<FlowGraph>(
      `/tasks/${id}/graph/versions/${versionId}/restore`
    );
    return data;
  },
  async getMemory(id: string): Promise<TaskMemory> {
    const { data } = await apiClient.get<TaskMemory>(`/tasks/${id}/memory`);
    return data;
  },
  async clearMemory(id: string, nodeId: string): Promise<void> {
    await apiClient.delete(`/tasks/${id}/memory/${nodeId}`);
  },
};

// ---------------------------------------------------------------------
// Flow graph types — mirror app/tasks/flow_graph.py. ``data`` is freeform
// per node type; the editor narrows it via the typed helpers below.
// ---------------------------------------------------------------------
export type FlowNodeType =
  | "trigger.schedule"
  | "trigger.manual"
  | "trigger.webhook"
  | "trigger.event"
  | "ai.prompt"
  | "ai.summarise"
  | "ai.extract"
  | "search.web"
  | "fetch.page"
  | "http.request"
  | "mcp.action"
  | "research.deep"
  | "loop.foreach"
  | "memory.store"
  | "flow.merge"
  | "flow.delay"
  | "control.condition"
  | "control.router"
  | "output.report"
  | "output.board_card"
  | "output.chat_message"
  | "output.note"
  | "output.sheet";

export interface FlowNodeModel {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: Record<string, unknown>;
}

export interface FlowEdgeModel {
  source: string;
  target: string;
  source_handle?: string | null;
  target_handle?: string | null;
}

export interface FlowGraph {
  version: number;
  mode: "simple" | "advanced";
  nodes: FlowNodeModel[];
  edges: FlowEdgeModel[];
}

/** A saved snapshot in a task's flow version history (A3). */
export interface FlowGraphVersion {
  id: string;
  summary: string | null;
  created_at: string;
}

export interface ScheduleTriggerData {
  frequency: TaskFrequency;
  hour: number | null;
  minute: number;
  weekday: number | null;
  day_of_month: number | null;
  /** "minutes" frequency: fire every N minutes (5–720, midnight-aligned). */
  interval_minutes?: number | null;
  /** Weekly multi-day set (0=Mon…6=Sun) — supersedes ``weekday`` when set. */
  weekdays?: number[] | null;
  timezone: string;
}

/** Internal workspace-event trigger (E-batch). */
export interface EventTriggerData {
  /** file_added | card_moved | item_created, and for personal automations
   *  email_received | calendar_event */
  event: string;
  /** card_moved filter: only fire when the card lands in this column. */
  column?: string | null;
  /** card_moved filter: only fire for cards on this board (workspace item id). */
  board_item_id?: string | null;
  /** item_created filter: only fire for this item kind. */
  item_kind?: string | null;
  /** file_added filter: only fire for files landing in this folder (or any
   *  subfolder). Workspace drive folder or personal Drive folder depending
   *  on where the automation lives. */
  folder_id?: string | null;
  /** email_received filter: words in the sender's name or address. */
  from_contains?: string | null;
  /** email_received: words in the subject. calendar_event: in the title or notes. */
  contains?: string | null;
  /** calendar_event: how long before it starts. */
  minutes_before?: number | null;
}

export interface AIPromptData {
  prompt: string;
  provider_id: string | null;
  model_id: string | null;
  reasoning_effort: string | null;
  use_web_search: boolean;
  connector_ids: string[];
}

export interface WebSearchData {
  query: string;
  count: number;
}

export interface DeepResearchData {
  query: string;
  max_pages: number;
  provider_id: string | null;
  model_id: string | null;
  reasoning_effort: string | null;
}

export interface SummariseData {
  length: string;
  provider_id: string | null;
  model_id: string | null;
  reasoning_effort: string | null;
}

export interface ExtractData {
  spec: string;
  provider_id: string | null;
  model_id: string | null;
  reasoning_effort: string | null;
}

export interface ChatMessageOutputData {
  chat_item_id: string | null;
}

export interface NoteOutputData {
  title: string;
  folder_item_id: string | null;
}

export interface SheetOutputData {
  title: string;
  folder_item_id: string | null;
}

export interface MemoryData {
  name: string;
  remember: boolean;
  max_runs: number;
}

export interface GraphTestNode {
  node_id: string;
  label: string;
  status: string;
  input?: string;
  output: string;
}
export interface GraphTestResult {
  ok: boolean;
  error?: string;
  nodes: GraphTestNode[];
}

export interface TaskMemoryEntry {
  value: string;
  at: string;
}
export type TaskMemory = Record<
  string,
  { entries: TaskMemoryEntry[]; updated_at: string | null }
>;

export interface MergeData {
  mode: string;
  separator: string;
}

export interface DelayData {
  seconds: number;
}

export interface LoopData {
  split_mode: string;
  prompt: string;
  provider_id: string | null;
  model_id: string | null;
  reasoning_effort: string | null;
  use_web_search: boolean;
  connector_ids: string[];
  max_items: number;
  join_with: string;
}

export interface ConditionData {
  source: string;
  operator: string;
  value: string;
  case_sensitive: boolean;
}

export interface RouterCategory {
  id: string;
  name: string;
  description: string;
}

export interface RouterData {
  categories: RouterCategory[];
  provider_id: string | null;
  model_id: string | null;
  reasoning_effort: string | null;
}

export interface FetchPageData {
  url: string;
  max_chars: number;
}

/** Read the automation's workspace (R-153). */
export interface WorkspaceReadData {
  mode: "search" | "item" | "file";
  query: string;
  item_id: string | null;
  title: string;
  file_id: string;
  top_k: number;
  max_chars?: number;
}

/** One header on an HTTP-request node. ``value`` is a template and may
 *  reference ``{{secret.NAME}}`` from the credentials vault. */
export interface HttpHeader {
  name: string;
  value: string;
}

/** The universal API adapter (A1). URL / header values / body are
 *  templates; ``{{secret.NAME}}`` resolves from the vault at run time. */
export interface HttpRequestData {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers: HttpHeader[];
  body: string;
  timeout_s: number;
  fail_on_error_status: boolean;
  allow_private_network: boolean;
}

/** A deterministic MCP tool call (A2) — connector + tool + templated
 *  JSON arguments, no model in the loop. */
export interface McpActionData {
  connector_id: string | null;
  tool_name: string;
  arguments: string;
}

export interface ReportOutputData {
  notify: boolean;
}

export interface BoardCardOutputData {
  board_item_id: string | null;
  column: string;
  priority: string;
  /** Update the live card with the same title instead of filing a duplicate. */
  update_existing?: boolean;
}
