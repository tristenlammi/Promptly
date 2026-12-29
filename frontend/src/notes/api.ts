/** The Notes API (``/api/notes``, ``backend/app/notes/router.py``). */
import { apiClient } from "@/api/client";

import type { AiAction, AiProposal, DocNode, ListOpts, Note, NoteItem, NoteKind, NoteLabel, NoteUser, NoteView, ProposedTask, ReminderIn } from "./types";

export interface Page {
  notes: Note[];
  next_cursor: string | null;
  users: Record<string, NoteUser>;
  /** With words, first page: notes close in meaning that don't use them (AI search). */
  related?: Note[];
}

/** An answer from your notes, and the ones it came from. */
export interface Answer {
  answer: string;
  found: boolean;
  /** Ids of the notes it says it used, best first. */
  from: string[];
  notes: Note[];
  users: Record<string, NoteUser>;
}

/** An item that comes back (Undo), as it was. */
export type ItemBack = Pick<NoteItem, "id" | "text" | "parent_id" | "checked"> & { position: number; checked_by?: string | null; aisle?: string | null; ref?: string | null };

export interface NewNote {
  client_id: string;
  kind: NoteKind;
  title?: string;
  body_doc?: DocNode | null;
  items?: { id: string; text: string; checked?: boolean; indent?: boolean }[];
  color?: string;
  tag_ids?: string[];
  pinned?: boolean;
  archived?: boolean;
  source?: string;
}

export interface NotePatch {
  base_revision: number;
  title?: string;
  body_doc?: DocNode | null;
  color?: string;
  kind?: NoteKind;
  list_opts?: ListOpts;
  /** An AI proposal being applied: the note as it was is kept as a version. */
  checkpoint?: "ai";
}

export type BulkAction = "pin" | "unpin" | "archive" | "unarchive" | "color" | "label" | "unlabel" | "trash";

/** Changes wait in a queue behind each other, so one that hangs (a phone at
 *  the back of a shop) gives up and is tried again: every one of them may be
 *  sent twice. */
const QUEUE = { timeout: 20_000 };

export const notesApi = {
  async list(view: NoteView, opts: { q?: string; cursor?: string | null; limit?: number } = {}): Promise<Page> {
    const { data } = await apiClient.get<Page>("/notes", {
      params: { view, q: opts.q || undefined, cursor: opts.cursor || undefined, limit: opts.limit ?? 200 },
    });
    return data;
  },
  async get(id: string): Promise<Note> {
    const { data } = await apiClient.get<{ note: Note }>(`/notes/${id}`);
    return data.note;
  },
  async create(body: NewNote): Promise<Note> {
    const { data } = await apiClient.post<{ note: Note }>("/notes", body, QUEUE);
    return data.note;
  },
  async patch(id: string, body: NotePatch): Promise<Note> {
    const { data } = await apiClient.patch<{ note: Note }>(`/notes/${id}`, body, QUEUE);
    return data.note;
  },
  async addItem(id: string, body: { id: string; text: string; after_id?: string | null; parent_id?: string | null; checked?: boolean }): Promise<NoteItem> {
    const { data } = await apiClient.post<{ item: NoteItem }>(`/notes/${id}/items`, body, QUEUE);
    return data.item;
  },
  async patchItem(id: string, itemId: string, body: { text?: string; checked?: boolean; parent_id?: string | null; position?: number; aisle?: string }): Promise<void> {
    await apiClient.patch(`/notes/${id}/items/${itemId}`, body, QUEUE);
  },
  async deleteItem(id: string, itemId: string): Promise<void> {
    await apiClient.delete(`/notes/${id}/items/${itemId}`, QUEUE);
  },
  /** ``ids``: only these (what the person saw). */
  async itemsBulk(id: string, action: "untick_all" | "delete_ticked" | "sort" | "sort_aisle", ids?: string[]): Promise<void> {
    await apiClient.post(`/notes/${id}/items/bulk`, { action, ids }, QUEUE);
  },
  /** Undo of a removal: they are back as they were. */
  async itemsPut(id: string, items: ItemBack[]): Promise<void> {
    await apiClient.post(`/notes/${id}/items/put`, { items }, QUEUE);
  },
  async me(id: string, body: { pinned?: boolean; archived?: boolean; position?: number; seen?: boolean; board?: boolean; shopping?: boolean; found_off?: string[] }): Promise<void> {
    await apiClient.put(`/notes/${id}/me`, body, QUEUE);
  },
  /** You have it open (or not any more): who else has. */
  async here(id: string, here: boolean): Promise<string[]> {
    const { data } = await apiClient.post<{ here: string[] }>(`/notes/${id}/here`, { here });
    return data.here;
  },
  /** Which list is your shopping list. ``moved``: how many things came over from Tasks. */
  async shopping(): Promise<{ note_id: string | null; moved: number }> {
    const { data } = await apiClient.get<{ note_id: string | null; moved: number }>("/notes/shopping");
    return data;
  },
  /** Ask your notes: those that fit go to the model with the question. */
  async ask(question: string, model: { provider_id: string; model_id: string }, signal?: AbortSignal): Promise<Answer> {
    const { data } = await apiClient.post<Answer>("/notes/ask", { question, ...model }, { timeout: 150_000, signal });
    return data;
  },
  async labels(id: string, tagIds: string[]): Promise<NoteLabel[]> {
    const { data } = await apiClient.put<{ labels: NoteLabel[] }>(`/notes/${id}/labels`, { tag_ids: tagIds });
    return data.labels;
  },
  async bulk(ids: string[], action: BulkAction, extra: { color?: string; tag_id?: string } = {}): Promise<void> {
    await apiClient.post("/notes/bulk", { ids, action, ...extra });
  },
  /** Your note → Trash; someone else's → you leave it. */
  async remove(id: string): Promise<void> {
    await apiClient.delete(`/notes/${id}`);
  },
  async restore(id: string): Promise<void> {
    await apiClient.post(`/notes/${id}/restore`);
  },
  async forever(id: string): Promise<void> {
    await apiClient.delete(`/notes/${id}/forever`);
  },
  async emptyTrash(): Promise<void> {
    await apiClient.delete("/notes/trash");
  },
  /** One of your own pictures or recordings into the note (a retry with the same id is safe). */
  async attach(id: string, body: { id: string; file_id: string; kind?: "image" | "audio"; duration_ms?: number | null; peaks?: number[] | null }): Promise<Note> {
    const { data } = await apiClient.post<{ note: Note }>(`/notes/${id}/attachments`, body);
    return data.note;
  },
  async detach(id: string, aid: string): Promise<Note> {
    const { data } = await apiClient.delete<{ note: Note }>(`/notes/${id}/attachments/${aid}`);
    return data.note;
  },
  async transcribe(id: string, aid: string): Promise<Note> {
    const { data } = await apiClient.post<{ note: Note }>(`/notes/${id}/attachments/${aid}/transcribe`);
    return data.note;
  },
  /** Your reminder: a task in your Tasks, linked to the note. */
  async setReminder(id: string, body: ReminderIn): Promise<Note> {
    const { data } = await apiClient.put<{ note: Note }>(`/notes/${id}/reminder`, body);
    return data.note;
  },
  async clearReminder(id: string): Promise<Note> {
    const { data } = await apiClient.delete<{ note: Note }>(`/notes/${id}/reminder`);
    return data.note;
  },
  async members(id: string): Promise<Members> {
    const { data } = await apiClient.get<Members>(`/notes/${id}/members`);
    return data;
  },
  /** Share with people on this server (the owner only). */
  async share(id: string, userIds: string[]): Promise<Members> {
    const { data } = await apiClient.post<Members>(`/notes/${id}/members`, { user_ids: userIds });
    return data;
  },
  /** The owner takes someone off; your own id = Leave. */
  async unshare(id: string, userId: string): Promise<Members | { left: true }> {
    const { data } = await apiClient.delete<Members | { left: true }>(`/notes/${id}/members/${userId}`);
    return data;
  },
  async transcription(): Promise<TranscriptionStatus> {
    const { data } = await apiClient.get<TranscriptionStatus>("/notes/admin/transcription");
    return data;
  },
  async setTranscription(on: boolean): Promise<TranscriptionStatus> {
    const { data } = await apiClient.put<TranscriptionStatus>("/notes/admin/transcription", { on });
    return data;
  },
  /** AI search over notes: the admin's switch and two totals. */
  async aiSearch(): Promise<AiSearchStatus> {
    const { data } = await apiClient.get<AiSearchStatus>("/notes/admin/ai-search");
    return data;
  },
  async setAiSearch(on: boolean): Promise<AiSearchStatus> {
    const { data } = await apiClient.put<AiSearchStatus>("/notes/admin/ai-search", { on });
    return data;
  },
  /** Your own "Find notes by meaning". */
  async mySearch(): Promise<MySearch> {
    const { data } = await apiClient.get<MySearch>("/notes/settings/search");
    return data;
  },
  async setMySearch(on: boolean): Promise<MySearch> {
    const { data } = await apiClient.put<MySearch>("/notes/settings/search", { on });
    return data;
  },
  async versions(id: string): Promise<NoteVersionRow[]> {
    const { data } = await apiClient.get<{ versions: NoteVersionRow[] }>(`/notes/${id}/versions`);
    return data.versions;
  },
  async version(id: string, versionId: string): Promise<NoteVersion> {
    const { data } = await apiClient.get<{ version: NoteVersion }>(`/notes/${id}/versions/${versionId}`);
    return data.version;
  },
  async restoreVersion(id: string, versionId: string): Promise<Note> {
    const { data } = await apiClient.post<{ note: Note }>(`/notes/${id}/versions/${versionId}/restore`);
    return data.note;
  },
  /** A proposal from the model — nothing is saved. */
  async ai(id: string, action: AiAction, model: { provider_id: string; model_id: string }): Promise<AiProposal> {
    const { data } = await apiClient.post<{ proposal: AiProposal }>(`/notes/${id}/ai/${action}`, model, { timeout: 150_000 });
    return data.proposal;
  },
  /** Make a copy: a new note of your own. */
  async copy(id: string, clientId: string): Promise<{ note: Note; skipped_attachments: number }> {
    const { data } = await apiClient.post<{ note: Note; skipped_attachments: number }>(`/notes/${id}/copy`, { client_id: clientId });
    return data;
  },
  async toDocument(id: string): Promise<{ note: Note; document: { id: string; title: string; href: string } | null; file_id: string }> {
    const { data } = await apiClient.post(`/notes/${id}/to-document`, {});
    return data;
  },
  async undoDocument(id: string): Promise<Note> {
    const { data } = await apiClient.delete<{ note: Note }>(`/notes/${id}/to-document`);
    return data.note;
  },
  /** Copy to a workspace (N2.6): where you can add a page. */
  async workspaceTargets(): Promise<WorkspaceTarget[]> {
    const { data } = await apiClient.get<{ workspaces: WorkspaceTarget[] }>("/notes/to-workspace/targets");
    return data.workspaces;
  },
  async toWorkspace(id: string, workspaceId: string, parentId: string | null): Promise<{ workspace: string; href: string; item_id: string; title: string }> {
    const { data } = await apiClient.post(`/notes/${id}/to-workspace`, { workspace_id: workspaceId, parent_id: parentId });
    return data;
  },
  async taskLists(): Promise<{ available: boolean; lists: { id: string; name: string; color?: string | null }[] }> {
    const { data } = await apiClient.get("/notes/to-tasks/lists");
    return data;
  },
  async toTasks(id: string, list: string | null, tasks: ProposedTask[]): Promise<ToTasksResult> {
    const { data } = await apiClient.post<ToTasksResult>(`/notes/${id}/to-tasks`, { list, tasks });
    return data;
  },
  async undoTasks(id: string, fileId: string, taskIds: string[]): Promise<number> {
    const { data } = await apiClient.post<{ removed: number }>(`/notes/${id}/to-tasks/undo`, { file_id: fileId, task_ids: taskIds });
    return data.removed;
  },
};

/** An earlier version of a note (kept before edits, AI changes and restores). */
export interface NoteVersionRow {
  id: string;
  revision: number;
  reason: "edit" | "restore" | "ai" | "send";
  made_by: string | null;
  created_at: string;
  title: string;
  kind: string;
  preview: string;
}

export interface NoteVersion extends NoteVersionRow {
  snapshot: { title: string; kind: NoteKind; body_doc: DocNode | null; color: string; items: NoteItem[] };
}

export interface ToTasksResult {
  file_id: string;
  task_ids: string[];
  count: number;
  list: string;
  href: string;
}

/** Who a note is shared with. */
export interface Members {
  owner_id: string;
  members: { user_id: string; added_by: string | null; added_at: string }[];
  users: Record<string, NoteUser>;
}

/** The admin's switch for transcribing voice notes. */
export interface TranscriptionStatus {
  on: boolean;
  backend: "local" | "openai";
  choice: boolean | null;
  ready: boolean;
}

/** The admin's switch for finding notes by meaning (two totals, nobody's notes). */
export interface AiSearchStatus {
  ready: boolean;
  on: boolean;
  local: boolean;
  provider: string;
  model: string;
  indexed: number;
  total: number;
}

/** Your own "Find notes by meaning"; ``available`` is the server's switch. */
export interface MySearch {
  available: boolean;
  on: boolean;
  local: boolean;
  provider: string;
}

/** A workspace a note can be copied into (you're its owner, an admin or an editor). */
export interface WorkspaceTarget {
  id: string;
  title: string;
  role: string;
  notebooks: { id: string; title: string }[];
}
