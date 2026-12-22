import { describe, expect, it } from "vitest";
import { buildParts, findTrigger, liveMentions, partsToText, removeMentionFromText, replaceTrigger, type Attachment } from "./parts";

const m = (path: string) => ({ path, isDir: false });

describe("buildParts", () => {
  it("sends plain text trimmed", () => {
    expect(buildParts("  hello there \n", [])).toEqual([{ type: "text", text: "hello there" }]);
  });

  it("splits text around mentions, in order", () => {
    expect(buildParts("fix @src/a.ts and @src/b.ts, please", [m("src/a.ts"), m("src/b.ts")])).toEqual([
      { type: "text", text: "fix " },
      { type: "mention", path: "src/a.ts" },
      { type: "text", text: " and " },
      { type: "mention", path: "src/b.ts" },
      { type: "text", text: ", please" },
    ]);
  });

  it("drops mentions whose token was edited away and keeps the longest match", () => {
    const parts = buildParts("@src/a.tsx only", [m("src/a.ts"), m("src/a.tsx")]);
    expect(parts).toEqual([
      { type: "mention", path: "src/a.tsx" },
      { type: "text", text: " only" },
    ]);
    expect(liveMentions("see @src/a.tsx", [m("src/a.ts")])).toEqual([]);
  });

  it("adds pictures that finished saving, not the others", () => {
    const a = (id: string, status: Attachment["status"], path?: string): Attachment => ({
      id,
      name: id,
      mime: "image/png",
      size: 1,
      status,
      progress: 1,
      ...(path ? { path } : {}),
    });
    expect(buildParts("look", [], [a("1", "ready", "/data/1.png"), a("2", "uploading"), a("3", "error")])).toEqual([
      { type: "text", text: "look" },
      { type: "image", path: "/data/1.png", mime: "image/png" },
    ]);
    const doc = { ...a("4", "ready", "/data/4-spec.pdf"), name: "spec.pdf", mime: "application/pdf" };
    expect(buildParts("read", [], [doc])).toEqual([
      { type: "text", text: "read" },
      { type: "file", path: "/data/4-spec.pdf", name: "spec.pdf" },
    ]);
    expect(buildParts("   ", [])).toEqual([]);
  });

  it("round-trips through partsToText", () => {
    const parts = buildParts("fix @a.ts now", [m("a.ts")]);
    expect(partsToText(parts)).toEqual({ text: "fix @a.ts now", mentions: [m("a.ts")] });
  });
});

describe("triggers", () => {
  it("finds an @ word at the caret and a leading slash", () => {
    expect(findTrigger("look at @inv", 12)).toEqual({ kind: "mention", query: "inv", start: 8, end: 12 });
    expect(findTrigger("@", 1)).toEqual({ kind: "mention", query: "", start: 0, end: 1 });
    expect(findTrigger("mail me@home", 12)).toBeNull();
    expect(findTrigger("/rev", 4)).toEqual({ kind: "slash", query: "rev", start: 0, end: 4 });
    expect(findTrigger("not /rev", 8)).toBeNull();
    expect(findTrigger("/review it", 10)).toBeNull();
  });

  it("replaces the token and places the caret after it", () => {
    const t = findTrigger("see @in here", 7)!;
    expect(replaceTrigger("see @in here", t, "@src/index.ts ")).toEqual({ text: "see @src/index.ts here", caret: 18 });
  });

  it("removes a mention's token from the text", () => {
    expect(removeMentionFromText("a @x.ts b @x.ts", "x.ts")).toBe("a b ");
  });
});
