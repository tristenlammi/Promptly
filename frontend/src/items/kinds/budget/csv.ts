import { parseMoney } from "./logic";
import type { BudgetData, Category } from "./types";

/*
 * A bank statement as a file (CommBank, NAB, ANZ, Westpac, ING, Macquarie, a
 * spreadsheet of your own): read here in the browser, and which column is
 * what worked out from its words and what's in it.
 */

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  const src = text.replace(/^\uFEFF/, "");
  const delim = (() => {
    const first = src.split(/\r?\n/, 1)[0] ?? "";
    const c = (ch: string) => first.split(ch).length;
    return c(";") > c(",") && c(";") > c("\t") ? ";" : c("\t") > c(",") ? "\t" : ",";
  })();
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows.map((r) => r.map((x) => x.trim()));
}

export type DateFmt = "dmy" | "ymd" | "mdy";

export function parseDate(s: string, fmt: DateFmt): string | null {
  const t = s.trim().split(/[ T]/)[0];
  let m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return fmt === "mdy" ? iso(y, +m[1], +m[2]) : iso(y, +m[2], +m[1]);
  }
  m = t.match(/^(\d{1,2})[ -]([A-Za-z]{3,9})[ -](\d{2,4})$/);
  if (m) {
    const mi = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[2].slice(0, 3).toLowerCase());
    if (mi >= 0) return iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], mi + 1, +m[1]);
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : iso(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

function iso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export interface Mapping {
  date: number;
  amount: number;
  debit: number;
  credit: number;
  description: number;
  payee: number;
  category: number;
}

export function guess(rows: string[][]): { header: boolean; map: Mapping; fmt: DateFmt } {
  const first = rows[0] ?? [];
  const looksDate = (s: string) => /^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}/.test(s) || /^\d{1,2}[ -][A-Za-z]{3}/.test(s);
  const header = !first.some(looksDate);
  const map: Mapping = { date: -1, amount: -1, debit: -1, credit: -1, description: -1, payee: -1, category: -1 };
  const body = header ? rows.slice(1, 40) : rows.slice(0, 40);
  if (header) {
    first.forEach((h, i) => {
      const x = h.toLowerCase();
      if (map.date < 0 && /date/.test(x) && !/process|value date/.test(x)) map.date = i;
      else if (map.debit < 0 && /debit|withdraw|money out|paid out/.test(x)) map.debit = i;
      else if (map.credit < 0 && /credit|deposit|money in|paid in/.test(x)) map.credit = i;
      else if (map.amount < 0 && /amount|value|aud/.test(x) && !/balance/.test(x)) map.amount = i;
      else if (map.payee < 0 && /payee|merchant|counterparty/.test(x)) map.payee = i;
      else if (map.category < 0 && /categ/.test(x)) map.category = i;
      else if (map.description < 0 && /desc|narrat|detail|memo|particular|transaction|reference/.test(x)) map.description = i;
    });
  }
  const cols = Math.max(...body.map((r) => r.length), first.length);
  if (map.date < 0) for (let i = 0; i < cols && map.date < 0; i++) if (body.filter((r) => looksDate(r[i] ?? "")).length > body.length * 0.7) map.date = i;
  if (map.amount < 0 && map.debit < 0) {
    for (let i = 0; i < cols && map.amount < 0; i++) {
      if (i === map.date) continue;
      const nums = body.filter((r) => Number.isFinite(parseMoney(r[i] ?? "")));
      if (nums.length > body.length * 0.8 && body.some((r) => (r[i] ?? "").includes("-"))) map.amount = i;
    }
    if (map.amount < 0) for (let i = 0; i < cols && map.amount < 0; i++) if (i !== map.date && body.every((r) => Number.isFinite(parseMoney(r[i] ?? "")))) map.amount = i;
  }
  if (map.description < 0) {
    let best = -1;
    let len = 0;
    for (let i = 0; i < cols; i++) {
      if ([map.date, map.amount, map.debit, map.credit].includes(i)) continue;
      const l = body.reduce((n, r) => n + (Number.isFinite(parseMoney(r[i] ?? "")) ? 0 : (r[i] ?? "").length), 0);
      if (l > len) {
        len = l;
        best = i;
      }
    }
    map.description = best;
  }
  // Date order: any first part > 12 means day-first; any second part > 12 means month-first.
  let fmt: DateFmt = "dmy";
  for (const r of body) {
    const m = (r[map.date] ?? "").match(/^(\d{1,2})[-/.](\d{1,2})[-/.]/);
    if (m && +m[2] > 12) fmt = "mdy";
    if (m && +m[1] > 12) {
      fmt = "dmy";
      break;
    }
  }
  if (body.some((r) => /^\d{4}/.test(r[map.date] ?? ""))) fmt = "ymd";
  return { header, map, fmt };
}

export interface StatementRow {
  date: string;
  amount: number;
  description: string;
  payee?: string;
  category?: string;
}

/** The rows as purchases; ``bad`` couldn't be read. */
export function readRows(body: string[][], map: Mapping, fmt: DateFmt, flip: boolean): { ok: StatementRow[]; bad: number } {
  const ok: StatementRow[] = [];
  let bad = 0;
  for (const r of body) {
    const date = parseDate(r[map.date] ?? "", fmt);
    let cents = NaN;
    if (map.amount >= 0) cents = parseMoney(r[map.amount] ?? "");
    else {
      const out = map.debit >= 0 ? parseMoney(r[map.debit] ?? "") : NaN;
      const inn = map.credit >= 0 ? parseMoney(r[map.credit] ?? "") : NaN;
      if (Number.isFinite(out) && out !== 0) cents = -Math.abs(out);
      else if (Number.isFinite(inn) && inn !== 0) cents = Math.abs(inn);
      else if (Number.isFinite(out) || Number.isFinite(inn)) cents = 0;
    }
    if (!date || !Number.isFinite(cents)) {
      bad++;
      continue;
    }
    if (cents === 0) continue;
    ok.push({
      date,
      amount: (flip ? -cents : cents) / 100,
      description: (r[map.description] ?? "").slice(0, 300),
      ...(map.payee >= 0 && r[map.payee] ? { payee: r[map.payee].slice(0, 120) } : {}),
      ...(map.category >= 0 && r[map.category] ? { category: r[map.category].slice(0, 60) } : {}),
    });
  }
  return { ok, bad };
}

/** It could tell: a day, an amount and some words, and nearly every row reads. */
export const sure = (map: Mapping, got: { ok: unknown[]; bad: number }) => map.date >= 0 && (map.amount >= 0 || map.debit >= 0 || map.credit >= 0) && map.description >= 0 && got.ok.length > 0 && got.bad <= Math.max(2, got.ok.length * 0.1);

/** All purchases as a file for a spreadsheet, dollars with a minus for what
 *  went out. A name that a spreadsheet would take for a sum gets a quote. */
export function csvOf(data: BudgetData, cats: Map<string, Category>): string {
  const accounts = new Map(data.accounts.map((a) => [a.id, a.name]));
  const cell = (s: string) => {
    const x = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[",\r\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x;
  };
  const rows = data.transactions.map((t) =>
    [t.date, (t.amount_cents / 100).toFixed(2), cell(t.payee), cell(t.transfer ? "Between accounts" : t.splits.length ? t.splits.map((s) => cats.get(s.category_id ?? "")?.name ?? "").join(" / ") : (cats.get(t.category_id ?? "")?.name ?? "")), cell(accounts.get(t.account_id ?? "") ?? ""), cell(t.notes), cell(t.description)].join(","),
  );
  return `\uFEFF${["Day,Amount,Shop,Kind,Account,Note,Bank text", ...rows].join("\r\n")}\r\n`;
}
