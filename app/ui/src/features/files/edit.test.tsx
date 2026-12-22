import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openFileAt } from "./commands";
import { ACME, diskOf, emitChanged, renderPanel, setup, spyCalls, user, type Env } from "./testkit";

let env: Env;
beforeEach(async () => {
  env = await setup();
});
afterEach(() => env.stop());

const PATH = "src/lib/format.ts";
const open = (path = PATH) => act(() => openFileAt({ workspace: ACME, path }));

async function startEditing(path = PATH) {
  renderPanel(ACME);
  open(path);
  await screen.findByRole("region", { name: "File contents" });
  const u = user();
  await u.click(await screen.findByRole("button", { name: "Edit this file" }));
  const area = (await screen.findByRole("textbox", { name: "File editor" })) as HTMLTextAreaElement;
  return { u, area };
}

const diskText = (path = PATH) => {
  const f = diskOf(env).read(path);
  return f && f.kind === "text" ? f.text : null;
};

describe("editing", () => {
  it("edits, marks the tab as unsaved, and saves with Ctrl+S", async () => {
    const calls = spyCalls(env);
    const { u, area } = await startEditing();
    expect(area.value).toContain("formatMoney");
    expect(screen.getByRole("button", { name: "Close format.ts" })).toBeInTheDocument();

    act(() => area.focus());
    area.setSelectionRange(0, 0);
    await u.keyboard("// note{Enter}");
    expect(screen.getByRole("button", { name: "Close format.ts (unsaved changes)" })).toBeInTheDocument();

    await u.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(calls.of("files.write")).toHaveLength(1));
    expect(calls.of("files.write")[0]).toMatchObject({ path: PATH });
    expect(String(calls.of("files.write")[0]?.text)).toMatch(/^\/\/ note\n/);
    expect(diskText()).toMatch(/^\/\/ note\n/);
    await waitFor(() => expect(screen.getByRole("button", { name: "Close format.ts" })).toBeInTheDocument());
  });

  it("go to line puts the caret on the line and selects nothing, so typing adds to it", async () => {
    const { u, area } = await startEditing();
    act(() => area.focus());
    await u.keyboard("{Control>}g{/Control}");
    await u.keyboard("2{Enter}");
    const second = area.value.indexOf("\n") + 1;
    await waitFor(() => expect(area).toHaveFocus());
    expect(area.selectionStart).toBe(second);
    expect(area.selectionEnd).toBe(second);
    const before = area.value.split("\n")[1];
    await u.keyboard("X");
    expect(area.value.split("\n")[1]).toBe(`X${before}`);
  });

  it("finds in the text being edited: the match is selected and its line marked", async () => {
    const { u, area } = await startEditing();
    act(() => area.focus());
    area.setSelectionRange(0, 0);
    await u.keyboard("zebra crossing{Enter}");
    await u.keyboard("{Control>}f{/Control}");
    const box = await screen.findByRole("textbox", { name: /find/i });
    await u.keyboard("zebra");
    // What was just typed is found, though it is not on disk.
    await waitFor(() => expect(area.value.slice(area.selectionStart, area.selectionEnd)).toBe("zebra"));
    expect(screen.getByTestId("editor-found-line")).toBeInTheDocument();
    expect(box).toHaveFocus();
    await u.keyboard("{Escape}");
    await waitFor(() => expect(area).toHaveFocus());
    expect(screen.queryByTestId("editor-found-line")).not.toBeInTheDocument();
  });

  it("puts a Tab in as indentation", async () => {
    const { u, area } = await startEditing();
    act(() => area.focus());
    area.setSelectionRange(0, 0);
    await u.keyboard("{Tab}");
    expect(area.value.startsWith("  export") || area.value.startsWith("\texport") || area.value.startsWith("    export")).toBe(true);
  });

  it("asks before leaving the editor with unsaved changes", async () => {
    const { u, area } = await startEditing();
    act(() => area.focus());
    await u.keyboard("x");
    await u.click(screen.getByRole("button", { name: "Stop editing" }));
    expect(await screen.findByText("Discard your changes?")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByRole("textbox", { name: "File editor" })).toBeInTheDocument();

    await u.click(screen.getByRole("button", { name: "Stop editing" }));
    await u.click(await screen.findByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "File editor" })).toBeNull());
    expect(diskText()).not.toMatch(/^x/);
  });

  it("leaves without asking when nothing was changed", async () => {
    const { u } = await startEditing();
    await u.click(screen.getByRole("button", { name: "Stop editing" }));
    expect(screen.queryByText("Discard your changes?")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "File editor" })).toBeNull();
  });

  it("asks before closing a tab with unsaved changes", async () => {
    const { u, area } = await startEditing();
    act(() => area.focus());
    await u.keyboard("x");
    await u.click(screen.getByRole("button", { name: "Close format.ts (unsaved changes)" }));
    expect(await screen.findByText("Close without saving?")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByRole("tab", { name: /format\.ts/ })).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "Close format.ts (unsaved changes)" }));
    await u.click(await screen.findByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(screen.queryByRole("tab")).toBeNull());
  });

  it("says when the file changed on disk, and offers to reload or keep my version", async () => {
    const { u, area } = await startEditing();
    act(() => area.focus());
    await u.keyboard("mine ");
    diskOf(env).write(PATH, { kind: "text", text: "export const theirs = 1;\n" });
    emitChanged(env, ACME, [PATH]);
    expect(await screen.findByText("This file changed on disk")).toBeInTheDocument();

    // Saving is held back until the person chooses.
    await u.keyboard("{Control>}s{/Control}");
    expect(diskText()).toBe("export const theirs = 1;\n");

    await u.click(screen.getByRole("button", { name: "Keep my version" }));
    expect(screen.queryByText("This file changed on disk")).toBeNull();
    expect(area.value).toContain("mine ");

    diskOf(env).write(PATH, { kind: "text", text: "export const again = 2;\n" });
    emitChanged(env, ACME, [PATH]);
    await screen.findByText("This file changed on disk");
    await u.click(screen.getByRole("button", { name: "Reload from disk" }));
    await waitFor(() => expect(area.value).toBe("export const again = 2;\n"));
    expect(screen.queryByText("This file changed on disk")).toBeNull();
  });

  it("does not take its own save for a change on disk", async () => {
    const { u, area } = await startEditing();
    act(() => area.focus());
    await u.keyboard("z");
    await u.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(diskText()).toMatch(/^z/));
    await act(async () => new Promise((r) => setTimeout(r, 200)));
    expect(screen.queryByText("This file changed on disk")).toBeNull();
  });

  it("keeps Windows line endings when it saves", async () => {
    diskOf(env).write("win.txt", { kind: "text", text: "one\r\ntwo\r\n" });
    const { u, area } = await startEditing("win.txt");
    expect(area.value).toBe("one\ntwo\n");
    act(() => area.focus());
    area.setSelectionRange(0, 0);
    await u.keyboard("zero{Enter}");
    await u.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(diskText("win.txt")).toBe("zero\r\none\r\ntwo\r\n"));
  });

  it("does not offer editing for a large (cut-off) or binary file", async () => {
    diskOf(env).write("big.log", { kind: "text", text: "x\n".repeat(1_100_000) });
    renderPanel(ACME);
    open("big.log");
    const edit = await screen.findByRole("button", { name: /Editing is off/ });
    expect(edit).toBeDisabled();
    open("public/favicon.ico");
    await screen.findByText("This is a binary file");
    expect(screen.getByRole("button", { name: /Editing is off for binary files/ })).toBeDisabled();
    // A 2 MB file is read and drawn: give it time on a busy machine.
  }, 30_000);

  it("reports a failed save", async () => {
    const { u, area } = await startEditing();
    act(() => area.focus());
    await u.keyboard("x");
    const real = env.engine.call.bind(env.engine);
    vi.spyOn(env.engine, "call").mockImplementation(((m: string, p: unknown, o: unknown) => {
      if (m === "files.write") return Promise.reject(new Error("The disk is full."));
      return (real as (m: string, p: unknown, o: unknown) => Promise<unknown>)(m, p, o);
    }) as never);
    await u.keyboard("{Control>}s{/Control}");
    // Still unsaved: nothing was lost.
    await waitFor(() => expect(screen.getByRole("button", { name: "Close format.ts (unsaved changes)" })).toBeInTheDocument());
  });
});
