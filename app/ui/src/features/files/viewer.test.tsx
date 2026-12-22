import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { updateSettings } from "@/stores";
import { workspaceKey } from "@/stores/git";
import { openFileAt } from "./commands";
import { getMemory } from "./store";
import { ACME, diskOf, emitChanged, renderPanel, setup, spyCalls, user, type Env } from "./testkit";

let env: Env;
beforeEach(async () => {
  env = await setup();
});
afterEach(() => env.stop());

/** Radix menus open from the keyboard in jsdom (a pointer click does not reach them). */
async function openMenu(u: ReturnType<typeof user>) {
  act(() => screen.getByRole("button", { name: "More actions" }).focus());
  await u.keyboard("{Enter}");
}

const open = (path: string, line?: number) => act(() => openFileAt({ workspace: ACME, path, line }));

describe("viewer", () => {
  it("shows text with line numbers and the file's name in the path bar and tab", async () => {
    renderPanel(ACME);
    open("src/lib/format.ts");
    const view = await screen.findByRole("region", { name: "File contents" });
    await waitFor(() => expect(within(view).getByText(/formatMoney/)).toBeInTheDocument());
    expect(within(view).getByText("1")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /format\.ts/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText(/\d+ lines/)).toBeInTheDocument();
  });

  it("draws the code at the chosen font size, with a line height derived from it, in the viewer and in the editor", async () => {
    await updateSettings({ ui: { appearance: { codeFontSize: 16 } } });
    renderPanel(ACME);
    open("src/lib/format.ts");
    const view = await screen.findByRole("region", { name: "File contents" });
    await waitFor(() => expect(within(view).getByText(/formatMoney/)).toBeInTheDocument());
    // 16 px text, 25 px lines (the shared proportion, not a fixed 20).
    expect(view.style.fontSize).toBe("16px");
    const row = view.querySelector<HTMLElement>("[data-line='1']")!;
    expect(row.style.lineHeight).toBe("25px");
    await user().click(await screen.findByRole("button", { name: "Edit this file" }));
    const area = (await screen.findByRole("textbox", { name: "File editor" })) as HTMLTextAreaElement;
    expect(area.style.lineHeight).toBe("25px");
    expect((area.parentElement as HTMLElement).style.fontSize).toBe("16px");
  });

  it("follows the size when it changes while a file is open", async () => {
    renderPanel(ACME);
    open("src/lib/format.ts");
    const view = await screen.findByRole("region", { name: "File contents" });
    await waitFor(() => expect(within(view).getByText(/formatMoney/)).toBeInTheDocument());
    expect(view.querySelector<HTMLElement>("[data-line='1']")!.style.lineHeight).toBe("20px");
    await act(async () => {
      await updateSettings({ ui: { appearance: { codeFontSize: 20 } } });
    });
    await waitFor(() => expect(view.querySelector<HTMLElement>("[data-line='1']")!.style.lineHeight).toBe("31px"));
  });

  it("keeps several files open as tabs and switches between them", async () => {
    renderPanel(ACME);
    open("src/lib/format.ts");
    await screen.findByRole("region", { name: "File contents" });
    open("README.md");
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
    await user().click(screen.getByRole("tab", { name: /format\.ts/ }));
    await waitFor(() => expect(screen.getByText(/formatMoney/)).toBeInTheDocument());
    // Closing a tab shows the next one.
    await user().click(screen.getByRole("button", { name: "Close format.ts" }));
    expect(screen.getAllByRole("tab")).toHaveLength(1);
  });

  it("says when a file is larger than the engine sends", async () => {
    diskOf(env).write("big.log", { kind: "text", text: "line of a log\n".repeat(200_000) });
    renderPanel(ACME);
    open("big.log");
    expect(await screen.findByText(/Only the first 2 MB is shown/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Editing is off/ })).toBeDisabled();
    expect(screen.getByText("plain text")).toBeInTheDocument();
  });

  it("shows a state for a binary file", async () => {
    renderPanel(ACME);
    open("public/favicon.ico");
    expect(await screen.findByText("This is a binary file")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Editing is off for binary files/ })).toBeDisabled();
  });

  it("shows a picture from its bytes", async () => {
    renderPanel(ACME);
    open("public/logo.png");
    const img = await screen.findByRole("img", { name: "public/logo.png" });
    expect(img.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
  });

  it("shows an svg as a picture, with a view-source toggle", async () => {
    const source = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle r="4"/></svg>';
    diskOf(env).write("public/mark.svg", { kind: "image", base64: btoa(source), mime: "image/svg+xml" });
    renderPanel(ACME);
    open("public/mark.svg");
    const img = await screen.findByRole("img", { name: "public/mark.svg" });
    expect(img.getAttribute("src")).toMatch(/^data:image\/svg\+xml;base64,/);
    await user().click(screen.getByRole("radio", { name: "View source" }));
    const view = await screen.findByRole("region", { name: "File contents" });
    await waitFor(() => expect(view.textContent).toContain('<circle r="4"'));
    expect(screen.queryByRole("img", { name: "public/mark.svg" })).toBeNull();
  });

  it("says when the file is gone", async () => {
    renderPanel(ACME);
    open("nothing/here.ts");
    expect(await screen.findByText("This file isn't there any more")).toBeInTheDocument();
  });

  it("finds text in the file, counts the matches and steps through them", async () => {
    renderPanel(ACME);
    open("src/components/InvoiceTable.tsx");
    const view = await screen.findByRole("region", { name: "File contents" });
    await waitFor(() => expect(view.textContent).toContain("useMemo"));
    const u = user();
    await act(async () => view.focus());
    await u.keyboard("{Control>}f{/Control}");
    await screen.findByRole("textbox", { name: "Find in file" });
    await u.keyboard("invoices");
    expect(screen.getByText("1 of 5")).toBeInTheDocument();
    await u.keyboard("{Enter}");
    expect(screen.getByText("2 of 5")).toBeInTheDocument();
    await u.keyboard("{Shift>}{Enter}{/Shift}");
    expect(screen.getByText("1 of 5")).toBeInTheDocument();
    expect(view.querySelectorAll("mark").length).toBeGreaterThan(0);
    expect(view.querySelectorAll("mark[data-current]").length).toBe(1);
    await u.keyboard("zzz");
    expect(screen.getByText("No results")).toBeInTheDocument();
    await u.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "Find in file" })).toBeNull();
  });

  it("goes to a line with Ctrl+G", async () => {
    renderPanel(ACME);
    open("src/components/InvoiceTable.tsx");
    const view = await screen.findByRole("region", { name: "File contents" });
    const u = user();
    await act(async () => view.focus());
    await u.keyboard("{Control>}g{/Control}");
    await screen.findByRole("textbox", { name: "Go to line" });
    await u.keyboard("12{Enter}");
    expect(getMemory(workspaceKey(ACME)).goto?.line).toBe(12);
    await waitFor(() => expect(view.querySelector('[data-line="12"]')?.className).toMatch(/bg-accent-soft/));
  });

  it("reloads an open file that changes on disk", async () => {
    renderPanel(ACME);
    open("src/lib/format.ts");
    await screen.findByText(/formatMoney/);
    diskOf(env).write("src/lib/format.ts", { kind: "text", text: "export const brandNew = 1;\n" });
    emitChanged(env, ACME, ["src/lib/format.ts"]);
    expect(await screen.findByText(/brandNew/)).toBeInTheDocument();
  });

  it("copies the path", async () => {
    renderPanel(ACME);
    open("src/lib/format.ts");
    await screen.findByText(/formatMoney/);
    const u = user();
    await u.click(screen.getByRole("button", { name: "Copy path" }));
    expect(await navigator.clipboard.readText()).toBe("src/lib/format.ts");
  });
});

describe("opening elsewhere", () => {
  it("passes the editor from settings to files.open", async () => {
    await updateSettings({ editor: "vscode" });
    const calls = spyCalls(env);
    renderPanel(ACME);
    open("src/lib/format.ts", 4);
    await screen.findByText(/formatMoney/);
    await user().click(screen.getByRole("button", { name: "Open in editor" }));
    await waitFor(() => expect(calls.of("files.open")).toHaveLength(1));
    expect(calls.of("files.open")[0]).toMatchObject({ path: "src/lib/format.ts", line: 4, with: "editor", editor: "vscode" });
  });

  it("sends no editor when none is set, and can reveal and open with the default program", async () => {
    const calls = spyCalls(env);
    renderPanel(ACME);
    open("src/lib/format.ts");
    await screen.findByText(/formatMoney/);
    const u = user();
    await u.click(screen.getByRole("button", { name: "Open in editor" }));
    await waitFor(() => expect(calls.of("files.open")).toHaveLength(1));
    expect(calls.of("files.open")[0]).toMatchObject({ with: "editor", editor: null });

    await openMenu(u);
    await u.click(await screen.findByRole("menuitem", { name: /Reveal in file manager/ }));
    await waitFor(() => expect(calls.of("files.open")).toHaveLength(2));
    expect(calls.of("files.open")[1]).toMatchObject({ with: "file_manager" });

    await openMenu(u);
    await u.click(await screen.findByRole("menuitem", { name: /Open with default program/ }));
    await waitFor(() => expect(calls.of("files.open")).toHaveLength(3));
    expect(calls.of("files.open")[2]).toMatchObject({ with: "default" });
  });
});
