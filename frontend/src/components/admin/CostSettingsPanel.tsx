import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { adminApi } from "@/api/admin";
import type { ModelPriceRow } from "@/api/types";
import { useAppSettings, useUpdateAppSettings } from "@/hooks/useAdminUsers";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

/**
 * Admin > Analytics: the settings behind every cost figure.
 *
 * - Model prices. A provider that reports the cost of each reply (OpenRouter)
 *   needs nothing here. For the rest, a cost is an ESTIMATE made from a price
 *   per million tokens: copied from the provider's own model list when it
 *   publishes prices (refreshed daily), or typed in here. A model with no
 *   price shows as "Unknown" on the Usage screens: never as zero.
 * - A second currency to show beside US dollars, at a rate the admin sets.
 * - A default monthly spending limit.
 *
 * Server configuration and fleet-wide call counts only: nothing here is about
 * any one person.
 */
export function CostSettingsPanel() {
  return (
    <div className="space-y-5">
      <MoneySettings />
      <ModelPrices />
    </div>
  );
}

const card = "rounded-card border border-[var(--border)] bg-[var(--surface)] p-4";
const field =
  "rounded-input border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-xs text-[var(--text)] disabled:opacity-60";
const input = `w-full ${field}`;
const button =
  "inline-flex items-center gap-1.5 rounded-input border border-[var(--border)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] hover:bg-[var(--surface-hover)] disabled:opacity-50";

// --------------------------------------------------------------------
// Currency and the default spending limit
// --------------------------------------------------------------------
function MoneySettings() {
  const settings = useAppSettings();
  const update = useUpdateAppSettings();
  const qc = useQueryClient();
  const [currency, setCurrency] = useState("");
  const [rate, setRate] = useState("");
  const [limit, setLimit] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const s = settings.data;
    if (!s) return;
    setCurrency(s.display_currency ?? "");
    setRate(s.display_currency_rate == null ? "" : String(s.display_currency_rate));
    setLimit(
      s.default_monthly_cost_budget_micros == null ? "" : String(s.default_monthly_cost_budget_micros / 1_000_000)
    );
  }, [settings.data]);

  const save = async () => {
    setError(null);
    setSaved(false);
    const code = currency.trim().toUpperCase();
    const r = rate.trim() === "" ? null : Number(rate);
    if ((code === "") !== (r === null)) {
      setError("Enter both a currency code and a rate, or leave both empty to show US dollars only.");
      return;
    }
    if (code !== "" && (!/^[A-Z]{3}$/.test(code) || r === null || !Number.isFinite(r) || r <= 0)) {
      setError("The currency is a three-letter code (AUD, EUR…) and the rate a number above zero.");
      return;
    }
    const l = limit.trim() === "" ? null : Number(limit);
    if (l !== null && (!Number.isFinite(l) || l < 0)) {
      setError("The monthly limit is an amount in US dollars, or empty for none.");
      return;
    }
    try {
      await update.mutateAsync({
        display_currency: code === "" ? null : code,
        display_currency_rate: code === "" ? null : r,
        default_monthly_cost_budget_micros: l === null ? null : Math.round(l * 1_000_000),
      });
      qc.invalidateQueries({ queryKey: ["usage", "display"] });
      setSaved(true);
    } catch (e) {
      setError(apiErrorMessage(e, "Couldn't save."));
    }
  };

  return (
    <section className={card} aria-labelledby="cost-money-heading">
      <h3 id="cost-money-heading" className="text-sm font-semibold">
        Currency and spending limit
      </h3>
      <p className="mt-1 text-xs text-[var(--text-muted)]">
        Costs are recorded and shown in US dollars, the currency providers charge in. To also show
        an approximate figure in your own currency, enter its code and how many of it one US dollar
        buys. Promptly doesn't look the rate up: it uses the number you type until you change it.
      </p>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="block text-xs">
          <span className="mb-1 block font-medium text-[var(--text-muted)]">Second currency</span>
          <input
            className={input}
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
            placeholder="none (USD only)"
            maxLength={3}
            autoComplete="off"
          />
        </label>
        <label className="block text-xs">
          <span className="mb-1 block font-medium text-[var(--text-muted)]">1 USD equals</span>
          <input
            className={input}
            type="number"
            min={0}
            step="0.0001"
            value={rate}
            onChange={(e) => setRate(e.target.value)}
            placeholder="e.g. 1.5"
          />
        </label>
        <label className="block text-xs">
          <span className="mb-1 block font-medium text-[var(--text-muted)]">
            Monthly spending limit per person (USD)
          </span>
          <input
            className={input}
            type="number"
            min={0}
            step="0.01"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            placeholder="no limit"
          />
        </label>
      </div>
      <p className="mt-2 text-[11px] text-[var(--text-muted)]">
        The limit stops new messages once a person's recorded cost for the calendar month reaches
        it (a person's own limit, set on their account, wins). Calls whose cost is unknown can't be
        counted towards it, so price the models you use below.
      </p>
      <div className="mt-3 flex items-center gap-3">
        <button type="button" className={button} onClick={save} disabled={update.isPending || !settings.data}>
          Save
        </button>
        {saved && <span className="text-xs text-emerald-600 dark:text-emerald-400">Saved.</span>}
        {error && (
          <span role="alert" className="text-xs text-red-600 dark:text-red-400">
            {error}
          </span>
        )}
      </div>
    </section>
  );
}

// --------------------------------------------------------------------
// Model prices
// --------------------------------------------------------------------
const PRICES_KEY = ["admin", "usage", "prices"] as const;

/** What a row's "priced by" cell says. */
export function effectiveLabel(row: Pick<ModelPriceRow, "effective">): string {
  switch (row.effective) {
    case "manual":
      return "Your price";
    case "catalog":
      return "Provider's list";
    case "free":
      return "Free";
    case "reported":
      return "Reported per reply";
    default:
      return "No price: cost unknown";
  }
}

const perM = (n: number | null | undefined) => (n == null ? "" : `$${Number(n.toFixed(4))}`);

function ModelPrices() {
  const qc = useQueryClient();
  const prices = useQuery({ queryKey: PRICES_KEY, queryFn: adminApi.modelPrices, staleTime: 30_000 });
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const refresh = useMutation({
    mutationFn: adminApi.refreshModelPrices,
    onSuccess: (r) => {
      setNote(
        `Read ${r.prices} price${r.prices === 1 ? "" : "s"} from ${r.providers} provider${r.providers === 1 ? "" : "s"}` +
          (r.failed ? `; ${r.failed} didn't answer and kept the prices they had.` : ".")
      );
      qc.invalidateQueries({ queryKey: PRICES_KEY });
    },
    onError: (e) => setError(apiErrorMessage(e, "Couldn't refresh prices.")),
  });

  const rows = prices.data?.rows ?? [];
  const unknown = rows.filter((r) => r.effective === "unknown" && r.model_id !== "*");

  return (
    <section className={card} aria-labelledby="cost-prices-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="cost-prices-heading" className="text-sm font-semibold">
            Model prices
          </h3>
          <p className="mt-1 max-w-prose text-xs text-[var(--text-muted)]">
            US dollars per million tokens. Used only when a provider doesn't report the cost of a
            reply itself: the cost is then an estimate, tokens x these prices. Prices from a
            provider's own list are refreshed once a day; a price you type in wins. Take prices
            from your provider's pricing page: Promptly has none built in.
          </p>
        </div>
        <button
          type="button"
          className={button}
          onClick={() => {
            setError(null);
            setNote(null);
            refresh.mutate();
          }}
          disabled={refresh.isPending}
        >
          <RefreshCw className={cn("h-3.5 w-3.5", refresh.isPending && "animate-spin")} />
          Refresh from providers
        </button>
      </div>

      {unknown.length > 0 && (
        <p
          role="status"
          className="mt-3 rounded-input border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
        >
          {unknown.length} model{unknown.length === 1 ? " has" : "s have"} no price, so what{" "}
          {unknown.length === 1 ? "it costs" : "they cost"} is recorded as unknown. Add a price to get
          an estimate from now on (calls already recorded stay as they are).
        </p>
      )}
      {note && <p className="mt-2 text-xs text-[var(--text-muted)]">{note}</p>}
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      {prices.data?.catalog_oldest && (
        <p className="mt-2 text-[11px] text-[var(--text-muted)]">
          Oldest provider-list price shown was read on{" "}
          {new Date(prices.data.catalog_oldest).toLocaleDateString()}.
        </p>
      )}

      <div className="mt-3 overflow-x-auto">
        {prices.isLoading ? (
          <p className="py-6 text-center text-xs text-[var(--text-muted)]">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="py-6 text-center text-xs text-[var(--text-muted)]">
            No models to price yet. Models appear here once they've been used.
          </p>
        ) : (
          <table className="w-full min-w-[640px] text-xs">
            <thead className="text-left text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
              <tr>
                <th className="px-2 py-1.5 font-semibold">Model</th>
                <th className="px-2 py-1.5 font-semibold">Priced by</th>
                <th className="px-2 py-1.5 text-right font-semibold" title="Calls in the last 30 days, server-wide">
                  Calls (30d)
                </th>
                <th className="px-2 py-1.5 font-semibold">Provider's list (in / out)</th>
                <th className="px-2 py-1.5 font-semibold">Your price: input, output, cached input</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <PriceRow
                  key={`${row.provider_id}:${row.model_id}`}
                  row={row}
                  onChanged={() => qc.invalidateQueries({ queryKey: PRICES_KEY })}
                  onError={setError}
                />
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

function PriceRow({
  row,
  onChanged,
  onError,
}: {
  row: ModelPriceRow;
  onChanged: () => void;
  onError: (m: string | null) => void;
}) {
  const [inp, setInp] = useState(row.manual ? String(row.manual.input_usd_per_mtok) : "");
  const [out, setOut] = useState(row.manual ? String(row.manual.output_usd_per_mtok) : "");
  const [cached, setCached] = useState(
    row.manual?.cached_input_usd_per_mtok != null ? String(row.manual.cached_input_usd_per_mtok) : ""
  );
  const [busy, setBusy] = useState(false);

  const save = async () => {
    onError(null);
    const i = Number(inp);
    const o = Number(out);
    const c = cached.trim() === "" ? null : Number(cached);
    if (inp.trim() === "" || out.trim() === "" || ![i, o].every((n) => Number.isFinite(n) && n >= 0)) {
      onError("Enter an input and an output price (0 for a free model).");
      return;
    }
    if (c !== null && (!Number.isFinite(c) || c < 0)) {
      onError("The cached-input price is a number, or empty.");
      return;
    }
    setBusy(true);
    try {
      await adminApi.setModelPrice({
        provider_id: row.provider_id,
        model_id: row.model_id,
        input_usd_per_mtok: i,
        output_usd_per_mtok: o,
        cached_input_usd_per_mtok: c,
      });
      onChanged();
    } catch (e) {
      onError(apiErrorMessage(e, "Couldn't save that price."));
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    onError(null);
    setBusy(true);
    try {
      await adminApi.clearModelPrice(row.provider_id, row.model_id);
      setInp("");
      setOut("");
      setCached("");
      onChanged();
    } catch (e) {
      onError(apiErrorMessage(e, "Couldn't remove that price."));
    } finally {
      setBusy(false);
    }
  };

  const name = row.model_id === "*" ? "Every model of this provider" : (row.display_name ?? row.model_id);
  const small = `w-24 ${field}`;
  return (
    <tr className="border-t border-[var(--border)] align-middle first:border-t-0">
      <td className="px-2 py-1.5">
        <div className="max-w-[26ch] truncate text-[var(--text)]" title={row.model_id}>
          {name}
        </div>
        <div className="text-[10px] text-[var(--text-muted)]">{row.provider_name}</div>
      </td>
      <td
        className={cn(
          "px-2 py-1.5",
          row.effective === "unknown" ? "font-medium text-amber-700 dark:text-amber-400" : "text-[var(--text-muted)]"
        )}
      >
        {effectiveLabel(row)}
      </td>
      <td className="px-2 py-1.5 text-right tabular-nums text-[var(--text-muted)]">
        {row.recent_calls.toLocaleString()}
        {row.recent_unknown_calls > 0 && (
          <span className="ml-1 text-amber-700 dark:text-amber-400" title="Calls recorded with an unknown cost">
            ({row.recent_unknown_calls.toLocaleString()} unknown)
          </span>
        )}
      </td>
      <td className="px-2 py-1.5 tabular-nums text-[var(--text-muted)]">
        {row.catalog ? (
          <span title={row.catalog.as_of ? `As of ${new Date(row.catalog.as_of).toLocaleDateString()}` : undefined}>
            {perM(row.catalog.input_usd_per_mtok)} / {perM(row.catalog.output_usd_per_mtok)}
          </span>
        ) : (
          "none"
        )}
      </td>
      <td className="px-2 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            className={small}
            type="number"
            min={0}
            step="0.01"
            value={inp}
            onChange={(e) => setInp(e.target.value)}
            aria-label={`Input price for ${name}, US dollars per million tokens`}
            placeholder="input"
            disabled={busy}
          />
          <input
            className={small}
            type="number"
            min={0}
            step="0.01"
            value={out}
            onChange={(e) => setOut(e.target.value)}
            aria-label={`Output price for ${name}, US dollars per million tokens`}
            placeholder="output"
            disabled={busy}
          />
          <input
            className={small}
            type="number"
            min={0}
            step="0.01"
            value={cached}
            onChange={(e) => setCached(e.target.value)}
            aria-label={`Cached input price for ${name}, US dollars per million tokens`}
            placeholder="cached"
            disabled={busy}
          />
          <button type="button" className={button} onClick={save} disabled={busy}>
            Save
          </button>
          {row.manual && (
            <button type="button" className={button} onClick={clear} disabled={busy}>
              Remove
            </button>
          )}
        </div>
      </td>
    </tr>
  );
}
