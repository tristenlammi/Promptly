import { useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CircleDollarSign,
  MessageSquare,
  TrendingUp,
} from "lucide-react";

import {
  useCostDisplay,
  useMyUsageByModel,
  useMyUsageBySource,
  useMyUsageSummary,
  useMyUsageTimeseries,
} from "@/hooks/useUsage";
import { useAvailableModels } from "@/hooks/useProviders";
import {
  Card,
  CardHeader,
  ChartLoading,
  ChartSummaryRow,
  EmptyState,
  ErrorBanner,
  type Metric,
  MetricToggle,
  type RangeDays,
  RangePicker,
  StatCard,
  UsageTrendChart,
  fillMissingDays,
  formatInt,
} from "@/components/usage/shared";
import { CostNotes, ModelCostTable, SourceCostTable } from "@/components/usage/CostTables";
import { cn } from "@/utils/cn";
import { formatApprox, formatUsd } from "@/utils/currency";
import type { MyUsageSummary } from "@/api/types";

/**
 * End-user usage & cost dashboard (Phase 8). The self-scoped twin of the
 * admin ``AnalyticsPanel`` — same window picker, metric toggle, trend
 * chart, and by-model table, but showing only the signed-in user's own
 * numbers and surfacing their personal spend limits up top. Every figure
 * comes from the ``/api/usage/me/*`` endpoints, which are keyed off the
 * session so a user can never read anyone else's usage.
 */
export function UsagePanel() {
  const [days, setDays] = useState<RangeDays>(30);
  // Tokens first for the same reason the admin view defaults to it: the
  // most stable, quota-relevant signal.
  const [metric, setMetric] = useState<Metric>("tokens");

  const summary = useMyUsageSummary(days);
  const series = useMyUsageTimeseries(days);
  const byModel = useMyUsageByModel(days);
  const bySource = useMyUsageBySource(days);
  const display = useCostDisplay();

  const filledSeries = useMemo(
    () => fillMissingDays(series.data ?? [], days),
    [series.data, days]
  );

  // Raw model ids ("deepseek/deepseek-v4-flash") are for machines — show
  // the picker's display names, falling back to the id for models that
  // are no longer offered.
  const { data: availableModels } = useAvailableModels();
  const modelNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of availableModels ?? []) {
      if (!map.has(m.model_id)) map.set(m.model_id, m.display_name);
    }
    return map;
  }, [availableModels]);

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="text-[var(--text-muted)]">
            <BarChart3 className="h-4 w-4" />
          </span>
          <h3 className="text-sm font-semibold">Usage &amp; cost</h3>
        </div>
        <RangePicker value={days} onChange={setDays} />
      </header>

      <p className="text-xs text-[var(--text-muted)]">
        Everything AI did for you over the last <strong>{days}</strong> days:
        chat replies and the work behind them (helper agents, memory, search
        indexing, automations). Costs are in US dollars, the currency
        providers charge in. Some are the provider's own figure and some are
        estimates; each one says which.
      </p>

      {summary.isError && (
        <ErrorBanner message="Failed to load your usage summary." />
      )}

      {summary.data && <VerdictBanner summary={summary.data} />}

      {/* Quota strip — always visible so quotas exist as a concept even for
          uncapped users ("no limit set" beats a section that appears out of
          nowhere the day an admin adds a cap). */}
      {summary.data && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <QuotaMeter
            label="Today"
            used={summary.data.daily_used}
            cap={summary.data.daily_cap}
          />
          <QuotaMeter
            label="This month"
            used={summary.data.monthly_used}
            cap={summary.data.monthly_cap}
          />
          {summary.data.monthly_cost_cap_usd != null && (
            <QuotaMeter
              label="Spending this month"
              used={summary.data.monthly_cost_usd ?? 0}
              cap={summary.data.monthly_cost_cap_usd}
              unit="dollars"
            />
          )}
        </div>
      )}

      {/* Headline cards. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard
          label={`Messages (${days}d)`}
          icon={<MessageSquare className="h-4 w-4" />}
          loading={summary.isLoading}
          value={summary.data ? formatInt(summary.data.messages_window) : "—"}
          hint={
            summary.data
              ? `${formatInt(summary.data.messages_today)} today`
              : undefined
          }
          sparklineSeries={filledSeries}
          sparklineKey="messages"
          sparklineColor="#0ea5e9"
        />
        <StatCard
          label={`Tokens (${days}d)`}
          icon={<Activity className="h-4 w-4" />}
          loading={summary.isLoading}
          value={
            summary.data ? formatInt(summary.data.total_tokens_window) : "—"
          }
          hint={
            summary.data
              ? `${formatInt(summary.data.prompt_tokens_window)} prompt · ${formatInt(
                  summary.data.completion_tokens_window
                )} completion`
              : undefined
          }
          sparklineSeries={filledSeries}
          sparklineKey="prompt_tokens"
          sparklineColor="#a855f7"
        />
        <StatCard
          label={`Cost (${days}d)`}
          icon={<CircleDollarSign className="h-4 w-4" />}
          loading={summary.isLoading}
          value={
            summary.data
              ? `${(summary.data.estimated_cost_usd_window ?? 0) > 0 ? "~" : ""}${formatUsd(summary.data.cost_usd_window)}`
              : "—"
          }
          hint={
            summary.data
              ? [
                  `${formatUsd(summary.data.cost_usd_today)} today`,
                  formatApprox(summary.data.cost_usd_window, display),
                  (summary.data.unknown_cost_calls_window ?? 0) > 0 ? "some costs unknown" : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : undefined
          }
          sparklineSeries={filledSeries}
          sparklineKey="cost_usd"
          sparklineColor="#10b981"
        />
      </div>

      {summary.data && <CostNotes summary={summary.data} display={display} />}

      {/* Trend chart. */}
      <Card>
        <CardHeader
          title="Daily trend"
          subtitle="Your messages, tokens, and cost by day."
          right={<MetricToggle value={metric} onChange={setMetric} />}
        />
        <div className="h-72 w-full px-2 pb-3">
          {series.isLoading ? (
            <ChartLoading />
          ) : filledSeries.length === 0 ? (
            <EmptyState message="No usage recorded in this window yet." />
          ) : (
            <UsageTrendChart series={filledSeries} metric={metric} />
          )}
        </div>
        <ChartSummaryRow series={filledSeries} metric={metric} />
      </Card>

      {/* By model. Read from the usage ledger: every call, filed under the
          model that answered it. */}
      <Card>
        <CardHeader
          title="By model"
          subtitle="Every call to each model, and what kind of figure its cost is."
        />
        <div className="max-h-72 overflow-y-auto px-1 pb-2">
          {byModel.isLoading ? (
            <ChartLoading />
          ) : (byModel.data ?? []).length === 0 ? (
            <EmptyState message="Nothing recorded per model in this window yet." />
          ) : (
            <ModelCostTable
              rows={byModel.data ?? []}
              display={display}
              nameOf={(id) => modelNames.get(id)}
            />
          )}
        </div>
      </Card>

      {/* By feature: what the calls were for. */}
      <Card>
        <CardHeader
          title="What it was for"
          subtitle="Chat is only part of it: this is everything done on your behalf."
        />
        <div className="max-h-72 overflow-y-auto px-1 pb-2">
          {bySource.isLoading ? (
            <ChartLoading />
          ) : (bySource.data ?? []).length === 0 ? (
            <EmptyState message="Nothing recorded in this window yet." />
          ) : (
            <SourceCostTable rows={bySource.data ?? []} display={display} />
          )}
        </div>
      </Card>
    </section>
  );
}

// --------------------------------------------------------------------
// Quota meter — one spend-limit bar (mirrors the admin UserUsageModal).
// --------------------------------------------------------------------
function QuotaMeter({
  label,
  used,
  cap,
  unit = "tokens",
}: {
  label: string;
  used: number;
  cap: number | null;
  unit?: "tokens" | "dollars";
}) {
  const show = (n: number) => (unit === "dollars" ? formatUsd(n) : formatInt(n));
  const pct = cap && cap > 0 ? (used / cap) * 100 : null;
  const tone =
    pct === null ? "neutral" : pct >= 100 ? "danger" : pct >= 80 ? "warn" : "ok";

  return (
    <div className="rounded-card border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
          <TrendingUp className="h-3.5 w-3.5" />
          {label}
        </span>
        {pct !== null && (
          <span
            className={cn(
              "text-[11px] font-semibold tabular-nums",
              tone === "danger" && "text-red-600 dark:text-red-400",
              tone === "warn" && "text-amber-600 dark:text-amber-400",
              tone === "ok" && "text-[var(--text-muted)]"
            )}
          >
            {pct.toFixed(0)}%
          </span>
        )}
      </div>
      <div className="mt-1.5 text-sm font-semibold text-[var(--text)]">
        {show(used)}
        <span className="ml-1 text-xs font-normal text-[var(--text-muted)]">
          {cap === null
            ? `${unit} · no limit set`
            : unit === "dollars"
              ? `/ ${show(cap)} limit`
              : `/ ${show(cap)} tokens`}
        </span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-black/[0.05] dark:bg-white/[0.06]">
        {pct !== null && (
          <div
            className={cn(
              "h-full rounded-full transition-all",
              tone === "danger" && "bg-red-500",
              tone === "warn" && "bg-amber-500",
              tone === "ok" && "bg-emerald-500"
            )}
            style={{ width: `${Math.min(100, pct)}%` }}
          />
        )}
      </div>
    </div>
  );
}

// --------------------------------------------------------------------
// Verdict banner — surfaced only when near or over a cap.
// --------------------------------------------------------------------
function VerdictBanner({ summary }: { summary: MyUsageSummary }) {
  if (summary.verdict === "ok") return null;

  const window = summary.blocking_window === "daily" ? "daily" : "monthly";
  const blocked = summary.verdict === "blocked";
  const what = summary.blocking_unit === "dollars" ? "spending" : "token";

  return (
    <div
      role="status"
      className={cn(
        "flex items-start gap-2 rounded-card border px-3 py-2.5 text-xs",
        blocked
          ? "border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400"
          : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400"
      )}
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>
        {blocked
          ? `You've reached your ${window} ${what} limit — new messages are paused until it resets.`
          : `You're approaching your ${window} ${what} limit.`}
      </span>
    </div>
  );
}
