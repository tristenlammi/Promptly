import { describe, expect, it } from "vitest";
import { relativeInside, workspaceRelative } from "./paths";

describe("relativeInside", () => {
  it("accepts paths inside the workspace only", () => {
    expect(relativeInside("/home/sam/acme", "/home/sam/acme/src/a.ts")).toBe("src/a.ts");
    expect(relativeInside("/home/sam/acme", "/home/sam/acme-other/a.ts")).toBeNull();
    expect(relativeInside("C:\\Work\\Acme", "c:\\work\\acme\\src\\a.ts")).toBe("src/a.ts");
    expect(relativeInside("/a", "/a/../b")).toBeNull();
  });
});

describe("workspaceRelative", () => {
  it("keeps relative paths (forward slashes, no ./) and makes absolute ones relative when inside", () => {
    expect(workspaceRelative("./src\\a.ts", "/w")).toBe("src/a.ts");
    expect(workspaceRelative("/w/src/a.ts", "/w/")).toBe("src/a.ts");
    expect(workspaceRelative("C:\\W\\src\\a.ts", "c:/w")).toBe("src/a.ts");
  });
  it("is null for an absolute path outside the workspace, or with no workspace", () => {
    expect(workspaceRelative("/elsewhere/a.ts", "/w")).toBeNull();
    expect(workspaceRelative("/w/a.ts", null)).toBeNull();
  });
});
