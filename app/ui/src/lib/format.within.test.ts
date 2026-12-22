import { describe, expect, it } from "vitest";
import { withinFolder } from "./format";

describe("a path as it reads inside a folder", () => {
  const root = "C:\\Users\\sam\\AppData\\Local\\PromptlyProjects\\worktrees\\p1\\r1";
  it("drops the folder from a path under it, however the agent wrote it", () => {
    expect(withinFolder("C:\\Users\\sam\\AppData\\Local\\PromptlyProjects\\worktrees\\p1\\r1\\src\\ui\\hud.ts", root)).toBe("src/ui/hud.ts");
    expect(withinFolder("/C:/Users/sam/AppData/Local/PromptlyProjects/worktrees/p1/r1/src/main.ts", root)).toBe("src/main.ts");
    expect(withinFolder("c:/users/sam/appdata/local/promptlyprojects/worktrees/p1/r1/README.md", root)).toBe("README.md");
    expect(withinFolder(root, root)).toBe(".");
    expect(withinFolder("/home/sam/app/src/a.ts", "/home/sam/app/")).toBe("src/a.ts");
  });
  it("leaves a path elsewhere, and a relative one, as it is", () => {
    expect(withinFolder("C:\\Users\\sam\\.gemini\\notes.md", root)).toBe("C:\\Users\\sam\\.gemini\\notes.md");
    // A folder whose name only starts the same is not inside it.
    expect(withinFolder("/home/sam/app2/a.ts", "/home/sam/app")).toBe("/home/sam/app2/a.ts");
    expect(withinFolder("src/a.ts", root)).toBe("src/a.ts");
    expect(withinFolder("/x/a.ts", null)).toBe("/x/a.ts");
  });
});
