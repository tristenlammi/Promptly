import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { usePromptlyStore } from "@/features/promptly";
import { useThere } from "@/features/there";
import type { PpLend } from "@/lib/shell";
import { LendModels } from "./LendModels";

const calls = { lend: vi.fn(), lendEnd: vi.fn(), lendAgent: vi.fn(), projects: vi.fn(), removeDevice: vi.fn(), booking: vi.fn() };
const lend: PpLend = {
  state: "off",
  username: null,
  ended: null,
  agents: [
    { id: "claude", name: "Claude Code", on: true, ready: true },
    { id: "antigravity", name: "Antigravity CLI", on: false, ready: false },
  ],
};
const stand = (l?: Partial<PpLend>) =>
  act(() => usePromptlyStore.setState({ state: { showing: false, status: "ready", server: "home.example.org", signing_in_at: null, unread: 0, lend: l && { ...lend, ...l } } }));
const show = () =>
  render(
    <TooltipProvider>
      <LendModels />
    </TooltipProvider>,
  );

beforeEach(() => {
  for (const f of Object.values(calls)) f.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(window, "__PP_SHELL__", { configurable: true, value: { promptly: calls } });
});
afterEach(() => {
  Reflect.deleteProperty(window, "__PP_SHELL__");
  usePromptlyStore.setState({ state: null });
});

it("turns on, shows the code to compare, and turns off", async () => {
  stand({});
  show();
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Connect" })));
  expect(calls.lend).toHaveBeenCalledOnce();
  stand({ state: "asking", code: "ABCD-EFGH" });
  expect(screen.getByText(/ABCD-EFGH/)).toBeInTheDocument();
  stand({ state: "on", username: "sam" });
  expect(screen.getByText(/On, for sam/)).toBeInTheDocument();
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Disconnect" })));
  expect(calls.lendEnd).toHaveBeenCalledOnce();
});

it("lends each agent by its own switch, and says what Google's terms say", async () => {
  stand({});
  show();
  expect(screen.getByRole("switch", { name: "Claude Code in Promptly" })).toBeChecked();
  expect(screen.getByText(/Google's terms/)).toBeInTheDocument();
  await act(async () => void fireEvent.click(screen.getByRole("switch", { name: "Antigravity CLI in Promptly" })));
  expect(calls.lendAgent).toHaveBeenCalledWith("antigravity", true);
});

it("opens the projects to other devices, and takes one away again", async () => {
  const projects = { on: false, devices: [], asking: null };
  stand({ projects });
  show();
  // Only once the computer is connected.
  expect(screen.queryByRole("switch", { name: "Open these projects in Promptly" })).toBeNull();
  stand({ state: "on", projects });
  await act(async () => void fireEvent.click(screen.getByRole("switch", { name: "Open these projects in Promptly" })));
  expect(calls.projects).toHaveBeenCalledWith(true);
  stand({ state: "on", projects: { on: true, asking: null, devices: [{ id: "d1", name: "Pixel 8", allowed: 1, used: 1 }] } });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Remove Pixel 8" })));
  expect(calls.removeDevice).toHaveBeenCalledWith("d1");
});

it("is not there without a server that can be asked", () => {
  stand();
  const { container } = show();
  expect(container).toBeEmptyDOMElement();
});

it("offers to let in the computers that let this one in", async () => {
  const there = vi.fn(async (op: string, args?: Record<string, unknown>) => op === "may_let_back" && args?.computer === "7");
  Object.defineProperty(window, "__PP_SHELL__", { configurable: true, value: { promptly: { ...calls, there } } });
  const one = { standing: "on" as const, since: null, projects: [], threads: [] };
  act(() => useThere.setState({ computers: [{ ...one, id: "7", name: "Home PC" }, { ...one, id: "8", name: "Attic" }] as never }));
  stand({ state: "on", projects: { on: false, devices: [], asking: null } });
  show();
  await act(async () => {});
  expect(screen.queryByText(/open them too/)).toBeNull();
  stand({ state: "on", projects: { on: true, devices: [], asking: null } });
  expect(await screen.findByText("Let Home PC open them too?")).toBeInTheDocument();
  expect(screen.queryByText(/Attic/)).toBeNull();
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Let it in" })));
  expect(there).toHaveBeenCalledWith("let_back", { computer: "7" });
  act(() => useThere.setState({ computers: [] }));
});

it("books from this computer once that is turned on, and leads to what is missing", async () => {
  const booking = { can: true, on: false, logins: true, working: false };
  stand({ booking });
  show();
  const main = () => screen.getByRole("switch", { name: "Book appointments from this computer" });
  expect(main()).not.toBeChecked();
  expect(screen.queryByRole("switch", { name: "Use my saved logins" })).toBeNull();
  await act(async () => void fireEvent.click(main()));
  expect(calls.booking).toHaveBeenCalledWith("on", { on: true });
  // It is turned on, and the server can't reach this computer yet.
  stand({ booking: { ...booking, on: true } });
  expect(screen.getByText("One more step")).toBeInTheDocument();
  const connect = screen.getAllByRole("button", { name: "Connect" });
  await act(async () => void fireEvent.click(connect[connect.length - 1]!));
  expect(calls.lend).toHaveBeenCalledOnce();
  stand({ state: "on", booking: { ...booking, on: true } });
  expect(screen.queryByText("One more step")).toBeNull();
  await act(async () => void fireEvent.click(screen.getByRole("switch", { name: "Use my saved logins" })));
  expect(calls.booking).toHaveBeenCalledWith("logins", { on: false });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Clear" })));
  expect(calls.booking).toHaveBeenCalledWith("forget");
  stand({ state: "on", booking: { ...booking, on: true, working: true } });
  expect(screen.getByRole("button", { name: "Clear" })).toBeDisabled();
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Show" })));
  expect(calls.booking).toHaveBeenCalledWith("show");
  // An app that can't book says nothing of it.
  stand({ state: "on", booking: { ...booking, can: false } });
  expect(screen.queryByText("Book appointments from this computer")).toBeNull();
});
