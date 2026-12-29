import { describe, expect, it } from "vitest";

import { pull, sideways } from "./gestures";

describe("swipe to answer", () => {
  it("the message holds back, and never goes further than a thumb", () => {
    expect(pull(40)).toBeCloseTo(28);
    expect(pull(500)).toBe(76);
    expect(pull(-30)).toBe(0);
  });
  it("is told from scrolling, and only to the right", () => {
    expect(sideways(20, 4)).toBe(true);
    expect(sideways(20, 18)).toBe(false);
    expect(sideways(-20, 0)).toBe(false);
    expect(sideways(6, 0)).toBe(false);
  });
});
