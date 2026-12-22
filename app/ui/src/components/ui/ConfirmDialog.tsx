import { useState, type ReactNode } from "react";
import { errorMessage } from "@/lib/engine/types";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  /** What will happen, in a sentence. Say if it cannot be undone. */
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Draws the confirm button red. */
  destructive?: boolean;
  /** May be async: the button spins, an error is shown in the dialog, and it closes on success. */
  onConfirm: () => void | Promise<void>;
  /** A second way on, between Cancel and the confirm button. The dialog closes after it. */
  secondary?: { label: string; onSelect: () => void };
  children?: ReactNode;
}

/** "Are you sure?" for anything that destroys or cannot be undone. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive,
  onConfirm,
  secondary,
  children,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!busy) onOpenChange(o);
        if (!o) setError(null);
      }}
      size="sm"
      title={title}
      description={description}
      hideClose
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            {cancelLabel}
          </Button>
          {secondary ? (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                secondary.onSelect();
                onOpenChange(false);
              }}
            >
              {secondary.label}
            </Button>
          ) : null}
          <Button variant={destructive ? "danger" : "primary"} loading={busy} onClick={() => void confirm()} autoFocus>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children || error ? (
        <div className="flex flex-col gap-2 pb-1">
          {children}
          {error ? <p className="text-sm text-danger-text">{error}</p> : null}
        </div>
      ) : null}
    </Dialog>
  );
}
