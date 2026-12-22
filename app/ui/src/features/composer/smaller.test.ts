import { describe, expect, it } from "vitest";
import { fit, LONGEST_SIDE, smaller } from "./smaller";

describe("a picture made smaller", () => {
  it("keeps its shape and is never grown", () => {
    expect(fit(4032, 3024)).toEqual({ width: LONGEST_SIDE, height: 1536 });
    expect(fit(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fit(10000, 1)).toEqual({ width: LONGEST_SIDE, height: 1 });
  });

  it("goes as it is when it is small, moves, or cannot be drawn", async () => {
    const small = new File(["x"], "a.png", { type: "image/png" });
    const moving = new File([new Uint8Array(2_000_000)], "a.gif", { type: "image/gif" });
    const unknown = new File([new Uint8Array(2_000_000)], "a.jpg", { type: "image/jpeg" });
    expect(await smaller(small)).toBe(small);
    expect(await smaller(moving)).toBe(moving);
    // There is no canvas in this test's browser.
    expect(await smaller(unknown)).toBe(unknown);
  });
});
