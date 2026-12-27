import { describe, expect, it } from "vitest";

import { understandingProgress, type UnderstandingStage } from "@/api/photos";

const stage = (s: Partial<UnderstandingStage>): UnderstandingStage => ({
  stage: "x", label: "X", done: 0, total: 0, failed: 0, ...s,
});

describe("understandingProgress", () => {
  it("leaves out a paused stage", () => {
    const got = understandingProgress([
      stage({ done: 98, failed: 2, total: 100 }),
      stage({ done: 10, total: 500, waiting: "This month's limit is reached", paused: true }),
    ]);
    expect(got).toEqual({ progress: 1, waiting: undefined });
  });

  it("says what it waits for only when nothing else is under way", () => {
    const held = stage({ done: 50, total: 100, waiting: "Getting the models ready" });
    expect(understandingProgress([stage({ done: 100, total: 100 }), held])).toEqual({
      progress: 0.75, waiting: "Getting the models ready",
    });
    expect(understandingProgress([stage({ done: 1, total: 100 }), held])?.waiting).toBeUndefined();
  });

  it("is nothing without photos", () => {
    expect(understandingProgress([])).toBeNull();
  });
});
