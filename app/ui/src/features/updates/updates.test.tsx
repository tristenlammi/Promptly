import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { UpdateRows } from "@/features/settings/UpdateRows";
import type { PpUpdateState } from "@/lib/shell";
import type { Thread } from "@/protocol";
import { useThreadsStore } from "@/stores";
import { UpdateHint, UpdateNotice, useFollowUpdates, useUpdateStore } from "./index";

const calls = { state: vi.fn(), look: vi.fn(), install: vi.fn(), setAuto: vi.fn() };
const tell = (s: Partial<PpUpdateState>) => act(() => void window.dispatchEvent(new CustomEvent("pp-shell:update", { detail: { stage: "idle", auto: true, ...s } })));
const open = vi.fn();
/** What the app's page does, whichever side is showing (`app/App.tsx`). */
function Follow() {
  useFollowUpdates();
  return null;
}
const show = async () => {
  render(
    <TooltipProvider>
      <Follow />
      <UpdateHint onOpen={open} />
      <UpdateNotice />
      <UpdateRows />
    </TooltipProvider>,
  );
  await act(async () => {});
};

beforeEach(() => {
  for (const f of Object.values(calls)) f.mockReset().mockResolvedValue(undefined);
  calls.state.mockResolvedValue({ stage: "current", auto: true });
  Object.defineProperty(window, "__PP_SHELL__", { configurable: true, value: { update: calls } });
});
afterEach(() => {
  Reflect.deleteProperty(window, "__PP_SHELL__");
  useUpdateStore.setState({ state: null });
  useThreadsStore.setState({ byId: {} });
});

it("is quiet while the newest is installed, and looks when asked", async () => {
  await show();
  expect(screen.getByRole("status")).toHaveTextContent("You have the newest version.");
  expect(screen.queryByRole("button", { name: /Update to/ })).toBeNull();
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Check now" })));
  expect(calls.look).toHaveBeenCalledOnce();
  await act(async () => void fireEvent.click(screen.getByRole("switch", { name: "Update by itself" })));
  expect(calls.setAuto).toHaveBeenCalledWith(false);
});

it("asks before it restarts, and says when that stops work", async () => {
  await show();
  tell({ stage: "ready", version: "0.2.0" });
  fireEvent.click(screen.getByRole("button", { name: "Update to 0.2.0" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("It takes a few seconds");
  expect(calls.install).not.toHaveBeenCalled();
  act(() => useThreadsStore.setState({ byId: { a: { id: "a", status: "running" } as Thread } }));
  expect(screen.getByRole("dialog")).toHaveTextContent("A chat is in the middle of something");
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Stop and restart" })));
  expect(calls.install).toHaveBeenCalledOnce();
});

it("leads to the install page when it cannot do it itself, and says what it refused", async () => {
  await show();
  tell({ stage: "by_hand", version: "0.2.0" });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Open the install page" })));
  expect(calls.install).toHaveBeenCalledOnce();
  tell({ stage: "refused", version: "0.2.0" });
  expect(screen.getByRole("status")).toHaveTextContent("isn't signed by the maker of this app");
});

it("is told of at the top as well, where there is no sidebar", async () => {
  await show();
  expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
  tell({ stage: "ready", version: "0.5.0" });
  fireEvent.click(screen.getByRole("button", { name: "Update" }));
  expect(open).toHaveBeenCalledOnce();
  expect(calls.install).not.toHaveBeenCalled();
});

it("shows nothing in a browser tab", async () => {
  Reflect.deleteProperty(window, "__PP_SHELL__");
  await show();
  expect(document.querySelector("button")).toBeNull();
});
