import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { mergePatch } from "@/lib/mergePatch";
import { parsePatch } from "./diff/parsePatch";
import { Markdown } from "./markdown/Markdown";
import { splitBlocks } from "./markdown/splitBlocks";
import { Toaster, toast } from "./Toast";
import { Button } from "./Button";
import { Textarea } from "./Textarea";
import { TooltipProvider } from "./Tooltip";
import { ConfirmDialog } from "./ConfirmDialog";

describe("splitBlocks", () => {
  it("keeps fenced code (with blank lines) in one block and list continuations together", () => {
    const md = "Intro\n\n```ts\na\n\nb\n```\n\n- one\n\n  more of one\n- two\n\nEnd";
    expect(splitBlocks(md)).toEqual(["Intro", "```ts\na\n\nb\n```", "- one\n\n  more of one\n- two", "End"]);
  });
  it("handles an unclosed fence while streaming", () => {
    expect(splitBlocks("x\n\n```\ncode\n\nmore")).toEqual(["x", "```\ncode\n\nmore"]);
  });
});

describe("parsePatch", () => {
  it("numbers lines and marks changed words", () => {
    const lines = parsePatch("--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n same\n-const a = 1;\n+const a = 2;\n");
    expect(lines.map((l) => l.kind)).toEqual(["hunk", "context", "del", "add"]);
    expect(lines[1]).toMatchObject({ oldNo: 1, newNo: 1 });
    expect(lines[2]!.segments?.some((s) => s.changed && s.text.includes("1"))).toBe(true);
    expect(lines[3]).toMatchObject({ newNo: 2 });
  });
});

describe("mergePatch", () => {
  it("merges objects, removes nulls, replaces the rest", () => {
    expect(mergePatch({ a: 1, b: { c: 1, d: 2 } }, { b: { c: null, e: 3 }, f: [1] })).toEqual({ a: 1, b: { d: 2, e: 3 }, f: [1] });
  });
});

describe("Markdown", () => {
  it("renders gfm, never raw HTML, and opens links outside", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    render(<Markdown>{"| a |\n|---|\n| 1 |\n\n[site](https://example.com) [bad](javascript:alert(1)) <b>bold</b>\n\n<script>alert(1)</script>"}</Markdown>);
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(document.querySelector("script")).toBeNull();
    screen.getByText("site").click();
    expect(open).toHaveBeenCalledWith("https://example.com", "_blank", "noopener,noreferrer");
    expect(screen.getByText("bad").getAttribute("href") ?? "").not.toContain("javascript");
    open.mockRestore();
  });
});

describe("toast and dialogs", () => {
  it("shows a toast", async () => {
    render(<Toaster />);
    toast.error("Couldn't push", { description: "No remote." });
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't push");
  });

  it("ConfirmDialog waits for the async confirm and shows its error", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn().mockRejectedValue(new Error("It is open elsewhere."));
    render(
      <TooltipProvider>
        <ConfirmDialog open onOpenChange={() => {}} title="Delete?" confirmLabel="Delete" destructive onConfirm={onConfirm} />
      </TooltipProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalled();
    expect(await screen.findByText("It is open elsewhere.")).toBeInTheDocument();
  });

  it("Button shows busy state", () => {
    render(<Button loading>Save</Button>);
    expect(screen.getByRole("button", { name: /save/i })).toBeDisabled();
  });
});

it("a text field measures itself without what it is in getting smaller", () => {
  const seen: string[] = [];
  const read = vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
    seen.push(this.parentElement!.style.height);
    return 40;
  });
  const { container } = render(<div style={{ height: 80 }}><div data-testid="around"><Textarea aria-label="Say" value="a" onChange={() => {}} /></div></div>);
  const around = container.querySelector<HTMLElement>('[data-testid="around"]')!;
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every((h) => h !== "")).toBe(true);
  expect(around.style.height).toBe("");
  read.mockRestore();
});
