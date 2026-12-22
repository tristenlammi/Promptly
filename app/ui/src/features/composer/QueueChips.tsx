import { ArrowUpToLine, Clock, Pause, Pencil, Send, X } from "lucide-react";
import { useState } from "react";
import { IconButton, toast, Tooltip } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { InputPart, QueuedMessage } from "@/protocol";
import { useQueuedMessages, useRunningTurn } from "@/stores";
import { getDraft, setDraft } from "./draftStore";
import { partsToText, preview } from "./parts";

const SHOWN = 3;

/** A message's parts as one line: its text, `@path` for mentions, "picture" for images. */
export function partsText(parts: InputPart[]): string {
  return parts
    .map((p) => (p.type === "text" ? p.text : p.type === "mention" ? `@${p.path}` : "[picture]"))
    .join(" ")
    .trim();
}

/**
 * The thread's waiting messages, from the engine (`queued` and `thread.queued`), so they
 * survive a reload and show messages queued from another window. Each can be taken back; a
 * held one (it was waiting when the app last stopped, and does not start on its own) can be
 * sent now.
 */
export function QueueChips({ threadId }: { threadId: string }) {
  const queued = useQueuedMessages(threadId);
  // A held message sent while a turn runs waits behind it (the engine says so: `turns.send_queued`).
  const running = !!useRunningTurn(threadId);
  const [expanded, setExpanded] = useState(false);
  if (!queued.length) return null;
  const shown = expanded ? queued : queued.slice(0, SHOWN);
  const extra = queued.length - shown.length;
  return (
    <div className="mb-1.5 flex flex-wrap items-center gap-1.5 px-1" role="list" aria-label="Queued messages">
      {shown.map((q, i) => (
        <Chip key={q.turn_id} q={q} first={i === 0} running={running} />
      ))}
      {extra > 0 ? (
        <button type="button" className="rounded-sm text-xs text-fg-subtle hover:text-fg focus-ring" onClick={() => setExpanded(true)}>
          +{extra} more queued
        </button>
      ) : null}
    </div>
  );
}

function Chip({ q, first, running }: { q: QueuedMessage; first: boolean; running: boolean }) {
  const [busy, setBusy] = useState(false);
  const text = preview(partsText(q.input), 48) || "Picture";
  // Editing takes the message back into the box: it is sent again, at the end of the line,
  // when the person is done with it. A picture cannot be put back into the box.
  const editable = q.input.every((p) => p.type === "text" || p.type === "mention");
  const edit = async () => {
    setBusy(true);
    try {
      await call("turns.cancel_queued", { thread_id: q.thread_id, turn_id: q.turn_id });
      const back = partsToText(q.input);
      const now = getDraft(q.thread_id);
      setDraft(q.thread_id, {
        ...now,
        text: now.text.trim() ? `${back.text.trimEnd()}\n\n${now.text}` : back.text,
        mentions: [...back.mentions, ...now.mentions.filter((m) => !back.mentions.some((x) => x.path === m.path))],
      });
      document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')?.focus();
    } catch (e) {
      toast.error("Couldn't take it back to edit", { description: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  const act = async (method: "turns.cancel_queued" | "turns.send_queued" | "turns.queue_first", failure: string) => {
    setBusy(true);
    try {
      await call(method, { thread_id: q.thread_id, turn_id: q.turn_id });
    } catch (e) {
      toast.error(failure, { description: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  const tip = q.held
    ? `Held: it was waiting when the app stopped. ${running ? "Send it to start when the current turn ends" : "Send it now"}, or take it back.`
    : `Sends when the ${first ? "current turn" : "message before it"} ends`;
  return (
    <span
      role="listitem"
      className="inline-flex h-6 max-w-80 items-center gap-1 rounded-full border border-border bg-subtle pl-2 pr-0.5 text-xs text-fg-muted animate-pop-in"
    >
      <Tooltip content={tip} side="top">
        <span tabIndex={0} className="inline-flex min-w-0 items-center gap-1.5 rounded-sm focus-ring">
          {q.held ? <Pause className="size-3 shrink-0 text-warning-text" aria-hidden /> : <Clock className="size-3 shrink-0 text-fg-subtle" aria-hidden />}
          <span className="sr-only">{q.held ? "Held: " : "Queued: "}</span>
          <span className="min-w-0 truncate">{text}</span>
        </span>
      </Tooltip>
      {q.held ? (
        <IconButton size="xs" label={running ? "Send after this turn" : "Send now"} icon={<Send />} disabled={busy} onClick={() => void act("turns.send_queued", "Couldn't send it")} />
      ) : null}
      {!q.held && !first ? (
        <IconButton size="xs" label="Send this one next" icon={<ArrowUpToLine />} disabled={busy} onClick={() => void act("turns.queue_first", "Couldn't move it")} />
      ) : null}
      {editable ? <IconButton size="xs" label="Edit" icon={<Pencil />} disabled={busy} onClick={() => void edit()} /> : null}
      <IconButton size="xs" label="Take back" icon={<X />} disabled={busy} onClick={() => void act("turns.cancel_queued", "Couldn't take it back")} />
    </span>
  );
}
