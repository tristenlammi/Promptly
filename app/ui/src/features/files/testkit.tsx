import { act, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { installKeyListener } from "@/lib/keys";
import { setupMockEngine } from "@/test/mockEngine";
import type { WorkspaceRef } from "@/protocol";
import { FilesPanel } from "./FilesPanel";
import { resetFilesStore } from "./store";

/** Shared helpers for this feature's tests. Not shipped: only the tests import it. */

export const ACME: WorkspaceRef = { kind: "project", project_id: "p-acme-web" };
export const NOTES: WorkspaceRef = { kind: "project", project_id: "p-notes" };

export type Env = Awaited<ReturnType<typeof setupMockEngine>>;

/** jsdom lays nothing out: give every element a size so the virtualised lists draw rows. */
export function fakeLayout(): () => void {
  const h = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight");
  const w = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth");
  Object.defineProperty(Element.prototype, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(Element.prototype, "clientWidth", { configurable: true, get: () => 400 });
  return () => {
    if (h) Object.defineProperty(Element.prototype, "clientHeight", h);
    if (w) Object.defineProperty(Element.prototype, "clientWidth", w);
  };
}

let uninstallKeys: (() => void) | null = null;

export async function setup(options: Parameters<typeof setupMockEngine>[0] = {}) {
  resetFilesStore();
  const restore = fakeLayout();
  uninstallKeys = installKeyListener();
  const env = await setupMockEngine(options);
  return {
    ...env,
    stop() {
      env.stop();
      restore();
      uninstallKeys?.();
      uninstallKeys = null;
    },
  };
}

export function renderPanel(workspace: WorkspaceRef | null) {
  const ui = (ws: WorkspaceRef | null) => (
    <TooltipProvider>
      <FilesPanel workspace={ws} />
    </TooltipProvider>
  );
  const r = render(ui(workspace));
  return { ...r, setWorkspace: (ws: WorkspaceRef | null) => r.rerender(ui(ws)) };
}

export function user() {
  return userEvent.setup({ delay: null });
}

/** The calls the UI made to the engine, in order: [method, params]. */
export function spyCalls(env: Env) {
  const spy = vi.spyOn(env.engine, "call");
  return {
    spy,
    all: () => spy.mock.calls.map((c) => [c[0] as string, c[1] as Record<string, unknown>] as const),
    of: (method: string) => spy.mock.calls.filter((c) => c[0] === method).map((c) => c[1] as Record<string, unknown>),
  };
}

/** The mock's files for a project, to change what is "on disk". */
export function diskOf(env: Env, projectId = "p-acme-web") {
  const ws = env.engine.data.projectWorkspaces.get(projectId);
  if (!ws) throw new Error("no such project in the mock");
  return ws;
}

/** Tell the UI files changed, as the engine would. */
export function emitChanged(env: Env, workspace: WorkspaceRef, paths: string[]) {
  const e = env.engine as unknown as { emit: (event: string, data: unknown) => void };
  act(() => e.emit("files.changed", { workspace, paths }));
}

export async function waitForText(find: () => HTMLElement | null) {
  await waitFor(() => {
    if (!find()) throw new Error("not there yet");
  });
}
