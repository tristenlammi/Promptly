import { describe, expect, it } from "vitest";
import { mergePatch, mergePatches } from "./mergePatch";

describe("patches waiting to be sent, put together", () => {
  it("keeps a removal, so that it still reaches the engine", () => {
    // Collapse a project, then open it again before the first patch has gone.
    const waiting = mergePatches({ sidebar: { collapsed: { p1: true } } }, { sidebar: { collapsed: { p1: null } } });
    expect(waiting).toEqual({ sidebar: { collapsed: { p1: null } } });
    // And after the first has gone: nothing waits, and the removal alone must survive.
    expect(mergePatches({}, { sidebar: { collapsed: { p1: null } } })).toEqual({ sidebar: { collapsed: { p1: null } } });
  });

  it("does what sending one and then the other would", () => {
    const start = { layout: { sidebar: 240 }, sidebar: { collapsed: { p1: true, p2: true } } };
    const a = { sidebar: { collapsed: { p1: null } }, layout: { sidebar: 260 } };
    const b = { sidebar: { collapsed: { p3: true } } };
    expect(mergePatch(start, mergePatches(a, b))).toEqual(mergePatch(mergePatch(start, a), b));
  });
});
