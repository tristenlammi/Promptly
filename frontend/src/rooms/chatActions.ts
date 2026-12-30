/** What you do with a whole chat: quiet, at the top, out of the list, read. */
import type { QueryClient } from "@tanstack/react-query";

import { roomsApi, type Room } from "@/api/rooms";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { setLevel } from "./apps/actions";
import { isOutside } from "./apps/model";
import { BOOTSTRAP_KEY, patchRoom, updateBootstrap } from "./cache";
import type { Chat } from "./chats";

export const COMING_KEY = ["rooms", "next"] as const;

type Mine = Parameters<typeof roomsApi.updateMyRoom>[1];

/** Shown at once; put back if the server says no. */
async function mine(qc: QueryClient, chat: Chat, body: Mine, now: (r: Room) => Room, group?: { notify?: "all" | "none"; muted_until?: string | null }): Promise<boolean> {
  patchRoom(qc, chat.id, now);
  if (group && chat.group) {
    const id = chat.group.id;
    updateBootstrap(qc, (b) => ({ ...b, spaces: b.spaces.map((s) => (s.id === id ? { ...s, ...group } : s)) }));
  }
  try {
    await roomsApi.updateMyRoom(chat.id, body);
    return true;
  } catch (err) {
    void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
    toast.error(apiErrorMessage(err, "That didn't work. Try again."));
    return false;
  }
}

/** Quiet: for good (``true``), until then, or not any more (``false``). */
export async function setMuted(qc: QueryClient, chat: Chat, quiet: boolean | string, opts: { say?: boolean } = {}) {
  if (chat.rooms.some(isOutside)) return setLevel(qc, chat, quiet ? "quiet" : "show", opts);
  const until = typeof quiet === "string" ? quiet : null;
  const notify = quiet === true ? ("none" as const) : ("all" as const);
  const body: Mine = until ? { muted_until: until } : { notify, muted_until: null };
  const ok = await mine(qc, chat, body, (r) => (chat.group ? r : { ...r, ...(until ? {} : { notify }), muted_until: until }), { ...(until ? {} : { notify }), muted_until: until });
  if (ok && opts.say !== false) toast.success(quiet ? `${chat.title} is muted` : `You'll hear from ${chat.title} again`, quiet ? { action: { label: "Undo", onClick: () => void setMuted(qc, chat, false, { say: false }) } } : undefined);
}

export async function setPinned(qc: QueryClient, chat: Chat, pinned: boolean) {
  // One of somebody's chats at the top is enough; none, once taken down.
  const others = pinned ? [] : chat.rooms.filter((r) => r.id !== chat.id && r.pinned_at);
  for (const r of others) {
    patchRoom(qc, r.id, (x) => ({ ...x, pinned_at: null }));
    void roomsApi.updateMyRoom(r.id, { pinned: false }).catch(() => qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY }));
  }
  if (await mine(qc, chat, { pinned }, (r) => ({ ...r, pinned_at: pinned ? new Date().toISOString() : null }))) void qc.invalidateQueries({ queryKey: COMING_KEY });
}

export async function hideChat(qc: QueryClient, chat: Chat) {
  if (await mine(qc, chat, { hidden: true }, (r) => ({ ...r, hidden: true, pinned_at: null }))) {
    toast.success(`${chat.title} is out of your list until somebody writes`, {
      action: { label: "Undo", onClick: () => void roomsApi.updateMyRoom(chat.id, { hidden: false }).then(() => qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY })) },
    });
  }
}

export function markChatRead(qc: QueryClient, chat: Chat) {
  for (const r of [...chat.rooms, ...chat.topics]) {
    if (!r.unread) continue;
    patchRoom(qc, r.id, (x) => ({ ...x, last_read_seq: x.last_seq, unread: 0, mentions: 0 }));
    void roomsApi.markRead(r.id, r.last_seq).catch(() => qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY }));
  }
}
