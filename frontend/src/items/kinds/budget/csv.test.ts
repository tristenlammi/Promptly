import { describe, expect, it } from "vitest";

import { csvOf, guess, parseCsv, readRows, sure } from "./csv";
import { normalizeData } from "./normalize";
import type { BudgetData, Category } from "./types";

const read = (text: string) => {
  const rows = parseCsv(text);
  const g = guess(rows);
  const got = readRows(g.header ? rows.slice(1) : rows, g.map, g.fmt, false);
  return { ...got, sure: sure(g.map, got) };
};

describe("a bank statement", () => {
  it("reads one without a first line of names", () => {
    const r = read('22/12/2026,"-14.50","CORNER CAFE, WEST END","+1,204.10"\n21/12/2026,"+2,400.00","SALARY","+1,218.60"\n');
    expect(r.sure).toBe(true);
    expect(r.ok).toEqual([
      { date: "2026-12-22", amount: -14.5, description: "CORNER CAFE, WEST END" },
      { date: "2026-12-21", amount: 2400, description: "SALARY" },
    ]);
  });
  it("reads money out and money in from their own columns", () => {
    const r = read("Date,Narrative,Debit Amount,Credit Amount,Balance\n03/12/2026,ALDI,61.20,,900\n04/12/2026,PAY,,1850.00,2750\n");
    expect(r.sure).toBe(true);
    expect(r.ok.map((x) => x.amount)).toEqual([-61.2, 1850]);
  });
  it("knows a month that comes first", () => {
    expect(read("Date,Amount,Description\n12/24/2026,-5,Coffee\n12/01/2026,-6,Coffee\n").ok.map((x) => x.date)).toEqual(["2026-12-24", "2026-12-01"]);
  });
  it("asks when it can't tell", () => {
    expect(read("a,b\nhello,there\nmore,words\n").sure).toBe(false);
  });
});

it("a spreadsheet of everything can't run anything", () => {
  const data = normalizeData({ transactions: [{ id: "a", date: "2026-12-29", amount_cents: -1450, payee: "=HYPERLINK(1)", category_id: "fun", notes: 'a "b", c' }], accounts: [] } as unknown as BudgetData);
  const out = csvOf(data, new Map([["fun", { id: "fun", name: "Fun" } as Category]]));
  expect(out.split("\r\n")[1]).toBe(`2026-12-29,-14.50,'=HYPERLINK(1),Fun,,"a ""b"", c",`);
});
