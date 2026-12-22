import { ChevronUp, MessageSquare, Send, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button, IconButton, toast } from "@/components/ui";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { clearNotes, composeNotesMessage, removeNote, useNotes, useNotesStore } from "./notes";

/** Sends the notes as one message (queued by the engine when a turn is running). */
export async function sendNotes(threadId: string): Promise<boolean> {
  const notes = useNotesStore.getState().byThread[threadId] ?? [];
  if (!notes.length) return false;
  try {
    const res = await call("turns.start", {
      thread_id: threadId,
      input: [{ type: "text", text: composeNotesMessage(notes) }],
      model: null,
      effort: null,
      mode: null,
    });
    clearNotes(threadId);
    const n = notes.length;
    toast.success(res.queued ? `${n} note${n === 1 ? "" : "s"} queued` : `${n} note${n === 1 ? "" : "s"} sent to the agent`, {
      description: res.queued ? "They go to the agent when the current turn ends." : undefined,
    });
    return true;
  } catch (e) {
    toast.error("Couldn't send the notes", { description: errorMessage(e) });
    return false;
  }
}

/** The notes written so far, at the foot of the panel, and the button that sends them. */
export function NotesTray({ threadId, onJump }: { threadId: string; onJump: (path: string) => void }) {
  const notes = useNotes(threadId);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  if (!notes.length)
    return (
      <div className="flex h-7 shrink-0 items-center gap-1.5 border-t border-border-subtle px-3 text-xs text-fg-subtle">
        <MessageSquare className="size-3.5" />
        Click a line number (drag or Shift-click for several) to leave a note for the agent.
      </div>
    );
  return (
    <div className="shrink-0 border-t border-border bg-surface">
      {open ? (
        <ul className="max-h-48 overflow-auto border-b border-border-subtle py-1" aria-label="Notes">
          {notes.map((n) => (
            <li key={n.id} className="group flex items-start gap-2 px-3 py-1 hover:bg-hover">
              <button type="button" onClick={() => onJump(n.path)} className="min-w-0 flex-1 rounded-sm text-left focus-ring">
                <span className="block truncate font-mono text-2xs text-fg-subtle">
                  {n.path}
                  {n.where ? `, ${n.where}` : ""}
                </span>
                <span className="block truncate text-sm text-fg">{n.text}</span>
              </button>
              <IconButton size="xs" label="Delete note" icon={<Trash2 />} onClick={() => removeNote(threadId, n.id)} />
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex h-9 items-center gap-2 px-2">
        <Button variant="ghost" size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <ChevronUp className={cn("transition-transform", !open && "rotate-180")} />
          {notes.length} note{notes.length === 1 ? "" : "s"}
        </Button>
        <span className="flex-1" />
        <Button variant="ghost" size="sm" onClick={() => clearNotes(threadId)}>
          Clear
        </Button>
        <Button
          variant="primary"
          size="sm"
          icon={<Send />}
          loading={sending}
          onClick={() => {
            setSending(true);
            void sendNotes(threadId).finally(() => setSending(false));
          }}
        >
          Send to agent
        </Button>
      </div>
    </div>
  );
}
