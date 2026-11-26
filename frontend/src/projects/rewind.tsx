import { History as HistoryIcon, Undo2 } from "lucide-react";
import { useRef, type ReactNode } from "react";

import type { Attached } from "@/api/projects";
import { Button } from "@/components/shared/Button";
import { Modal } from "@/components/shared/Modal";
import { cn } from "@/utils/cn";

/**
 * Rewind from a message in the conversation: the control on each message the
 * owner sent, the question it asks first (with what a rewind cannot put
 * back), and "Undo the rewind".
 */

const muted = "text-[var(--text-muted)]";

/** What a rewind does not put back, until the server's own list has arrived. */
export const REWIND_LIMITS = [
  "Anything that was pushed, published or sent somewhere else.",
  "Databases and anything else outside the project folder.",
  "Files the project ignores that a command changed (installed packages, build output).",
  "Changes you made yourself in the folder after that point are taken back too.",
];

/** The message a rewind was asked from. */
export interface RewindTarget {
  turnId: string;
  /** The words that go back into the message box. */
  text: string;
  attachments: Attached[];
  /** Sent while a request was being worked on: the rewind goes to the start of that request. */
  steer: boolean;
  /** The request it belongs to, in its own words (shown when ``steer``). */
  request: string;
}

/** What the control on a message says it does. */
export function rewindLabel(steer: boolean): string {
  return steer
    ? "Rewind to the start of this request (this message was sent while it was being worked on)"
    : "Rewind to before this message, and edit it";
}

/** Press and hold (a phone has no hover): the same as the control. */
export function useLongPress(run: (() => void) | undefined, ms = 550) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  if (!run) return {};
  return {
    onTouchStart: () => {
      stop();
      timer.current = setTimeout(run, ms);
    },
    onTouchEnd: stop,
    onTouchMove: stop,
    onTouchCancel: stop,
    onContextMenu: (e: { preventDefault: () => void }) => {
      // A long press on a phone opens the browser's own menu otherwise.
      if (window.matchMedia("(pointer: coarse)").matches) e.preventDefault();
    },
  };
}

/** The small control beside a message the owner sent: seen on hover, always there for a finger or the keyboard. */
export function RewindButton({
  steer,
  onClick,
}: {
  steer: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid="rewind-message"
      onClick={onClick}
      aria-label={rewindLabel(steer)}
      title={rewindLabel(steer)}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1 self-center rounded-full px-2 text-xs text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--hover)] hover:text-[var(--text)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] group-hover/msg:opacity-100 [@media(pointer:coarse)]:opacity-70",
      )}
    >
      <HistoryIcon className="h-3.5 w-3.5" aria-hidden />
      <span>{steer ? "Rewind this request" : "Rewind"}</span>
    </button>
  );
}

/** A message the owner sent, with its rewind control: hover on a desktop, press and hold on a phone. */
export function OwnMessage({
  children,
  steer,
  onRewind,
  testId,
}: {
  children: ReactNode;
  steer: boolean;
  onRewind?: () => void;
  testId?: string;
}) {
  const hold = useLongPress(onRewind);
  return (
    <div
      className="group/msg flex justify-end gap-1"
      data-testid={testId}
      {...hold}
    >
      {onRewind && <RewindButton steer={steer} onClick={onRewind} />}
      {children}
    </div>
  );
}

/** The question before a rewind: what it does, what it stops, and what it cannot put back. */
export function RewindDialog({
  target,
  working,
  limits,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  target: RewindTarget | null;
  /** Work is going (or paused) in this project right now. */
  working: boolean;
  limits: string[];
  busy: boolean;
  error?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open={!!target}
      onClose={() => !busy && onClose()}
      title={rewindTitle(target?.steer === true)}
      widthClass="max-w-lg"
    >
      {target && (
        <RewindQuestion
          target={target}
          working={working}
          limits={limits}
          busy={busy}
          error={error}
          onConfirm={onConfirm}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}

export function rewindTitle(steer: boolean): string {
  return steer
    ? "Rewind to the start of this request?"
    : "Rewind to before this message?";
}

/** What the question says (the dialog's body). */
export function RewindQuestion({
  target,
  working,
  limits,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  target: RewindTarget;
  working: boolean;
  limits: string[];
  busy: boolean;
  error?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const list = limits.length ? limits : REWIND_LIMITS;
  return (
    <div className="flex flex-col gap-3" data-testid="rewind-dialog">
      <p className="text-sm text-[var(--text)]">
        {target.steer ? (
          <>
            You sent this message while a request was being worked on, so there
            is no saved point of its own: the folder goes back to how it was
            just before that request began (“
            {target.request.slice(0, 120)}
            {target.request.length > 120 ? "…" : ""}”).
          </>
        ) : (
          <>
            The files in the project folder go back to how they were just before
            this message.
          </>
        )}{" "}
        Your message is put back in the message box
        {target.attachments.length ? ", with what you attached to it," : ""} so
        you can change it and send it again. The messages after it stay here,
        greyed out, and you can undo the rewind until you send something new.
      </p>
      {working && (
        <p
          data-testid="rewind-stops"
          className="rounded-card border border-[var(--warning-border)] bg-[var(--warning-bg)] p-3 text-sm text-[var(--text)]"
        >
          Work is still open in this project (going, or paused). It will be
          stopped first, and the rewind happens once it has stopped. Decisions
          it is waiting on are dropped.
        </p>
      )}
      <div className={cn("text-xs", muted)} data-testid="rewind-limits">
        <p className="font-medium text-[var(--text)]">
          What a rewind can't put back
        </p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          {list.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
      {error && (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="primary"
          className="!bg-[#D97757] !text-white"
          onClick={onConfirm}
          loading={busy}
          data-testid="rewind-confirm"
        >
          {working ? "Stop the work and rewind" : "Rewind to here"}
        </Button>
      </div>
    </div>
  );
}

/** After a rewind, above the message box: it can be undone until something new is sent. */
export function UndoRewindBar({
  busy,
  onUndo,
}: {
  busy: boolean;
  onUndo: () => void;
}) {
  return (
    <div
      data-testid="undo-rewind"
      role="status"
      className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-card border border-[var(--border)] bg-[var(--hover)] p-3"
    >
      <p className="min-w-0 text-sm text-[var(--text)]">
        The folder was rewound. The greyed-out messages are kept until you send
        something new.
      </p>
      <Button
        size="sm"
        onClick={onUndo}
        loading={busy}
        leftIcon={<Undo2 className="h-3.5 w-3.5" />}
      >
        Undo the rewind
      </Button>
    </div>
  );
}
