import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export type Tone = "neutral" | "accent" | "success" | "warning" | "danger" | "info";

const tones: Record<Tone, string> = {
  neutral: "bg-subtle text-fg-muted border-border",
  accent: "bg-accent-soft text-accent-text border-accent-border",
  success: "bg-success-soft text-success-text border-success-border",
  warning: "bg-warning-soft text-warning-text border-warning-border",
  danger: "bg-danger-soft text-danger-text border-danger-border",
  info: "bg-info-soft text-info-text border-info-border",
};

const dots: Record<Tone, string> = {
  neutral: "bg-fg-subtle",
  accent: "bg-accent",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  info: "bg-info",
};

/** A small label: a status, a count, a kind. */
export function Badge({
  tone = "neutral",
  children,
  icon,
  className,
  mono,
}: {
  tone?: Tone;
  children: ReactNode;
  icon?: ReactNode;
  className?: string;
  /** For ids, branches, counts. */
  mono?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-[18px] max-w-full shrink-0 items-center gap-1 rounded-sm border px-1.5 text-2xs font-medium",
        "[&_svg]:size-3 [&_svg]:shrink-0",
        mono && "font-mono",
        tones[tone],
        className,
      )}
    >
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** A coloured dot, for status in lists. `pulse` for something running. */
export function StatusDot({ tone = "neutral", pulse, className, label }: { tone?: Tone; pulse?: boolean; className?: string; label?: string }) {
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("relative inline-flex size-2 shrink-0", className)}
    >
      {pulse ? <span className={cn("absolute inset-0 animate-ping rounded-full opacity-60", dots[tone])} /> : null}
      <span className={cn("relative inline-flex size-2 rounded-full", dots[tone])} />
    </span>
  );
}
