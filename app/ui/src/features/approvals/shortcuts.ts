import { useShortcut } from "@/lib/keys";
import type { Item } from "@/protocol";
import { APPROVAL_ACTIONS } from "./actions";
import { useThreadsStore } from "@/stores";
import { useOpenRequests } from "./openRequests";

/**
 * Whether a key pressed now is meant for `threadId`'s request. A thread and its side chat
 * can both wait for a yes at once, side by side: the key goes to the side chat only while
 * the person is in the side chat, and to the thread otherwise. It never crosses over, so a
 * yes typed in one is never a yes to the other's command.
 */
export function keyIsFor(threadId: string): boolean {
  const side = !!useThreadsStore.getState().byId[threadId]?.side_of;
  const at = document.activeElement instanceof Element ? document.activeElement : null;
  const inSide = !!at?.closest("[data-thread-side]");
  return side === inSide;
}

export interface RequestShortcutHandlers {
  approve: () => void;
  approveForThread?: (() => void) | undefined;
  deny: () => void;
  denyWithNote?: (() => void) | undefined;
}

/**
 * Binds the approval shortcuts for `item`, but only while it is the one and only open request
 * of its thread: with two waiting, a key could not say which it meant.
 */
export function useRequestShortcuts(item: Item, enabled: boolean, h: RequestShortcutHandlers): void {
  const open = useOpenRequests(item.thread_id);
  const sole = open.length === 1 && open[0]?.id === item.id;
  const on = enabled && sole;
  const mine = () => keyIsFor(item.thread_id);
  useShortcut(APPROVAL_ACTIONS.approve, () => (mine() ? h.approve() : false), on);
  useShortcut(APPROVAL_ACTIONS.approveForThread, () => (mine() && h.approveForThread ? h.approveForThread() : false), on);
  useShortcut(APPROVAL_ACTIONS.deny, () => (mine() ? h.deny() : false), on);
  useShortcut(APPROVAL_ACTIONS.denyWithNote, () => (mine() && h.denyWithNote ? h.denyWithNote() : false), on);
}
