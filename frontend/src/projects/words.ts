import type { Computer, Project } from "@/api/projects";

/** The most a budget can be: the server's own limit ($100,000), a guard
 *  against a slipped decimal point rather than a limit anyone should meet. */
export const MAX_BUDGET_DOLLARS = 100_000;

/** What someone typed as a dollar amount, in millionths of a dollar. null
 *  if it isn't an amount above zero (so a project can't be made without a
 *  budget). ``$``, spaces and thousands commas are fine; more than two
 *  decimal places is not money. */
export function dollarsToMicros(typed: string): number | null {
  const clean = typed.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const [whole, cents = ""] = clean.split(".");
  const micros = Number(whole) * 1_000_000 + Number(cents.padEnd(2, "0")) * 10_000;
  if (!Number.isSafeInteger(micros) || micros <= 0 || micros > MAX_BUDGET_DOLLARS * 1_000_000) return null;
  return micros;
}

/** "$5.00", "$1,250.00". Spend below a cent still shows as something. */
export function money(micros: number): string {
  if (micros > 0 && micros < 10_000) return "under $0.01";
  return (micros / 1_000_000).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** "$1.50 of $5.00 used". */
export function spendLine(p: Pick<Project, "spent_micros" | "budget_micros">): string {
  return `${p.spent_micros > 0 ? money(p.spent_micros) : "$0.00"} of ${money(p.budget_micros)} used`;
}

/** How full the budget bar is, 0 to 100. */
export function spendPercent(p: Pick<Project, "spent_micros" | "budget_micros">): number {
  if (p.budget_micros <= 0) return 100;
  return Math.max(0, Math.min(100, Math.round((p.spent_micros / p.budget_micros) * 100)));
}

const CODE_LETTERS = /[^A-Za-z0-9]/g;

/** The code as the computer shows it (``ABCD-EFGH``) from however it was typed. */
export function tidyCode(typed: string): string {
  const raw = typed.replace(CODE_LETTERS, "").toUpperCase().slice(0, 8);
  return raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
}

export function codeIsWhole(typed: string): boolean {
  return typed.replace(CODE_LETTERS, "").length === 8;
}

export function platformName(platform: string): string {
  return ({ windows: "Windows", macos: "Mac", linux: "Linux" } as Record<string, string>)[platform] ?? "Computer";
}

/** Where a project's computer stands, in a few words. */
export function computerLine(c: Computer | null): string {
  if (!c) return "Its computer was removed";
  return c.online ? `${c.name} · connected` : `${c.name} · not connected`;
}

/** A project name to start from: the folder's own name, tidied. */
export function nameFromFolder(folder: string): string {
  const words = folder.replace(/[-_.]+/g, " ").replace(/\s+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}
