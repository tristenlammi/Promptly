import { describe, expect, it } from "vitest";
import { draftRequest } from "./MemorySection";

describe("asking for a draft of an instruction file", () => {
  it("names the file and who reads it, and asks to see it before it is kept", () => {
    const text = draftRequest("AGENTS.md", ["Codex", "Antigravity"], []);
    expect(text).toContain("Draft the instruction file AGENTS.md");
    expect(text).toContain("Codex, Antigravity read");
    expect(text).toContain("Do not commit it");
    expect(text).not.toContain("already there");
  });
  it("asks for agreement with the files that are there", () => {
    expect(draftRequest("AGENTS.md", ["Codex"], ["CLAUDE.md"])).toContain("CLAUDE.md is already there: keep what it says and make the new file agree with it.");
    expect(draftRequest("AGENTS.md", ["Codex"], ["CLAUDE.md", "GEMINI.md"])).toContain("CLAUDE.md and GEMINI.md are already there: keep what they say");
  });
});
