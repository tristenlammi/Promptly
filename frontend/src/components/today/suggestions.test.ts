import { describe, expect, it } from "vitest";

import type { Suggestion } from "@/api/today";

import { because } from "./Suggestions";

const base: Suggestion = {
  id: "1", kind: "event", about: "mail", title: "Dinner", day: "2026-12-29", end: "2026-12-29",
  time: "", end_time: "", place: "", note: "", url: "/mail", from: "Kate",
};

describe("why something is suggested", () => {
  it("says the day, and which email it is from", () => {
    expect(because(base, "2026-12-28")).toBe("Tomorrow \u00b7 from Kate's email");
    expect(because({ ...base, end: "2026-12-31" }, "2026-12-28")).toBe("Tomorrow \u00b7 2 nights \u00b7 from Kate's email");
    expect(because({ ...base, from: "" }, "2026-12-28")).toContain("from an email");
  });

  it("says when a task is due, and what it costs", () => {
    expect(because({ ...base, kind: "task", day: "2026-12-28", note: "$80.10", from: "Origin" }, "2026-12-28")).toBe("Due today \u00b7 $80.10 \u00b7 from Origin's email");
  });

  it("knows a birthday isn't an email", () => {
    expect(because({ ...base, kind: "task", about: "birthday", from: "Sam" }, "2026-12-28")).toBe("Due tomorrow \u00b7 for Sam's birthday");
  });
});
