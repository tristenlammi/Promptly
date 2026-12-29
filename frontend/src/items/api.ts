import { apiClient } from "@/api/client";

import type { PatchOp } from "./jsonpatch";
import type { Answer, Got, Older } from "./months";

/** The Item Store and item files (backend: app/items). */

export interface StoreItem {
  kind: string;
  name: string;
  tagline: string;
  description: string;
  category: string;
  icon: string;
  color: string;
  suffix: string;
  replaces: string;
  highlights: string[];
  installed: boolean;
  disabled: boolean;
  files: number;
}

export interface ItemSpecInfo extends Omit<StoreItem, "installed" | "disabled" | "files"> {
  ai_suggestions: string[];
  /** What the assistant's box says when empty ("What did you eat?"). */
  ai_placeholder?: string | null;
  ai_web: boolean;
  actions: { name: string; description: string; writes: boolean }[];
}

export interface ItemDoc<T = Record<string, unknown>> {
  file_id: string;
  kind: string;
  title: string;
  filename: string;
  folder_id: string | null;
  revision: number;
  schema_version: number;
  data: T;
  access: "read" | "comment" | "edit";
  is_owner: boolean;
  updated_at: string | null;
  starred: boolean;
  /** How full the file is (the kind's limit), and whether it can archive. */
  size_bytes?: number;
  max_bytes?: number;
  can_archive?: boolean;
  /** Opened from this device's copy, with no connection. */
  offline?: boolean;
  /** A long diary: the months that aren't in ``data`` (months.ts). */
  older?: Older;
  opened?: Older;
  spec: ItemSpecInfo | null;
}

export interface ItemListEntry {
  file_id: string;
  kind: string;
  title: string;
  folder_id: string | null;
  updated_at: string | null;
}

export interface ActionResult<T = Record<string, unknown>> extends Answer<T> {
  summary: string;
  result: unknown;
}

/** A long diary comes without its older months. */
const RECENT = { recent: 1 };

export interface AiTurn {
  role: "user" | "assistant";
  content: string;
  actions?: { name: string; summary: string; ok: boolean }[];
  version_id?: string | null;
  undone?: boolean;
  at?: string;
}

/** The file, from the server — or, with no connection, the copy this
 *  device kept (``offline: true``). Successful reads refresh that copy. */
export async function loadItemDoc<T>(fileId: string): Promise<ItemDoc<T> & { offline?: boolean }> {
  const { offlineStore, isOffline } = await import("./offlineStore");
  const { useAuthStore } = await import("@/store/authStore");
  const userId = useAuthStore.getState().user?.id ?? "anon";
  try {
    const doc = await itemsApi.get<T>(fileId);
    void offlineStore.putDoc(userId, doc as ItemDoc<unknown>);
    return doc;
  } catch (e) {
    if (isOffline(e)) {
      const cached = await offlineStore.getDoc<T>(userId, fileId);
      if (cached) return { ...cached, offline: true };
    }
    throw e;
  }
}

export interface LauncherApp extends Omit<StoreItem, "installed" | "disabled"> {
  latest: string | null;
}

export const itemsApi = {
  /** The Apps page: added apps in the person's order. */
  async launcher(): Promise<LauncherApp[]> {
    const { data } = await apiClient.get("/items/launcher");
    return data.apps;
  },
  async saveLauncher(order: string[]): Promise<void> {
    await apiClient.put("/items/launcher", { order });
  },
  /** Launch an app: its most recent file (made if there's none). */
  async openApp(kind: string): Promise<{ file_id: string; created: boolean }> {
    const { data } = await apiClient.post(`/items/open/${kind}`);
    return data;
  },
  async store(): Promise<{ items: StoreItem[]; is_admin: boolean }> {
    const { data } = await apiClient.get("/items/store");
    return data;
  },
  async add(kind: string): Promise<void> {
    await apiClient.post(`/items/store/${kind}`);
  },
  async remove(kind: string): Promise<void> {
    await apiClient.delete(`/items/store/${kind}`);
  },
  async setDisabled(disabled: string[]): Promise<{ disabled: string[] }> {
    const { data } = await apiClient.put("/items/store/admin", { disabled });
    return data;
  },
  async list(kind?: string): Promise<ItemListEntry[]> {
    const { data } = await apiClient.get("/items", { params: kind ? { kind } : undefined });
    return data.items;
  },
  async create(body: { kind: string; title?: string; folder_id?: string | null; data?: unknown }): Promise<ItemDoc> {
    const { data } = await apiClient.post("/items", body);
    return data;
  },
  async get<T>(fileId: string): Promise<ItemDoc<T>> {
    const { data } = await apiClient.get(`/items/${fileId}`, { params: RECENT });
    return data;
  },
  /** Older months of it; all of them when none is named. */
  async older(fileId: string, months: string[]): Promise<{ revision: number; months: Got }> {
    const { data } = await apiClient.get(`/items/${fileId}/older`, { params: months.length ? { months: months.join(",") } : undefined, timeout: 60_000 });
    return data;
  },
  async revision(fileId: string): Promise<number> {
    const { data } = await apiClient.get(`/items/${fileId}/revision`);
    return data.revision;
  },
  /** The whole file, answered with the whole file.
   *  Throws an axios error; a 409 carries ``{revision, data}`` (the newer state). */
  async save<T>(fileId: string, data: T, baseRevision: number, saveId: string): Promise<{ revision: number; data: T }> {
    const res = await apiClient.put(`/items/${fileId}`, { data, base_revision: baseRevision, save_id: saveId });
    return res.data;
  },
  /** Save as a patch against ``baseRevision``; the answer's ``fix`` is what
   *  the server's validation changed (apply it to what you sent). ``saveId``
   *  is the save's own name: sent again because no answer came, one that had
   *  landed is answered with the file as it is (``had``), not done twice. */
  async savePatch<T>(fileId: string, patch: PatchOp[], baseRevision: number, saveId: string): Promise<{ revision: number; fix: PatchOp[]; older?: Older; had?: undefined } | (Answer<T> & { had: true })> {
    const res = await apiClient.put(`/items/${fileId}`, { patch, base_revision: baseRevision, save_id: saveId }, { params: RECENT });
    return res.data;
  },
  async action<T>(fileId: string, name: string, args: Record<string, unknown> = {}): Promise<ActionResult<T>> {
    const { data } = await apiClient.post(`/items/${fileId}/actions/${name}`, { args }, { params: RECENT, timeout: 60_000 });
    return data;
  },
  /** Move data older than ``before`` (YYYY-MM-DD) into a new archive file. */
  async archive<T>(fileId: string, before: string): Promise<Answer<T> & { archive_id: string; size_bytes: number }> {
    const { data } = await apiClient.post(`/items/${fileId}/archive`, { before }, { params: RECENT, timeout: 120_000 });
    return data;
  },
  async restore<T>(fileId: string, versionId: string): Promise<Answer<T>> {
    const { data } = await apiClient.post(`/items/${fileId}/restore/${versionId}`, undefined, { params: RECENT });
    return data;
  },
  /** What was asked inside this app before the one Ask panel. */
  async thread(fileId: string): Promise<{ turns: AiTurn[] }> {
    const { data } = await apiClient.get(`/items/${fileId}/ai`);
    return { turns: data.turns ?? [] };
  },
  async clearThread(fileId: string): Promise<void> {
    await apiClient.delete(`/items/${fileId}/ai`);
  },
};
