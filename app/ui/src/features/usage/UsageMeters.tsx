import { useEffect } from "react";
import { cn } from "@/lib/cn";
import { resetsIn } from "@/lib/format";
import type { RateWindow } from "@/protocol";
import { loadUsage, useProviders, useUsage } from "@/stores";
import { atHold, DEFAULT_HOLD_PERCENT, windowLabel } from "./usage";

/**
 * How much of each subscription is used right now: a row for every window an installed agent
 * reports, and for an agent that reports nothing, the turns the app counted itself.
 */
export function UsageMeters({
  holdPercent = DEFAULT_HOLD_PERCENT,
  compact = false,
  told = false,
  className,
}: {
  /** A bar turns to the warning colour at or above this (the project's "hold work back" point). */
  holdPercent?: number;
  /** Tighter rows, for a popover or a side panel. */
  compact?: boolean;
  /** Only the agents that say how much is used. */
  told?: boolean;
  className?: string;
}) {
  const providers = useProviders();
  const { limits, turnsLastDay } = useUsage();
  // The turns counted go stale while the app is open: look again each time this is shown.
  useEffect(() => {
    void loadUsage();
  }, []);
  // One that is not signed in has no subscription to show, unless it did something lately.
  const installed = providers.filter((p) => p.installed && (!told || limits[p.id]?.windows.length) && (p.auth.status !== "signed_out" || limits[p.id]?.windows.length || turnsLastDay[p.id]));

  if (installed.length === 0) return <p className={cn("text-xs text-fg-subtle", className)}>No agent is installed and signed in on this computer yet.</p>;

  // In a tile there is no room for three columns: the bar lies under its words.
  const cols = told ? "grid-cols-[minmax(0,1fr)_auto]" : compact ? "grid-cols-[11.5rem_minmax(0,1fr)_6.5rem]" : "grid-cols-[minmax(0,190px)_minmax(0,1fr)_auto]";
  const row = cn("grid items-center gap-x-3 border-t border-border first:border-t-0", cols, compact ? "py-1.5" : "py-2");

  return (
    <ul aria-label="Subscriptions" className={cn("flex flex-col", className)}>
      {installed.map((p) => {
        const windows = limits[p.id]?.windows ?? [];
        if (windows.length === 0) {
          const turns = turnsLastDay[p.id] ?? 0;
          return (
            <li key={p.id} className={row}>
              <span className="min-w-0">
                <span className="block truncate text-sm text-fg">{p.name}</span>
                <span className="block truncate text-sm text-fg-subtle">Not reported by the agent</span>
              </span>
              <span className="min-w-0 truncate text-sm text-fg-muted">
                {turns} {turns === 1 ? "turn" : "turns"} in the last day
              </span>
              <span className="text-right text-sm text-fg-subtle">counted by the app</span>
            </li>
          );
        }
        return windows.map((w) => <WindowRow key={`${p.id}:${w.label}`} name={p.name} window={w} holdPercent={holdPercent} className={row} roomy={!compact && !told} under={told} />);
      })}
    </ul>
  );
}

function WindowRow({ name, window: w, holdPercent, className, roomy, under }: { name: string; window: RateWindow; holdPercent: number; className: string; roomy: boolean; under: boolean }) {
  const pct = w.used_percent != null ? Math.max(0, Math.min(100, Math.round(w.used_percent))) : null;
  const held = atHold(w, holdPercent);
  const reset = resetsIn(w.resets_at);
  const value = pct != null ? `${pct}%` : (w.status ?? "No figure given");
  const text = reset ? `${value} · ${reset}` : value;
  return (
    <li className={className}>
      <span className="min-w-0">
        <span className="block truncate text-sm text-fg">{name}</span>
        <span className="block truncate text-sm text-fg-subtle">{windowLabel(w.label)}</span>
      </span>
      <div
        role="meter"
        aria-label={`${name}, ${w.label}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
        aria-valuetext={`${text}${held ? ", work is held back" : ""}`}
        data-held={held || undefined}
        className={cn("h-1.5 min-w-0 overflow-hidden rounded-full bg-subtle", under && "order-last col-span-2 mt-1.5")}
      >
        {pct != null ? <div className={cn("h-full rounded-full", held ? "bg-warning" : "bg-accent")} style={{ width: `${pct && Math.max(2, pct)}%` }} /> : null}
      </div>
      <span className={cn("text-right text-sm tabular-nums", under && "self-start", roomy && "min-w-36 whitespace-nowrap", held ? "text-warning-text" : "text-fg-muted")}>{text}</span>
    </li>
  );
}
