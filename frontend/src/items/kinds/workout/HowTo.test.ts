import { describe, expect, it } from "vitest";

import { tipsOf } from "./HowTo";
import type { Exercise, Settings } from "./types";

const squat = { name: "Back squat", tips: ["Take a big breath.", "Whole foot on the floor."], notes: "" } as unknown as Exercise;
const own = { name: "Sled", notes: "Low handles, short steps." } as unknown as Exercise;

describe("exercise tips", () => {
  it("are off until they're turned on", () => {
    expect(tipsOf(squat, {} as Settings)).toEqual([]);
    expect(tipsOf(squat, { show_tips: false } as Settings)).toEqual([]);
    expect(tipsOf(squat, { show_tips: true } as Settings)).toHaveLength(2);
  });
  it("never hide what you wrote yourself about your own exercise", () => {
    expect(tipsOf(own, {} as Settings)).toEqual(["Low handles, short steps."]);
  });
});
