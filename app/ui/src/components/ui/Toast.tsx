import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { create } from "zustand";
import { cn } from "@/lib/cn";

export type ToastKind = "info" | "success" | "warning" | "error";

export interface ToastOptions {
  kind?: ToastKind;
  /** A second line. */
  description?: ReactNode;
  /** A button in the toast. */
  action?: { label: string; onClick: () => void };
  /** Milliseconds; 0 keeps it until closed. Default 4 s, errors 8 s. */
  duration?: number;
  /** Same id replaces the toast that has it (for "Saving…" then "Saved"). */
  id?: string;
}

interface ToastEntry extends ToastOptions {
  id: string;
  title: ReactNode;
  kind: ToastKind;
}

const MAX_TOASTS = 5;

const useToasts = create<{ toasts: ToastEntry[] }>(() => ({ toasts: [] }));
let seq = 0;

/**
 * Shows a short message at the bottom right. Returns its id (pass to `dismissToast`).
 * `toast("Copied")`, `toast.error("Could not push", { description: err.message })`.
 */
export function toast(title: ReactNode, options: ToastOptions = {}): string {
  const id = options.id ?? `t${++seq}`;
  const entry: ToastEntry = { ...options, id, title, kind: options.kind ?? "info" };
  useToasts.setState((s) => {
    const rest = s.toasts.filter((t) => t.id !== id);
    return { toasts: [...rest, entry].slice(-MAX_TOASTS) };
  });
  return id;
}
toast.success = (title: ReactNode, o: Omit<ToastOptions, "kind"> = {}) => toast(title, { ...o, kind: "success" });
toast.warning = (title: ReactNode, o: Omit<ToastOptions, "kind"> = {}) => toast(title, { ...o, kind: "warning" });
toast.error = (title: ReactNode, o: Omit<ToastOptions, "kind"> = {}) => toast(title, { ...o, kind: "error" });

export function dismissToast(id: string): void {
  useToasts.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

const icons: Record<ToastKind, ReactNode> = {
  info: <Info className="text-info-text" />,
  success: <CircleCheck className="text-success-text" />,
  warning: <TriangleAlert className="text-warning-text" />,
  error: <CircleAlert className="text-danger-text" />,
};

function ToastView({ t }: { t: ToastEntry }) {
  const duration = t.duration ?? (t.kind === "error" ? 8000 : 4000);
  useEffect(() => {
    if (!duration) return;
    const timer = setTimeout(() => dismissToast(t.id), duration);
    return () => clearTimeout(timer);
  }, [t.id, duration, t.title]);
  return (
    <div
      role={t.kind === "error" ? "alert" : "status"}
      data-toast
      className={cn(
        "pointer-events-auto flex w-[340px] max-w-[calc(100vw-24px)] items-start gap-2.5 rounded-lg border border-border",
        "bg-overlay px-3 py-2.5 shadow-lg animate-slide-up [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0",
      )}
    >
      {icons[t.kind]}
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-fg">{t.title}</div>
        {t.description ? <div className="mt-0.5 text-xs text-fg-muted">{t.description}</div> : null}
        {t.action ? (
          <button
            type="button"
            className="mt-1.5 rounded-sm text-xs font-medium text-accent-text hover:underline focus-ring"
            onClick={() => {
              t.action?.onClick();
              dismissToast(t.id);
            }}
          >
            {t.action.label}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => dismissToast(t.id)}
        className="-mr-1 rounded-sm p-0.5 text-fg-subtle hover:bg-hover hover:text-fg focus-ring"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

/** Put once near the root. */
export function Toaster() {
  const toasts = useToasts((s) => s.toasts);
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed bottom-3 right-3 z-[60] flex flex-col items-end gap-2"
    >
      {toasts.map((t) => (
        <ToastView key={t.id} t={t} />
      ))}
    </div>
  );
}
