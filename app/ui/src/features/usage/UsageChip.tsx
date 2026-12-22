import { Fragment, useState } from "react";
import { Popover } from "@/components/ui";
import { cn } from "@/lib/cn";
import { useProviders, useUsage } from "@/stores";
import { UsagePopoverContent, useHoldPercent } from "./UsagePopoverContent";
import { maxUsed, shortName } from "./usage";

/**
 * A line for the top bar: "Opus leads · Claude 62% used · Codex 88% used". Who leads when that
 * is known (`lead`), then each agent's fullest window with a small bar before it, in the
 * warning colour once it reaches the point where the project holds work back. Nothing when
 * there is neither. It opens to every window as a meter.
 */
export function UsageChip({ projectId, holdPercent, lead, className }: { projectId?: string | null; holdPercent?: number; /** The orchestrator's model, by name. */ lead?: string | null; className?: string }) {
  const [open, setOpen] = useState(false);
  const providers = useProviders();
  const { limits } = useUsage();
  const hold = useHoldPercent(projectId, holdPercent);

  const parts = providers
    .filter((p) => p.installed)
    .map((p) => ({ id: p.id, name: shortName(p), used: maxUsed(limits[p.id]) }))
    .filter((p): p is { id: string; name: string; used: number } => p.used != null);
  if (parts.length === 0 && !lead) return null;

  const text = (p: { name: string; used: number }) => `${p.name} ${Math.round(p.used)}% used`;
  const label = [lead ? `${lead} leads` : null, parts.length > 0 ? parts.map(text).join(", ") : null].filter(Boolean).join(". ");

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      className="w-96 max-w-[calc(100vw-16px)] p-3"
      trigger={
        <button
          type="button"
          aria-label={label}
          title="Show your subscriptions"
          className={cn(
            "no-drag inline-flex min-w-0 shrink items-center gap-1.5 whitespace-nowrap rounded-sm px-1 text-sm tabular-nums text-fg-muted hover:text-fg focus-ring",
            className,
          )}
        >
          {lead ? <span className="min-w-0 truncate">{lead} leads</span> : null}
          {parts.map((p, i) => {
            const held = p.used >= hold;
            const pct = Math.max(0, Math.min(100, Math.round(p.used)));
            return (
              <Fragment key={p.id}>
                {i > 0 || lead ? <span aria-hidden>·</span> : null}
                <span className="inline-flex shrink-0 items-center gap-1">
                  <span aria-hidden data-usage-bar className="h-[3px] w-6 shrink-0 overflow-hidden rounded-full bg-subtle">
                    <span className={cn("block h-full rounded-full", held ? "bg-warning" : "bg-accent")} style={{ width: `${Math.max(8, pct)}%` }} />
                  </span>
                  <span className={cn(held && "text-warning-text")} data-held={held || undefined}>
                    {text(p)}
                  </span>
                </span>
              </Fragment>
            );
          })}
        </button>
      }
    >
      <UsagePopoverContent projectId={projectId} holdPercent={holdPercent} />
    </Popover>
  );
}
