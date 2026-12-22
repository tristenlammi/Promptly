import { registerActions } from "@/lib/keys";

/** Shortcut actions for answering the one open request of the visible thread. */
export const APPROVAL_ACTIONS = {
  approve: "approvals.approve",
  approveForThread: "approvals.approveForThread",
  deny: "approvals.deny",
  denyWithNote: "approvals.denyWithNote",
} as const;

// With Alt, so they work from the message box (which has the focus while a thread is open)
// without taking a letter from anything typed; Ctrl+Y is Redo in text fields.
registerActions([
  { id: APPROVAL_ACTIONS.approve, title: "Approve the open request", defaultChord: "alt+y", group: "Approvals" },
  { id: APPROVAL_ACTIONS.approveForThread, title: "Approve the open request for this thread", defaultChord: "alt+shift+y", group: "Approvals" },
  { id: APPROVAL_ACTIONS.deny, title: "Deny the open request", defaultChord: "alt+n", group: "Approvals" },
  { id: APPROVAL_ACTIONS.denyWithNote, title: "Deny the open request with a note", defaultChord: "alt+shift+n", group: "Approvals" },
]);
