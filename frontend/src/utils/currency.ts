/**
 * Money helpers for AI costs.
 *
 * Every provider prices in US dollars, and USD is what the server stores
 * and what every screen shows. There used to be a hard-coded AUD rate here
 * (1.55) and everything was printed in AUD; a made-up rate isn't honest,
 * so it is gone. An admin can set a second currency and a rate in
 * Admin > App settings: screens then add a clearly approximate figure
 * beside the USD one ("≈ AUD 1.91"). Nothing looks a rate up online.
 */

/** The admin-set second currency: one US dollar buys ``rate`` of it.
 *  Both null = show USD only. */
export interface CostDisplay {
  currency: string | null;
  rate: number | null;
  /** When per-call cost recording started on this server. */
  ledger_since?: string | null;
}

function digits(abs: number): number {
  // Per-message costs are usually fractions of a cent: two decimals
  // would print "$0.00" for almost every row.
  if (abs < 0.01) return 4;
  if (abs < 1) return 3;
  return 2;
}

/** A USD figure: "$0.0012", "$0.123", "$12.34". */
export function formatUsd(usd: number | null | undefined): string {
  const n = typeof usd === "number" && Number.isFinite(usd) ? usd : 0;
  if (n === 0) return "$0.00";
  return `$${n.toFixed(digits(Math.abs(n)))}`;
}

/** The same amount in the admin's second currency, marked approximate,
 *  or null when none is set: "≈ AUD 1.91". */
export function formatApprox(
  usd: number | null | undefined,
  display: CostDisplay | null | undefined
): string | null {
  if (!display?.currency || !display.rate || display.rate <= 0) return null;
  const n = typeof usd === "number" && Number.isFinite(usd) ? usd : 0;
  const v = n * display.rate;
  return `≈ ${display.currency} ${v === 0 ? "0.00" : v.toFixed(digits(Math.abs(v)))}`;
}

/** One line saying where the second figure comes from. */
export function rateNote(display: CostDisplay | null | undefined): string | null {
  if (!display?.currency || !display.rate || display.rate <= 0) return null;
  return `1 USD = ${display.rate} ${display.currency}, a rate set by your admin, not a live one.`;
}
