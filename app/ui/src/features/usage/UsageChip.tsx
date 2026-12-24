import { useState } from "react";
import { Popover } from "@/components/ui";
import { cn } from "@/lib/cn";
import { useProviders, useUsage } from "@/stores";
import { UsagePopoverContent, useHoldPercent } from "./UsagePopoverContent";
import { usageRings } from "./usage";

/**
 * The subscriptions in the top bar, as small as they go: a ring in each maker's colour with
 * how much is used beside it, in the warning colour once the project holds work back. Who is
 * who, every window and who leads the team are in the popover it opens. Nothing when no
 * agent says.
 */
export function UsageChip({ projectId, holdPercent, lead, className }: { projectId?: string | null; holdPercent?: number; /** The orchestrator's model, by name. */ lead?: string | null; className?: string }) {
  const [open, setOpen] = useState(false);
  const providers = useProviders();
  const { limits } = useUsage();
  const hold = useHoldPercent(projectId, holdPercent);
  const rings = usageRings(providers, limits);
  if (rings.length === 0) return null;

  const label = rings.map((r) => `${r.name} ${Math.round(r.used)}% used`).join(", ");
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      className="w-[27rem] max-w-[calc(100vw-16px)] p-3"
      trigger={
        <button
          type="button"
          aria-label={label}
          title={label}
          className={cn(
            "no-drag inline-flex h-7 shrink-0 items-center gap-2.5 whitespace-nowrap rounded-md px-1.5 text-xs tabular-nums text-fg-muted hover:bg-hover hover:text-fg focus-ring",
            className,
          )}
        >
          {rings.map((r) => {
            const held = r.used >= hold;
            return (
              <span key={r.id} data-usage-ring={r.id} data-held={held || undefined} className={cn("inline-flex items-center gap-1", held && "text-warning-text")}>
                <Ring used={r.used} color={r.color} />
                {Math.round(r.used)}%
              </span>
            );
          })}
        </button>
      }
    >
      {lead ? <p className="mb-2 border-b border-border pb-2 text-xs text-fg-muted">{lead} leads this team.</p> : null}
      <UsagePopoverContent projectId={projectId} holdPercent={holdPercent} />
    </Popover>
  );
}

const RADIUS = 5.5;
const ROUND = 2 * Math.PI * RADIUS;

/** The whole ring is faintly in the maker's colour, so it can be told by it at 0% too. */
function Ring({ used, color }: { used: number; color: string }) {
  const part = Math.max(0, Math.min(100, used)) / 100;
  return (
    <svg viewBox="0 0 14 14" className="size-3.5 shrink-0 -rotate-90" fill="none" stroke={color} strokeWidth={2.5} aria-hidden>
      <circle cx={7} cy={7} r={RADIUS} opacity={0.35} />
      {part > 0 ? <circle cx={7} cy={7} r={RADIUS} strokeDasharray={`${part * ROUND} ${ROUND}`} /> : null}
    </svg>
  );
}
