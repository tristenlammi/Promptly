import type { QueryClient } from "@tanstack/react-query";

import { roomsApi, type Attachment, type LibraryGif, type Message, type PollDraft, type RemindWhen, type RoomPreview, type SharedPlace, type VoiceSend } from "@/api/rooms";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { patchRoom } from "./cache";
import { whatOf } from "./chats";
import { newClientId } from "./format";
import { useRoomsStore, type LocalFile, type PendingMessage } from "./store";

export function toggleReaction(m: Message, emoji: string, meId: string) {
  const store = useRoomsStore.getState();
  const had = m.reactions.some((r) => r.emoji === emoji && r.user_ids.includes(meId));
  const before = m.reactions;
  // Optimistic: the server's ``reaction`` event replaces this with the truth.
  store.patchMessage(m.room_id, m.id, (cur) => {
    let reactions = cur.reactions.map((r) =>
      r.emoji === emoji ? { ...r, user_ids: had ? r.user_ids.filter((u) => u !== meId) : [...r.user_ids, meId] } : r,
    );
    if (!had && !reactions.some((r) => r.emoji === emoji)) reactions = [...reactions, { emoji, user_ids: [meId] }];
    return { ...cur, reactions: reactions.filter((r) => r.user_ids.length > 0) };
  });
  const call = had ? roomsApi.removeReaction(m.id, emoji) : roomsApi.addReaction(m.id, emoji);
  call.catch((err) => {
    store.patchMessage(m.room_id, m.id, (cur) => ({ ...cur, reactions: before }));
    toast.error(apiErrorMessage(err, "Couldn't react to that message."));
  });
}

export async function togglePin(m: Message) {
  const store = useRoomsStore.getState();
  store.patchMessage(m.room_id, m.id, (cur) => ({ ...cur, pinned: !m.pinned }));
  try {
    const updated = await roomsApi.editMessage(m.id, { pinned: !m.pinned });
    if (updated) store.upsertMessage(updated);
    toast.success(m.pinned ? "No longer kept" : m.meta?.app ? "Kept" : "Kept for everyone here");
  } catch (err) {
    store.patchMessage(m.room_id, m.id, (cur) => ({ ...cur, pinned: m.pinned }));
    toast.error(apiErrorMessage(err, "Couldn't keep that message."));
  }
}

/** How long "Undo" stays on offer after a delete. */
const UNDO_MS = 10_000;

/** Take it back now, for everyone, with a few seconds to change your mind: Undo
 *  asks the server to put the message back exactly as it was. ``final``: at
 *  another app it can't come back. */
export function deleteMessage(m: Message, final = false) {
  if (m.deleted) return;
  const store = useRoomsStore.getState();
  store.patchMessage(m.room_id, m.id, (cur) => ({ ...cur, deleted: true, body: "", attachments: [], reactions: [] }));
  roomsApi.deleteMessage(m.id).then(
    () => {
      if (final) return void toast.success("Taken back");
      toast.success("Taken back", {
        duration: UNDO_MS,
        action: {
          label: "Undo",
          onClick: () => {
            roomsApi.restoreMessage(m.id).then(
              (back) => store.upsertMessage(back),
              (err) => toast.error(apiErrorMessage(err, "Couldn't bring that message back.")),
            );
          },
        },
      });
    },
    (err) => {
      store.patchMessage(m.room_id, m.id, () => m);
      toast.error(apiErrorMessage(err, "Couldn't take that back."));
    },
  );
}

export async function editMessage(m: Message, body: string): Promise<boolean> {
  const store = useRoomsStore.getState();
  const prev = m;
  store.patchMessage(m.room_id, m.id, (cur) => ({ ...cur, body, edited_at: new Date().toISOString() }));
  try {
    const updated = await roomsApi.editMessage(m.id, { body });
    if (updated) store.upsertMessage(updated);
    return true;
  } catch (err) {
    store.patchMessage(m.room_id, m.id, () => prev);
    toast.error(apiErrorMessage(err, "Couldn't save your edit."));
    return false;
  }
}

/** "Remind me" on a message: it becomes a task in your Tasks (only you see it). */
export async function remindMe(m: Message, when: RemindWhen) {
  try {
    const got = await roomsApi.remind(m.id, when);
    const at = got.due ? (when === "hour" ? "in an hour" : when === "evening" ? "this evening" : "tomorrow morning") : null;
    toast.success(at ? `I'll remind you ${at}.` : "Added to Tasks.", {
      action: { label: "Open Tasks", onClick: () => window.location.assign(got.href) },
    });
  } catch (err) {
    toast.error(apiErrorMessage(err, "Couldn't set that reminder."));
  }
}

export async function copyText(m: Message) {
  try {
    await navigator.clipboard.writeText(m.body);
    toast.success("Copied");
  } catch {
    toast.error("Your browser didn't let that be copied.");
  }
}

// ---- sending ----------------------------------------------------------------
//
// A message is on screen the moment it's sent. Behind that each chat has one
// line to the server: one message at a time, so they arrive in the order they
// were written. Without reception the whole line waits, and goes out by itself
// (the server knows each by its client id: nothing is ever posted twice).

export interface SendInput {
  body: string;
  reply_to_id: string | null;
  attachments: Attachment[];
  place?: SharedPlace | null;
  gif?: LibraryGif | null;
  voice?: VoiceSend | null;
  poll?: PollDraft | null;
  /** Pictures and files still on their way up: shown now, sent when there.
   *  ``ready`` is asked again at every try: it goes on where it stopped. */
  uploading?: { files: LocalFile[]; ready: () => Promise<Attachment[]> };
}

const lines = new Map<string, { list: PendingMessage[]; busy: boolean; quiet: boolean }>();
/** What a waiting message still has to bring along (this page only). */
const uploads = new Map<string, () => Promise<Attachment[]>>();

/** No answer at all, or the server is busy or restarting: it can go later.
 *  Anything else is a no (blocked, taken out of the group, too big). */
export function canGoLater(err: unknown): boolean {
  const status = (err as { response?: { status?: number } } | null)?.response?.status;
  return status === undefined ? !(err instanceof UploadRefused) : status === 408 || status === 429 || status >= 500;
}

export class UploadRefused extends Error {}

const WAITS = [4_000, 10_000, 30_000, 60_000];
let tries = 0;
let later: ReturnType<typeof setTimeout> | null = null;

/** Everything that waits, once more, oldest first in each chat. */
export function sendWaiting(qc: QueryClient, only?: (p: PendingMessage) => boolean) {
  const { pending } = useRoomsStore.getState();
  for (const [roomId, list] of Object.entries(pending)) {
    for (const p of [...list].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
      if (p.status === "failed" && !p.refused && (only?.(p) ?? true)) void sendMessage(qc, roomId, p, p, { quiet: true });
    }
  }
}

function tryLater(qc: QueryClient) {
  if (later) return;
  later = setTimeout(() => {
    later = null;
    tries++;
    sendWaiting(qc);
  }, WAITS[Math.min(tries, WAITS.length - 1)]);
}

/** Optimistic send: a pending row appears at once and is swapped for the
 *  real message when the server answers (or its live event arrives). */
export async function sendMessage(
  qc: QueryClient,
  roomId: string,
  input: SendInput,
  retryOf?: PendingMessage,
  /** ``quiet``: no word about it when it fails (a resend nobody asked for). */
  opts?: { quiet?: boolean },
): Promise<void> {
  const store = useRoomsStore.getState();
  const line = lines.get(roomId) ?? { list: [], busy: false, quiet: true };
  lines.set(roomId, line);
  if (retryOf) {
    if (line.list.some((p) => p.client_id === retryOf.client_id)) return;
    store.setPendingStatus(roomId, retryOf.client_id, "sending");
    line.list.push({ ...retryOf, status: "sending" });
  } else {
    const pending: PendingMessage = {
      client_id: newClientId(),
      room_id: roomId,
      body: input.body,
      reply_to_id: input.reply_to_id,
      attachments: input.attachments,
      place: input.place ?? null,
      gif: input.gif ?? null,
      voice: input.voice ?? null,
      poll: input.poll ?? null,
      ...(input.uploading ? { files: input.uploading.files } : {}),
      status: "sending",
      created_at: new Date().toISOString(),
    };
    if (input.uploading) uploads.set(pending.client_id, input.uploading.ready);
    store.addPending(pending);
    line.list.push(pending);
  }
  line.quiet = line.quiet && !!opts?.quiet;
  if (line.busy) return;
  line.busy = true;
  try {
    while (line.list.length) {
      const p = line.list[0];
      try {
        await post(qc, p);
        line.list.shift();
        tries = 0;
      } catch (err) {
        if (canGoLater(err)) {
          // What was written after it waits behind it.
          for (const w of line.list.splice(0)) store.setPendingStatus(roomId, w.client_id, "failed");
          tryLater(qc);
        } else {
          line.list.shift();
          store.setPendingStatus(roomId, p.client_id, "failed", true);
          if (!line.quiet) toast.error(apiErrorMessage(err, "That didn't send."));
        }
      }
    }
  } finally {
    line.busy = false;
    line.quiet = true;
  }
}

async function post(qc: QueryClient, p: PendingMessage) {
  const store = useRoomsStore.getState();
  // Taken back while it waited.
  if (!(store.pending[p.room_id] ?? []).some((x) => x.client_id === p.client_id)) return;
  let attachments = p.attachments;
  const coming = uploads.get(p.client_id);
  if (coming) {
    attachments = [...attachments, ...(await coming())];
  } else if (p.files?.length && !attachments.length) {
    throw new UploadRefused("The page was closed before the file was up.");
  }
  const msg = await roomsApi.send(p.room_id, {
    body: p.body,
    reply_to_id: p.reply_to_id,
    attachment_ids: attachments.map((a) => a.id),
    client_id: p.client_id,
    ...(p.place ? { place: p.place } : {}),
    ...(p.gif ? { gif: p.gif } : {}),
    ...(p.voice ? { voice: p.voice } : {}),
    ...(p.poll ? { poll: p.poll } : {}),
  });
  uploads.delete(p.client_id);
  store.removePending(p.room_id, p.client_id);
  store.upsertMessage(msg);
  noteLast(qc, msg, true);
}

/** The list's line for a chat: this was said last. ``read``: and you know it. */
export function noteLast(qc: QueryClient, m: Message, read: boolean) {
  patchRoom(qc, m.room_id, (r) => {
    const fresh = m.seq >= r.last_seq;
    return {
      ...r,
      last_seq: Math.max(r.last_seq, m.seq),
      last_message_at: fresh ? m.created_at : r.last_message_at,
      preview: fresh ? previewOf(m) : r.preview,
      ...(read ? { last_read_seq: Math.max(r.last_read_seq, m.seq), unread: 0, mentions: 0, hidden: false } : {}),
    };
  });
}

export function previewOf(m: Message): RoomPreview {
  return { seq: m.seq, author_id: m.author_id, body: m.body, kind: m.kind, deleted: m.deleted, what: whatOf(m), meta: m.meta, created_at: m.created_at };
}

/** Take back something that hasn't gone out yet. */
export function discardPending(p: PendingMessage) {
  uploads.delete(p.client_id);
  useRoomsStore.getState().removePending(p.room_id, p.client_id);
}
