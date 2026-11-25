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
  created_at: string | null;
  updated_at: string | null;
}

/** What is asking to be connected, behind a code. */
export interface ConnectRequest {
  name: string;
  platform: string;
  status: "pending" | "approved" | "denied";
}

export type Picked = { picked: true; folder: Folder } | { picked: false };

const code = (typed: string) => encodeURIComponent(typed.trim());

export const projectsApi = {
  /** Whether to show Projects to this person at all. */
  available: () => apiClient.get<{ available: boolean }>("/projects/available").then((r) => r.data.available === true).catch(() => false),
  list: () => apiClient.get<{ projects: Project[] }>("/projects").then((r) => r.data.projects),
  create: (body: { name: string; runner_id: string; folder_id: string; budget_micros: number }) =>
    apiClient.post<Project>("/projects", body).then((r) => r.data),
  remove: (id: string) => apiClient.delete(`/projects/${id}`).then(() => undefined),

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
