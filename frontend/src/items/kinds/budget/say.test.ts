import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { isQuestion, kindOf, readLine } from "./say";

// The server's reader answers to the same file (backend/tests/test_budget_say.py).
const cases = JSON.parse(readFileSync("../backend/tests/data/budget_say.json", "utf8")) as { today: string; lines: [string, string, number, string, string | null][]; not_a_purchase: string[] };

describe("one line into a purchase", () => {
  it.each(cases.lines)("%s", (text, name, amount_cents, date, kind) => {
    expect(readLine(text, cases.today)).toEqual({ name, amount_cents, date, kind });
  });

  it.each(cases.not_a_purchase)("not a purchase: %s", (text) => {
    expect(readLine(text, cases.today)).toBeNull();
  });

  it("goes by what they chose before, and never by a kind the budget doesn't have", () => {
    expect(readLine("shell 80", cases.today, new Map([["shell", "home"]]))?.kind).toBe("home");
    expect(readLine("petrol 60", cases.today, undefined, new Set(["fuel"]))?.kind).toBeNull();
  });

  it("knows a question", () => {
    expect(isQuestion("Can we afford tyres at 480")).toBe(true);
    expect(isQuestion("canned tomatoes 3")).toBe(false);
    expect(kindOf("café")).toBe("eating_out");
  });
});
