import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Button } from "./Button";

/** Nothing here yet: an icon, a sentence, and what to do about it. */
export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
  compact,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
  /** Smaller, for panels. */
  compact?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center text-center",
        compact ? "gap-1.5 px-4 py-6" : "gap-2 px-6 py-12",
        className,
      )}
    >
      {icon ? (
        <div
          className={cn(
            "mb-1 flex items-center justify-center rounded-lg border border-border bg-subtle text-fg-subtle",
            compact ? "size-8 [&_svg]:size-4" : "size-10 [&_svg]:size-5",
          )}
        >
          {icon}
        </div>
      ) : null}
      <div className={cn("font-medium text-fg", compact ? "text-sm" : "text-md")}>{title}</div>
      {description ? <div className="max-w-sm text-sm text-fg-muted">{description}</div> : null}
      {action ? <div className="mt-2 flex items-center gap-2">{action}</div> : null}
    </div>
  );
}

/** Something failed to load. Shows the engine's sentence and a way to try again. */
export function ErrorState({
  title = "Couldn't load this",
  message,
  onRetry,
  className,
  compact,
}: {
  title?: ReactNode;
  message?: ReactNode;
  onRetry?: () => void;
  className?: string;
  compact?: boolean;
}) {
  return (
    <EmptyState
      compact={compact}
      className={className}
      icon={<CircleAlert className="!text-danger-text" />}
      title={title}
      description={message}
      action={
        onRetry ? (
          <Button size="sm" onClick={onRetry}>
            Try again
          </Button>
        ) : undefined
      }
    />
  );
}

export type CalloutTone = "info" | "success" | "warning" | "danger" | "neutral";

const calloutTones: Record<CalloutTone, string> = {
  info: "border-info-border bg-info-soft [&>svg]:text-info-text",
  success: "border-success-border bg-success-soft [&>svg]:text-success-text",
  warning: "border-warning-border bg-warning-soft [&>svg]:text-warning-text",
  danger: "border-danger-border bg-danger-soft [&>svg]:text-danger-text",
  neutral: "border-border bg-subtle [&>svg]:text-fg-subtle",
};

const calloutIcons: Record<CalloutTone, ReactNode> = {
  info: <Info />,
  success: <CircleCheck />,
  warning: <TriangleAlert />,
  danger: <CircleAlert />,
  neutral: <Info />,
};

/** A boxed note inside a view: a warning, a hint, a problem with a fix. */
export function Callout({
  tone = "info",
  title,
  children,
  action,
  icon,
  className,
}: {
  tone?: CalloutTone;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <div
      role={tone === "danger" ? "alert" : undefined}
      className={cn(
        "flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0",
        calloutTones[tone],
        className,
      )}
    >
      {icon ?? calloutIcons[tone]}
      <div className="min-w-0 flex-1">
        {title ? <div className="font-medium text-fg">{title}</div> : null}
        {children ? <div className={cn("text-fg-muted", title && "mt-0.5")}>{children}</div> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
