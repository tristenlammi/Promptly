import { describe, expect, it } from "vitest";

import { applyPatch, diff, keepOps, replayPatch } from "./jsonpatch";

type Doc = { list: { id: string; n?: number }[]; log: { day: string; v: number }[]; name?: string };
const doc = (ids: string[], more: Partial<Doc> = {}): Doc => ({ list: ids.map((id) => ({ id })), log: [], ...more });
const kept = (a: Doc, b: Doc) => keepOps(a, diff(a, b));

describe("changes kept on the device, played back later", () => {
  const cases: [string, Doc, Doc][] = [
    ["one added", doc(["a"]), doc(["a", "b"])],
    ["one added in front", doc(["a"]), doc(["b", "a"])],
    ["one taken out", doc(["a", "b", "c"]), doc(["a", "c"])],
    ["one taken out and another changed", doc(["a", "b", "c"]), { ...doc(["b"]), list: [{ id: "b" }, { id: "c", n: 2 }] }],
    ["a log line without an id", doc([]), doc([], { log: [{ day: "2026-06-01", v: 1 }] })],
    ["a field", doc(["a"]), doc(["a"], { name: "x" })],
  ];
  it.each(cases)("%s: does nothing when it had landed", (_, a, b) => {
    const got = replayPatch(b, kept(a, b));
    expect(got).toEqual(b);
    expect(got).not.toBe(b); // the caller empties the one it gave
  });
  it.each(cases)("%s: is made when it hadn't", (_, a, b) => {
    expect(applyPatch(a, kept(a, b))).toEqual(b);
    expect(replayPatch(a, kept(a, b))).toEqual(b);
  });
  it("landed, and somebody changed more since", () => {
    const ops = kept(doc(["a", "b"]), doc(["a", "b", "c"]));
    expect(replayPatch({ ...doc(["a", "b"]), list: [{ id: "a" }, { id: "b" }, { id: "c", n: 5 }, { id: "d" }] }, ops).list.map((x) => x.id)).toEqual(["a", "b", "c", "d"]);
  });
  it("takes out the one it meant, wherever it is now", () => {
    const ops = kept(doc(["a", "b"]), doc(["b"]));
    expect(replayPatch(doc(["x", "a", "b"]), ops)).toEqual(doc(["x", "b"]));
  });
});
