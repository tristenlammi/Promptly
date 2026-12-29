import type { ReactNode } from "react";

import { Button } from "@/components/shared/Button";
import { ProgressBar } from "@/components/shared/Progress";
import { cn } from "@/utils/cn";

/** Three dots while something is being written or read. */
export function Thinking({ label = "Your teacher is thinking", className }: { label?: string; className?: string }) {
  return (
    <span role="status" className={cn("inline-flex items-center gap-2.5 text-[var(--text-muted)]", className)}>
      <span className="study-dots" aria-hidden>
        <span />
        <span />
        <span />
      </span>
      {label}
    </span>
  );
}

export function ProgressLine({ value, label }: { value: number; label: string }) {
  return <ProgressBar value={value} label={label} />;
}

/** Something couldn't be shown: what it was, and the way on. */
export function Trouble({ text, onRetry, action }: { text: string; onRetry?: () => void; action?: ReactNode }) {
  return (
    <div className="grid justify-items-center gap-4 px-6 py-16 text-center">
      <p role="alert" className="max-w-sm text-[17px]">
        {text}
      </p>
      {action ?? (onRetry && <Button onClick={onRetry}>Try again</Button>)}
    </div>
  );
}
