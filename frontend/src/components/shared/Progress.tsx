import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/utils/cn";

const between = (v: number) => Math.max(0, Math.min(1, v || 0));

/** How much of it is done, as a ring with something in the middle. ``value``
 *  from 0 to 1. ``parts`` cuts it up: two of four people have been. */
export function ProgressRing({ value, size = 56, stroke = 6, children, color, parts, label }: { value: number; size?: number; stroke?: number; children?: ReactNode; color?: string; parts?: number; label?: string }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = between(value);
  const mid = size / 2;
  const cut = parts && parts > 1 ? parts : 0;
  const gap = cut ? stroke * 1.9 : 0;
  const piece = cut ? c / cut - gap : 0;
  const round = { cx: mid, cy: mid, r, strokeWidth: stroke, strokeLinecap: "round" as const };
  return (
    <div className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }} role={label ? "img" : undefined} aria-label={label}>
      <svg width={size} height={size} className="ui-ring -rotate-90" aria-hidden>
        {cut ? (
          Array.from({ length: cut }, (_, i) => (
            <circle key={i} {...round} stroke={i < Math.round(v * cut) ? (color ?? "var(--accent)") : "var(--active)"} strokeDasharray={`${piece} ${c - piece}`} strokeDashoffset={-(i * (piece + gap) + gap / 2)} />
          ))
        ) : (
          <>
            <circle {...round} stroke="var(--active)" />
            {/* A round end would leave a dot at nothing. */}
            <circle {...round} stroke={color ?? "var(--accent)"} strokeDasharray={c} strokeDashoffset={c * (1 - v)} opacity={v > 0 ? 1 : 0} />
          </>
        )}
      </svg>
      {children && <div className="absolute inset-0 flex items-center justify-center text-xs font-semibold tabular-nums">{children}</div>}
    </div>
  );
}

/** The same as a line. */
export function ProgressBar({ value, className, color, label }: { value: number; className?: string; color?: string; label?: string }) {
  const v = between(value);
  return (
    <div className={cn("ui-bar", className)} role={label ? "progressbar" : undefined} aria-label={label} aria-valuenow={label ? Math.round(v * 100) : undefined} style={color ? ({ "--c": color } as CSSProperties) : undefined}>
      <i style={{ width: `${v * 100}%` }} />
    </div>
  );
}
