import { describe, expect, it } from "vitest";
import styles from "./browser.css?raw";
import design from "@/styles/tokens.css?raw";

describe("the browser's styles", () => {
  // A registered property counts for the whole window: one named like a token takes its colour away.
  it("registers no name that is one of the design's", () => {
    const tokens = new Set([...design.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((m) => m[1]));
    expect(tokens.has("--over")).toBe(true);
    const own = [...styles.matchAll(/@property\s+(--[\w-]+)/g)].map((m) => m[1]);
    expect(own.length).toBeGreaterThan(0);
    expect(own.filter((n) => tokens.has(n))).toEqual([]);
  });
});
