import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getLayout } from "@/app/layout";
import { getCommands, runCommand } from "@/lib/commands";
import { workspaceKey } from "@/stores/git";
import { openFileAt } from "./commands";
import { getMemory } from "./store";
import { ACME, renderPanel, setup, type Env } from "./testkit";

let env: Env;
beforeEach(async () => {
  env = await setup();
});
afterEach(() => env.stop());

describe("files.openFile", () => {
  it("is registered in the command registry", () => {
    window.location.hash = "#/p/p-acme-web";
    const cmd = getCommands().find((c) => c.id === "files.openFile");
    expect(cmd?.title).toBe("Go to file…");
    expect(getCommands().some((c) => c.id === "files.searchInFiles")).toBe(true);
  });

  it("opens the Files tab of the right panel and shows the file at the line (runCommand with arguments)", async () => {
    window.location.hash = "#/p/p-acme-web";
    renderPanel(ACME);
    act(() => {
      expect(runCommand("files.openFile", { workspace: ACME, path: "src/components/InvoiceTable.tsx", line: 3 })).toBe(true);
    });
    expect(getLayout()).toMatchObject({ rightOpen: true, rightTab: "files" });
    const m = getMemory(workspaceKey(ACME));
    expect(m.active).toBe("src/components/InvoiceTable.tsx");
    expect(m.expanded).toEqual(expect.arrayContaining(["src", "src/components"]));
    const view = await screen.findByRole("region", { name: "File contents" });
    await waitFor(() => expect(view.querySelector('[data-line="3"]')?.className).toMatch(/bg-accent-soft/));
    // The tree shows where the file is.
    expect(await screen.findByRole("treeitem", { name: /^InvoiceTable\.tsx/ })).toHaveAttribute("aria-selected", "true");
  });

  it("opens a file before the panel has ever been shown, and the panel finds it there", async () => {
    act(() => openFileAt({ workspace: ACME, path: "README.md", line: 1 }));
    renderPanel(ACME);
    expect(await screen.findByRole("tab", { name: /README\.md/ })).toBeInTheDocument();
  });

  it("takes a path with backslashes or a leading ./", () => {
    act(() => openFileAt({ workspace: ACME, path: ".\\src\\lib\\format.ts" }));
    expect(getMemory(workspaceKey(ACME)).active).toBe("src/lib/format.ts");
  });

  it("run() with no arguments only asks for the filter box (it needs a project in view)", () => {
    window.location.hash = "#/";
    expect(runCommand("files.openFile")).toBe(false);
    window.location.hash = "#/p/p-acme-web";
    expect(runCommand("files.openFile")).toBe(true);
    expect(getMemory(workspaceKey(ACME)).active).toBeNull();
  });
});
