import * as RTG from "@radix-ui/react-toggle-group";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface Segment<V extends string = string> {
  value: V;
  label: ReactNode;
  icon?: ReactNode;
  /** Accessible name when the label is only an icon. */
  "aria-label"?: string;
  disabled?: boolean;
}

/** One of a few, all visible: Build/Plan, Light/Dark/System, Unified/Split. */
export function SegmentedControl<V extends string = string>({
  value,
  onChange,
  segments,
  size = "md",
  tone = "default",
  className,
  ...aria
}: {
  value: V;
  onChange: (value: V) => void;
  segments: Segment<V>[];
  size?: "sm" | "md";
  /** `accent`: one full-width bordered bar of equal segments, the chosen one in the accent's soft colour. */
  tone?: "default" | "accent";
  className?: string;
  "aria-label"?: string;
}) {
  const accent = tone === "accent";
  return (
    <RTG.Root
      type="single"
      value={value}
      onValueChange={(v) => {
        if (v) onChange(v as V);
      }}
      aria-label={aria["aria-label"]}
      className={cn(
        accent ? "flex w-full items-stretch overflow-hidden rounded-md border border-border bg-surface" : "inline-flex items-center gap-0.5 rounded-md border border-border bg-subtle p-0.5",
        className,
      )}
    >
      {segments.map((s) => (
        <RTG.Item
          key={s.value}
          value={s.value}
          disabled={s.disabled}
          aria-label={s["aria-label"]}
          className={cn(
            "inline-flex items-center justify-center gap-1 text-fg-muted transition-colors focus-ring disabled:opacity-40 [&_svg]:size-3.5",
            accent
              ? "min-w-0 flex-1 border-l border-border first:border-l-0 hover:bg-hover hover:text-fg focus-visible:-outline-offset-2 data-[state=on]:bg-accent-soft data-[state=on]:font-medium data-[state=on]:text-accent-text"
              : "rounded-sm font-medium hover:text-fg data-[state=on]:bg-surface data-[state=on]:text-fg data-[state=on]:shadow-sm dark:data-[state=on]:bg-active",
            accent ? (size === "sm" ? "h-6 px-2 text-xs" : "h-7 px-2 text-sm") : size === "sm" ? "h-5 px-1.5 text-xs" : "h-6 px-2 text-sm",
          )}
        >
          {s.icon}
          {s.label}
        </RTG.Item>
      ))}
    </RTG.Root>
  );
}
