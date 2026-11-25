import type { AnalyticsModelRow, AnalyticsSourceRow } from "@/api/types";
import { cn } from "@/utils/cn";
import { type CostDisplay, formatApprox, rateNote } from "@/utils/currency";

import { type CostFigure, costLabel, costNotes, sourceName } from "./costLabels";

// ---------------------------------------------------------------------------
// The cost tables shared by the personal Usage screen and the admin
// Analytics screen. Plain components (no data fetching), so what they say
// about a cost (reported, estimate, free, unknown) is tested directly.
// ---------------------------------------------------------------------------

const intFmt = (n: number) => Math.round(n).toLocaleString();

/** One cost cell: the figure, worded for its kind, with the explanation
 *  on hover and (when an admin set a rate) the approximate second
 *  currency in the tooltip too. */
export function CostCell({ row, display }: { row: CostFigure; display?: CostDisplay | null }) {
  const label = costLabel(row);
  const approx = label.kind === "unknown" || label.kind === "free" ? null : formatApprox(row.cost_usd_window, display);
  return (
    <span
      title={approx ? `${label.title} ${approx} (${rateNote(display)})` : label.title}
      data-cost-kind={label.kind}
      className={cn(
        "tabular-nums",
        label.kind === "unknown" && "italic text-amber-700 dark:text-amber-400",
        label.kind === "free" && "text-[var(--text-muted)]",
        (label.kind === "reported" || label.kind === "estimated") && "font-medium text-[var(--text)]"
      )}
    >
      {label.text}
    </span>
  );
}

const th = "px-2 py-1.5 font-semibold";
const td = "px-2 py-1.5 text-right tabular-nums text-[var(--text-muted)]";

/** Per-model breakdown, read from the usage ledger. */
export function ModelCostTable({
  rows,
  display,
  nameOf,
}: {
  rows: AnalyticsModelRow[];
  display?: CostDisplay | null;
  /** Friendly name for a model id, if the caller has one. */
  nameOf?: (modelId: string) => string | undefined;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead className="text-left uppercase tracking-wider text-[10px] text-[var(--text-muted)]">
          <tr>
            <th className={th}>Model</th>
            <th className={cn(th, "text-right")} title="Every call to the model: chat replies and everything else done for you.">
              Calls
            </th>
            <th className={cn(th, "text-right")}>Tokens</th>
            <th
              className={cn(th, "text-right")}
              title="What each model cost, in US dollars. A figure marked est. is an estimate from the price on file; Unknown means there was nothing to work a cost out from. Hover a figure to see which."
            >
              Cost (USD)
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const name = nameOf?.(row.model_id);
            return (
              <tr key={row.model_id} className="border-t border-[var(--border)] first:border-t-0">
                <td className={cn("px-2 py-1.5 text-[11px] text-[var(--text)]", !name && "font-mono")} title={row.model_id}>
                  <span className="block max-w-[24ch] truncate">{name ?? row.model_id}</span>
                </td>
                <td className={td}>{intFmt(row.calls_window ?? row.messages_window)}</td>
                <td className={td}>{intFmt(row.prompt_tokens_window + row.completion_tokens_window)}</td>
                <td className="px-2 py-1.5 text-right">
                  <CostCell row={row} display={display} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Per-feature breakdown: what the calls were for. */
export function SourceCostTable({ rows, display }: { rows: AnalyticsSourceRow[]; display?: CostDisplay | null }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead className="text-left uppercase tracking-wider text-[10px] text-[var(--text-muted)]">
          <tr>
            <th className={th}>What for</th>
            <th className={cn(th, "text-right")}>Calls</th>
            <th className={cn(th, "text-right")}>Tokens</th>
            <th className={cn(th, "text-right")}>Cost (USD)</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.source} className="border-t border-[var(--border)] first:border-t-0">
              <td className="px-2 py-1.5 text-[11px] text-[var(--text)]" title={row.source}>
                {sourceName(row.source)}
              </td>
              <td className={td}>{intFmt(row.calls_window)}</td>
              <td className={td}>{intFmt(row.prompt_tokens_window + row.completion_tokens_window)}</td>
              <td className="px-2 py-1.5 text-right">
                <CostCell row={row} display={display} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The plain-words notes under the headline cost: how much is an
 *  estimate, how much is unknown, where the history starts, and what the
 *  second currency is. Renders nothing when there's nothing to say. */
export function CostNotes({
  summary,
  display,
}: {
  summary: {
    cost_usd_window: number;
    estimated_cost_usd_window?: number;
    unknown_cost_calls_window?: number;
    ledger_since?: string | null;
    window_days: number;
  };
  display?: CostDisplay | null;
}) {
  const notes = costNotes(summary);
  const rate = rateNote(display);
  if (rate) notes.push(`Figures marked ≈ are approximate: ${rate}`);
  if (notes.length === 0) return null;
  return (
    <ul role="note" aria-label="About these costs" className="space-y-0.5 text-[11px] text-[var(--text-muted)]">
      {notes.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}
