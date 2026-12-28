import { apiClient } from "./client";

/** A computer of the person's own whose agents answer their chat messages
 *  (lent by the Promptly desktop app there). */
export interface Computer {
  id: string;
  name: string;
  platform: string;
  online: boolean;
  last_seen_at: string | null;
  agents: { name: string; models: number }[];
}

/** One whose projects can be opened now, and where its page is. */
export interface OpenComputer {
  id: string;
  name: string;
  page: string;
}

/** One that is off since `seen`, or (null) on without letting its projects be opened. */
export interface AsleepComputer {
  id: string;
  name: string;
  seen: string | null;
}

export const computerModelsApi = {
  async projects(): Promise<{ computers: OpenComputer[]; asleep: AsleepComputer[] }> {
    return (await apiClient.get<{ computers: OpenComputer[]; asleep: AsleepComputer[] }>("/computer-models/projects")).data;
  },
  async mine(): Promise<{ available: boolean; computers: Computer[] }> {
    return (await apiClient.get<{ available: boolean; computers: Computer[] }>("/computer-models")).data;
  },
  async remove(id: string): Promise<void> {
    await apiClient.delete(`/computer-models/${id}`);
  },
  /** Which computer is asking with this code. */
  async look(code: string): Promise<{ name: string; platform: string }> {
    return (await apiClient.post<{ name: string; platform: string }>("/computer-models/link/look", { code })).data;
  },
  async answer(code: string, allow: boolean): Promise<void> {
    await apiClient.post(`/computer-models/link/${allow ? "allow" : "deny"}`, { code });
  },
};
