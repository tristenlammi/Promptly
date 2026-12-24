// @vitest-environment jsdom
// Where the Windows app's own vault lies in Promptly (DesktopVaultPage.tsx).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { resetDesktopForTests } from "@/lib/desktop";

import { DesktopVaultPage } from "./DesktopVaultPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
const said: unknown[] = [];
const rest = () => act(async () => void (await new Promise((r) => setTimeout(r, 120))));

beforeEach(() => {
  resetDesktopForTests();
  said.length = 0;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async (cmd: string, args: unknown) => {
      if (cmd === "desktop_info") return { app: "promptly-desktop", version: "9", os: "windows", bridge: 3, projects: false, vault: true };
      if (cmd === "desktop_vault") said.push(args);
      return null;
    },
  };
  Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const at = this.getAttribute("role") === "dialog" ? [400, 100, 800, 500] : this.dataset.testid === "desktop-vault" ? [260, 48, 1200, 800] : [0, 0, 0, 0];
    return { left: at[0], top: at[1], right: at[2], bottom: at[3], width: at[2] - at[0], height: at[3] - at[1] } as DOMRect;
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

test("it says how much room the menus need, steps aside for a dialog, and goes with the page", async () => {
  await act(async () => root.render(<MemoryRouter initialEntries={["/vault#/security"]}><DesktopVaultPage /></MemoryRouter>));
  await rest();
  expect(said).toEqual([{ room: { left: 260, top: 48, bottom: 0, dark: false }, at: "#/security" }]);
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  document.body.append(dialog);
  await rest();
  expect(said[1]).toEqual({ room: null, at: null });
  dialog.remove();
  await rest();
  // Back as it was: the screen is asked for only once.
  expect(said[2]).toEqual({ room: { left: 260, top: 48, bottom: 0, dark: false }, at: null });
  act(() => root.unmount());
  await rest();
  expect(said[3]).toEqual({ room: null, at: null });
  expect(said).toHaveLength(4);
});
