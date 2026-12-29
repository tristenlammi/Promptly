import { describe, expect, it } from "vitest";

import type { ThreadRow } from "./api";
import { daysAgo, hintWords, laterChoices, sendChoices, whenWords } from "./later";
import { isQuestion, marked } from "./search";
import { inboxSections, nextAfter } from "./sections";
import { swipeAct, swipeWay } from "./swipe";

const row = (key: string, at = "2026-12-30T10:00:00Z") => ({ account_id: "a", key, at, unread: 0 }) as ThreadRow;
const keys = (rows: ThreadRow[]) => rows.map((r) => r.key);

describe("the inbox in its parts", () => {
  const page = { threads: [row("e1", "2026-12-30T09:00:00Z"), row("read", "2026-12-30T09:30:00Z")], next: null, waiting: [row("w")], fresh: [row("n", "2026-12-30T08:00:00Z")], folded: [] };

  it("keeps an email you've just read where it was", () => {
    const got = inboxSections([page], new Set(["a/read", "a/n"]), new Set());
    expect(keys(got.fresh)).toEqual(["read", "n"]);
    expect(keys(got.earlier)).toEqual(["e1"]);
  });
  it("moves it down when you come again", () => {
    expect(keys(inboxSections([page], new Set(), new Set()).earlier)).toEqual(["e1", "read"]);
  });
  it("shows none twice, and none that's on its way out", () => {
    const got = inboxSections([page, { threads: [row("e1"), row("e2")], next: null }], new Set(), new Set(["a/w"]));
    expect(keys(got.waiting)).toEqual([]);
    expect(keys(got.earlier)).toEqual(["e1", "read", "e2"]);
  });
});

describe("after Done", () => {
  const order = ["w1", "w2", "n1", "e1"].map((k) => row(k));
  const asking = new Set(["a/w1", "a/w2", "a/n1"]);
  const next = (open: string, leaving = [open]) => nextAfter(order, asking, new Set(leaving.map((k) => `a/${k}`)), `a/${open}`)?.key ?? null;
  it("goes to the next one that asks for something", () => {
    expect(next("w1")).toBe("w2");
    expect(next("n1")).toBe("w2");
  });
  it("else to the next one down, and to nothing at the end", () => {
    expect(nextAfter([row("x"), row("y")], new Set(), new Set(["a/x"]), "a/x")?.key).toBe("y");
    expect(next("w1", ["w1", "w2", "n1", "e1"])).toBeNull();
  });
});

describe("times to pick", () => {
  const wednesday = new Date(2026, 11, 30, 10, 15);
  it("offers this evening while it's ahead, tomorrow, and Monday", () => {
    expect(laterChoices(wednesday).map((c) => [c.label, hintWords(c.when, wednesday)])).toEqual([["This evening", "6 pm"], ["Tomorrow morning", "Thu 8 am"], ["Monday", "4 Jan, 8 am"]]);
    expect(laterChoices(new Date(2026, 11, 30, 19))[0].label).toBe("Tomorrow morning");
  });
  it("doesn't offer tomorrow twice on a Sunday", () => {
    const sunday = new Date(2027, 0, 3, 10);
    expect(laterChoices(sunday).map((c) => c.label)).toEqual(["This evening", "Tomorrow morning", "Saturday"]);
    expect(sendChoices(sunday).map((c) => c.label)).toEqual(["This evening", "Tomorrow morning"]);
  });
  it("says when in words", () => {
    expect(whenWords(new Date(2026, 11, 31, 8), wednesday)).toBe("tomorrow at 8 am");
    expect(whenWords(new Date(2027, 0, 4, 8, 30), wednesday)).toBe("on Monday at 8:30 am");
    expect(whenWords(new Date(2027, 0, 14, 12), wednesday)).toBe("on 14 Jan at 12 pm");
  });
  it("says how long you've waited", () => {
    expect(daysAgo(new Date(2026, 11, 24, 23).toISOString(), wednesday)).toBe("6 days ago");
  });
});

describe("one box to search or ask", () => {
  it("tells a question from words to look for", () => {
    for (const q of ["When does our ferry leave", "bills due?", "who is waiting for me"]) expect(isQuestion(q)).toBe(true);
    for (const q of ["ferry", "is it", "Will Smith", "invoice 204"]) expect(isQuestion(q)).toBe(false);
  });
  it("marks the start of words, however far you've typed", () => {
    expect(marked("Your invoice, reinvoiced", "invo").filter((p) => p.hit).map((p) => p.text)).toEqual(["invo"]);
    expect(marked("Your invoice", "").map((p) => p.text)).toEqual(["Your invoice"]);
    expect(marked("a (b) c", "(b)").map((p) => p.text).join("")).toBe("a (b) c");
  });
});

describe("a swipe", () => {
  it("does what the finger is far enough for", () => {
    expect(swipeAct(-60, 390, "later")).toEqual({ act: "later", hot: false });
    expect(swipeAct(-140, 390, "later")).toEqual({ act: "later", hot: true });
    expect(swipeAct(-260, 390, "later")).toEqual({ act: "delete", hot: true });
    expect(swipeAct(140, 390, "delete")).toEqual({ act: "done", hot: true });
  });
  it("lets the list scroll", () => {
    expect(swipeWay(4, 20)).toBe("scroll");
    expect(swipeWay(-16, 5)).toBe("side");
    expect(swipeWay(6, 6)).toBeNull();
  });
});
