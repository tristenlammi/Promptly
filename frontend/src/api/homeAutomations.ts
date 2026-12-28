import { apiClient } from "@/api/client";

/**
 * A home's automations (backend ``app/home/auto_router.py``): things the home
 * does when asked ("movie time"), at a time, or when a device changes. A
 * flow of home steps: the node editor's graph, kept on the server. Everyone
 * in the home sees and runs them; whoever looks after the home changes them.
 */

export interface FlowNode {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: Record<string, unknown>;
}

export interface FlowEdge {
  source: string;
  target: string;
  source_handle?: string | null;
  target_handle?: string | null;
}

export interface FlowGraph {
  version: number;
  mode: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export interface AutomationRun {
  id: string;
  /** pending | running | success | warning (part of it didn't work) | failed */
  status: string;
  /** manual (the Run button) | phrase | schedule | device */
  trigger: string;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
  steps?: { node_id: string; status: string; text: string }[];
}

export interface HomeAutomation {
  id: string;
  name: string;
  phrases: string[];
  enabled: boolean;
  trigger: { kind: "asked" | "schedule" | "device"; words: string };
  /** How many things it does. */
  steps: number;
  next_run_at: string | null;
  last: AutomationRun | null;
  can_edit: boolean;
  /** It unlocks or opens something: it was allowed to with the home's PIN. */
  opens: boolean;
  /** What: "unlocks Front door". */
  opening: string[];
  /** Its phrases and the assistant may start it. One that opens something: only once somebody turned that on. */
  voice: boolean;
  /** Devices and rooms it uses that aren't in the home any more: it won't run until they're changed. */
  missing: string[];
  graph?: FlowGraph;
}

export interface MusicChoice {
  uri: string;
  kind: string;
  words: string;
}

const base = (home: string) => `/home/${home}/automations`;

export const homeAutomationsApi = {
  list: (home: string) => apiClient.get<{ can_edit: boolean; automations: HomeAutomation[] }>(base(home)).then((r) => r.data),
  get: (home: string, id: string) => apiClient.get<HomeAutomation>(`${base(home)}/${id}`).then((r) => r.data),
  create: (home: string, name: string) =>
    apiClient.post<HomeAutomation>(base(home), { name, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "" }).then((r) => r.data),
  save: (home: string, id: string, body: { name?: string; phrases?: string[]; enabled?: boolean; graph?: FlowGraph; /** The home's PIN, when it unlocks or opens something. */ pin?: string }) =>
    apiClient
      .put<HomeAutomation>(`${base(home)}/${id}`, { ...body, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "" })
      .then((r) => r.data),
  /** Let one that opens something be started by voice: its own yes, and the PIN again. Off takes neither. */
  setVoice: (home: string, id: string, body: { on: boolean; confirm?: boolean; pin?: string }) => apiClient.put<HomeAutomation>(`${base(home)}/${id}/voice`, body).then((r) => r.data),
  remove: (home: string, id: string) => apiClient.delete(`${base(home)}/${id}`).then(() => undefined),
  /** ``confirm``: "yes, I'm sure", for one that unlocks or opens something. */
  run: (home: string, id: string, confirm = false) =>
    apiClient.post<{ ok: boolean; words: string; run: AutomationRun }>(`${base(home)}/${id}/run`, { confirm }).then((r) => r.data),
  runs: (home: string, id: string) => apiClient.get<{ runs: AutomationRun[] }>(`${base(home)}/${id}/runs`).then((r) => r.data.runs),
  music: (home: string, boxId: string, q: string) =>
    apiClient.get<{ results: MusicChoice[] }>(`/home/${home}/automations-music`, { params: { box_id: boxId, q } }).then((r) => r.data.results),
};
