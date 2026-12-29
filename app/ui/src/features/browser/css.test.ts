import { describe, expect, it } from "vitest";

// The tests load no styles, and the app's own code knows nothing of Node.
const node = "node:fs";
const { readFileSync } = (await import(/* @vite-ignore */ node)) as { readFileSync: (path: string, as: "utf8") => string };

describe("the browser's styles", () => {
  // A registered property counts for the whole window: one named like a token takes its colour away.
  it("registers no name that is one of the design's", () => {
    const tokens = new Set([...readFileSync("src/styles/tokens.css", "utf8").matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((m) => m[1]));
    expect(tokens.has("--over")).toBe(true);
    const own = [...readFileSync("src/features/browser/browser.css", "utf8").matchAll(/@property\s+(--[\w-]+)/g)].map((m) => m[1]);
    expect(own.length).toBeGreaterThan(0);
    expect(own.filter((n) => tokens.has(n))).toEqual([]);
  });
});
