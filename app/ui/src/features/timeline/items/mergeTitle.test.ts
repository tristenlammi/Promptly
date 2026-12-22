import { describe, expect, it } from "vitest";
import { mergeTitle } from "./Tool";

describe("the merge tool's row", () => {
  it("says how the merge ended", () => {
    expect(mergeTitle("", true)).toBe("Bringing a helper's work in");
    expect(mergeTitle('Merged the branch "gem-x" of helper "gem" into your folder.', false)).toBe("Brought a helper's work in");
    expect(mergeTitle("Nothing to merge: your folder already has everything.", false)).toBe("Nothing to bring in from the helper");
    expect(mergeTitle("[conflicts] The merge stopped:\n- a.txt\n- b.txt\nThe merge is open.", false)).toBe("Merge stopped: 2 files changed on both sides");
    expect(mergeTitle("The merge was given up. Your folder is as it was before it.", false)).toBe("Gave up the merge");
    expect(mergeTitle("The branch could not be merged, and nothing was changed: x", false)).toBe("Could not bring the helper's work in");
  });
});
