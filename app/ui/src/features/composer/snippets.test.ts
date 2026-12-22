import { describe, expect, it } from "vitest";
import { buildParts } from "./parts";
import { MAX_SNIPPET_CHARS, snippetLines, snippetOf, snippetText } from "./snippets";

describe("a piece of terminal output", () => {
  it("loses its colours and trailing blanks, and is nothing when empty", () => {
    const esc = String.fromCharCode(27);
    expect(snippetOf("dev", `\n${esc}[1;31mError:${esc}[0m boom   \r\n  at x.js:3\r\n\n`)).toEqual({ title: "dev", text: "Error: boom\n  at x.js:3" });
    expect(snippetOf("dev", " \n \r\n")).toBeNull();
    expect(snippetOf("  ", "x")!.title).toBe("terminal");
  });

  it("keeps its end when it is too long: that is where the error is", () => {
    const s = snippetOf("build", `start\n${"x".repeat(MAX_SNIPPET_CHARS)}\nTHE END`)!;
    expect(s.text.length).toBe(MAX_SNIPPET_CHARS + 1);
    expect(s.text.startsWith("…")).toBe(true);
    expect(s.text.endsWith("THE END")).toBe(true);
    expect(s.text).not.toContain("start");
  });

  it("goes with the message as text of its own, saying where it is from", () => {
    const s = snippetOf("dev", "one\ntwo")!;
    expect(snippetLines(s)).toBe(2);
    expect(snippetText(s)).toBe('[Terminal output from the "dev" tab of the person\'s terminal]\none\ntwo');
    expect(buildParts("why does this fail?", [], [], [], [s])).toEqual([
      { type: "text", text: "why does this fail?" },
      { type: "text", text: snippetText(s) },
    ]);
  });
});
