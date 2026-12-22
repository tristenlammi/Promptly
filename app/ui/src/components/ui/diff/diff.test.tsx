import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { useSettingsStore } from "@/stores/settings";
import type { Settings } from "@/protocol";
import { CodeBlock } from "../code/CodeBlock";
import { TooltipProvider } from "../Tooltip";
import { codeFontSizeFrom, DEFAULT_CODE_FONT_SIZE } from "../code/fontSize";
import { DiffView } from "./DiffView";
import { diffLayoutFrom } from "./layout";
import { parsePatch } from "./parsePatch";

const GIT_HEADER = [
  "diff --git a/src/old.ts b/src/new.ts",
  "similarity index 90%",
  "rename from src/old.ts",
  "rename to src/new.ts",
  "old mode 100644",
  "new mode 100755",
  "index 1234567..89abcde 100755",
  "--- a/src/old.ts",
  "+++ b/src/new.ts",
].join("\n");

describe("parsePatch", () => {
  it("never draws git's file header as code", () => {
    const lines = parsePatch(`${GIT_HEADER}\n@@ -1,2 +1,2 @@\n keep\n-old\n+new\n`);
    expect(lines.map((l) => l.kind)).toEqual(["hunk", "context", "del", "add"]);
    expect(lines.map((l) => l.text)).not.toContain("a/src/old.ts");
  });

  it("drops the header of a new, deleted or binary file", () => {
    expect(parsePatch("diff --git a/n b/n\nnew file mode 100644\nindex 0000000..e69de29\n--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+x\n").map((l) => l.kind)).toEqual(["hunk", "add"]);
    expect(parsePatch("diff --git a/d b/d\ndeleted file mode 100644\n--- a/d\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n").map((l) => l.kind)).toEqual(["hunk", "del"]);
    expect(parsePatch("diff --git a/i.png b/i.png\nBinary files a/i.png and b/i.png differ\n")).toEqual([]);
  });

  it("keeps a removed line that starts with dashes, and an added one with pluses", () => {
    const lines = parsePatch("@@ -1,2 +1,2 @@\n--- a comment\n-x\n+++ counter\n+y\n");
    expect(lines.filter((l) => l.kind === "del").map((l) => l.text)).toEqual(["-- a comment", "x"]);
    expect(lines.filter((l) => l.kind === "add").map((l) => l.text)).toEqual(["++ counter", "y"]);
  });

  it("turns \\ No newline into a flag on the line before, not a line", () => {
    const lines = parsePatch("@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+a\n");
    expect(lines.map((l) => l.kind)).toEqual(["hunk", "del", "add"]);
    expect(lines[1]!.noNewline).toBe(true);
    expect(lines[2]!.noNewline).toBeUndefined();
  });

  it("numbers several hunks", () => {
    const lines = parsePatch("@@ -1 +1 @@\n-a\n+b\n@@ -10,2 +10,2 @@\n c\n-d\n+e\n");
    expect(lines.filter((l) => l.kind === "hunk")).toHaveLength(2);
    expect(lines.find((l) => l.text === "c")).toMatchObject({ oldNo: 10, newNo: 10 });
  });

  it("reads a snippet with no hunk header as lines from 1", () => {
    expect(parsePatch("-a\n+b\n").map((l) => [l.kind, l.oldNo, l.newNo])).toEqual([
      ["del", 1, null],
      ["add", null, 1],
    ]);
  });
});

function setUi(ui: Record<string, unknown>) {
  useSettingsStore.setState({ settings: { ui } as unknown as Settings, status: "ready", error: null });
}

describe("appearance settings", () => {
  afterEach(() => useSettingsStore.setState({ settings: null, status: "idle", error: null }));

  it("reads the code font size and the diff layout the Appearance settings write", () => {
    expect(codeFontSizeFrom({ appearance: { codeFontSize: 15 } })).toBe(15);
    expect(codeFontSizeFrom({})).toBe(DEFAULT_CODE_FONT_SIZE);
    expect(codeFontSizeFrom({ appearance: { codeFontSize: "big" } })).toBe(DEFAULT_CODE_FONT_SIZE);
    expect(diffLayoutFrom({ appearance: { diffMode: "split" } })).toBe("split");
    expect(diffLayoutFrom(null)).toBe("unified");
  });

  it("draws diffs and code blocks at the chosen size", () => {
    setUi({ appearance: { codeFontSize: 16 } });
    const { container } = render(
      <TooltipProvider>
        <DiffView patch={"@@ -1 +1 @@\n-a\n+b\n"} />
        <CodeBlock code="let x = 1;" />
      </TooltipProvider>,
    );
    const diff = container.querySelector("[data-diff-layout]") as HTMLElement;
    expect(diff.style.getPropertyValue("--pp-code-size")).toBe("16px");
    expect((container.querySelector("pre") as HTMLElement).style.fontSize).toBe("16px");
  });

  describe("the default layout, where a diff is drawn inline", () => {
    const patch = "@@ -1 +1 @@\n-a\n+b\n";
    const layoutOf = (container: HTMLElement) => container.querySelector("[data-diff-layout]")?.getAttribute("data-diff-layout");
    const width = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth");
    const widthIs = (px: number) => Object.defineProperty(Element.prototype, "clientWidth", { configurable: true, get: () => px });
    afterEach(() => {
      if (width) Object.defineProperty(Element.prototype, "clientWidth", width);
    });

    it("is one column unless the person chose side by side", () => {
      const { container } = render(<DiffView patch={patch} />);
      expect(layoutOf(container)).toBe("unified");
    });

    it("is side by side when chosen and there is room", () => {
      setUi({ appearance: { diffMode: "split" } });
      widthIs(900);
      const { container } = render(<DiffView patch={patch} />);
      expect(layoutOf(container)).toBe("split");
    });

    it("is one column where there is no room for two sides, whatever was chosen", () => {
      setUi({ appearance: { diffMode: "split" } });
      widthIs(420);
      const { container } = render(<DiffView patch={patch} />);
      expect(layoutOf(container)).toBe("unified");
    });

    it("leaves an explicit layout alone", () => {
      setUi({ appearance: { diffMode: "split" } });
      widthIs(420);
      const { container } = render(<DiffView patch={patch} layout="split" />);
      expect(layoutOf(container)).toBe("split");
    });
  });
});

describe("DiffView", () => {
  it("draws side by side when asked", () => {
    const { container } = render(<DiffView patch={"@@ -1 +1 @@\n-old\n+new\n"} layout="split" />);
    expect(container.querySelector("[data-diff-layout]")).toHaveAttribute("data-diff-layout", "split");
    expect(screen.getByText("old")).toBeInTheDocument();
    expect(screen.getByText("new")).toBeInTheDocument();
  });

  it("folds a long unchanged stretch and opens it on click", async () => {
    const user = userEvent.setup();
    const same = Array.from({ length: 30 }, (_, i) => ` same ${i + 2}`).join("\n");
    const patch = `@@ -1,32 +1,32 @@\n-a\n+b\n${same}\n-y\n+z\n`;
    render(<DiffView patch={patch} />);
    expect(screen.queryByText("same 15")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show all" }));
    expect(screen.getByText("same 15")).toBeInTheDocument();
  });
});
