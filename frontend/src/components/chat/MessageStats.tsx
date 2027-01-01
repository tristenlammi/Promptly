import { useState } from "react";
import { Box, Clock, Coins, Cpu, Gauge, Info, Zap } from "lucide-react";

import { Popover } from "@/components/shared/Popover";
import { cn } from "@/utils/cn";
import { formatUsd } from "@/utils/currency";

interface MessageStatsProps {
  promptTokens?: number | null;
  completionTokens?: number | null;
  ttftMs?: number | null;
  totalMs?: number | null;
  costUsd?: number | null;
  /** Friendly name of the model that produced this reply (already
   *  resolved by the caller from the raw model id). Shown first so the
   *  version pager doubles as a model comparison. */
  modelLabel?: string | null;
  className?: string;
}

/** Format a millisecond duration as a compact human string. */
function formatMs(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 10) return `${seconds.toFixed(2)} s`;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds - minutes * 60);
  return `${minutes}m ${remainder}s`;
}

function formatTokens(n: number | null | undefined): string | null {
  if (n == null || !Number.isFinite(n) || n < 0) return null;
  return n.toLocaleString();
}

/**
 * Tiny info icon + hover/focus tooltip showing per-message performance
 * metrics AND cost. Renders nothing if no metrics are available (e.g.
 * historical messages from before the metrics migration).
 *
 * Hidden entirely on mobile (``hidden md:inline-flex``) — phone screens
 * are too tight for a hover tooltip pattern and the info isn't critical
 * enough to warrant a dedicated tap-to-open sheet. Desktop users get
 * the full breakdown by hovering the single grey ``i``.
 */
export function MessageStats({
  promptTokens,
  completionTokens,
  ttftMs,
  totalMs,
  costUsd,
  modelLabel,
  className,
}: MessageStatsProps) {
  const [over, setOver] = useState(false);
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  const ttft = formatMs(ttftMs);
  const total = formatMs(totalMs);
  const prompt = formatTokens(promptTokens);
  const completion = formatTokens(completionTokens);

  // Generation speed = response tokens / the time spent generating them.
  // We exclude time-to-first-token (the model's "thinking"/queue latency)
  // so this reflects decode throughput, not end-to-end latency; fall back
  // to total time when ttft isn't available.
  const genMs =
    typeof totalMs === "number" &&
    typeof ttftMs === "number" &&
    totalMs > ttftMs
      ? totalMs - ttftMs
      : totalMs;
  const speed =
    typeof completionTokens === "number" &&
    completionTokens > 0 &&
    typeof genMs === "number" &&
    genMs > 0
      ? completionTokens / (genMs / 1000)
      : null;
  const speedLabel =
    speed != null && Number.isFinite(speed)
      ? `${speed >= 100 ? Math.round(speed) : speed.toFixed(1)} tok/s`
      : null;
  const cost =
    typeof costUsd === "number" && Number.isFinite(costUsd) && costUsd > 0
      ? formatUsd(costUsd)
      : null;

  const model = typeof modelLabel === "string" && modelLabel.trim()
    ? modelLabel.trim()
    : null;

  // If we have literally nothing to show, skip the UI entirely.
  if (
    !ttft &&
    !total &&
    !prompt &&
    !completion &&
    !cost &&
    !speedLabel &&
    !model
  )
    return null;

  const rows: Array<{
    icon: React.ReactNode;
    label: string;
    value: string;
  }> = [];
  if (model) {
    rows.push({
      icon: <Box className="h-3 w-3" />,
      label: "Model",
      value: model,
    });
  }
  if (ttft) {
    rows.push({
      icon: <Zap className="h-3 w-3" />,
      label: "Thought for",
      value: ttft,
    });
  }
  if (total) {
    rows.push({
      icon: <Clock className="h-3 w-3" />,
      label: "Total time",
      value: total,
    });
  }
  if (prompt) {
    rows.push({
      icon: <Cpu className="h-3 w-3" />,
      label: "Prompt tokens",
      value: prompt,
    });
  }
  if (completion) {
    rows.push({
      icon: <Cpu className="h-3 w-3" />,
      label: "Response tokens",
      value: completion,
    });
  }
  if (speedLabel) {
    rows.push({
      icon: <Gauge className="h-3 w-3" />,
      label: "Speed",
      value: speedLabel,
    });
  }
  if (cost) {
    rows.push({
      icon: (
        <Coins className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
      ),
      label: "Cost (AUD)",
      value: cost,
    });
  }

  const summary = [
    model && `model ${model}`,
    ttft && `thought ${ttft}`,
    total && `total ${total}`,
    prompt && `${prompt} prompt tokens`,
    completion && `${completion} response tokens`,
    speedLabel && `speed ${speedLabel}`,
    cost && `cost ${cost}`,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <span
      className={cn(
        // Desktop only — phone headers are too tight for the tooltip
        // and the info isn't critical to chat flow.
        "hidden items-center md:inline-flex",
        className
      )}
    >
      <span
        className="inline-flex"
        onPointerEnter={() => setOver(true)}
        onPointerLeave={() => setOver(false)}
        onFocus={() => setOver(true)}
        onBlur={() => setOver(false)}
      >
        <button
          ref={setBtn}
          type="button"
          className={cn(
            "inline-flex h-4 w-4 items-center justify-center rounded-full",
            "text-[var(--text-muted)] transition",
            "hover:bg-black/[0.05] hover:text-[var(--text)]",
            "focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--ring)]",
            "dark:hover:bg-white/[0.08]"
          )}
          aria-label={`Message stats: ${summary}`}
        >
          <Info className="h-3 w-3" aria-hidden />
        </button>
        <Popover
          open={over}
          onClose={() => setOver(false)}
          anchor={btn}
          role="tooltip"
          focusOnOpen="none"
          className="pointer-events-none w-max min-w-[11rem] max-w-[18rem] px-3 py-2"
        >
          <div className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
            Response stats
          </div>
          <ul className="space-y-1 text-xs">
            {rows.map((row) => (
              <li
                key={row.label}
                className="flex items-center justify-between gap-3"
              >
                <span className="inline-flex items-center gap-1.5 text-[var(--text-muted)]">
                  {row.icon}
                  {row.label}
                </span>
                <span className="font-medium tabular-nums text-[var(--text)]">
                  {row.value}
                </span>
              </li>
            ))}
          </ul>
          {cost && (
            <div className="mt-1.5 border-t border-[var(--border)] pt-1.5 text-xs text-[var(--text-muted)]">
              Cost as reported by the provider, in US dollars. Replies
              from providers that don't report one show no cost here; the
              Usage screen has estimates for those.
            </div>
          )}
        </Popover>
      </span>
    </span>
  );
}
