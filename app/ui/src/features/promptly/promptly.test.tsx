import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import type { PpPromptlyState } from "@/lib/shell";
import { Sides } from "./index";

const base: PpPromptlyState = { showing: false, status: "none", server: null, signing_in_at: null, unread: 0 };
const calls = { state: vi.fn(), show: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), home: vi.fn(), reload: vi.fn(), answerDevice: vi.fn() };
const tell = (s: Partial<PpPromptlyState>) => act(() => void window.dispatchEvent(new CustomEvent("pp-shell:promptly", { detail: { ...base, ...s } })));
const show = () =>
  render(
    <TooltipProvider>
      <Sides>
        <button>In Projects</button>
      </Sides>
    </TooltipProvider>,
  );

beforeEach(() => {
  for (const f of Object.values(calls)) f.mockReset().mockResolvedValue(undefined);
  calls.state.mockResolvedValue(base);
  Object.defineProperty(window, "__PP_SHELL__", { configurable: true, value: { promptly: calls } });
});
afterEach(() => void Reflect.deleteProperty(window, "__PP_SHELL__"));

it("has no strip in a browser tab", () => {
  Reflect.deleteProperty(window, "__PP_SHELL__");
  show();
  expect(screen.getByText("In Projects")).toBeInTheDocument();
  expect(screen.queryByRole("group", { name: "Promptly or Projects" })).toBeNull();
});

it("switches through the shell, and keeps Projects as it was underneath", async () => {
  show();
  const kept = screen.getByText("In Projects");
  fireEvent.click(await screen.findByRole("radio", { name: /Promptly/ }));
  expect(calls.show).toHaveBeenCalledWith(true);
  tell({ showing: true });
  expect(screen.getByRole("heading", { name: "Open your Promptly" })).toBeInTheDocument();
  expect(screen.getByText("In Projects")).toBe(kept);
  fireEvent.click(screen.getByRole("radio", { name: /Projects/ }));
  expect(calls.show).toHaveBeenLastCalledWith(false);
});

it("shows its own settings when Promptly's lead there", async () => {
  show();
  await screen.findByRole("radio", { name: /Promptly/ });
  tell({ showing: true });
  act(() => void window.dispatchEvent(new CustomEvent("pp-shell:settings", { detail: "browser" })));
  expect(location.hash).toBe("#/settings/browser");
  expect(calls.show).toHaveBeenLastCalledWith(false);
});

it("asks for the address and says why it did not work", async () => {
  show();
  await screen.findByRole("radio", { name: /Promptly/ });
  tell({ showing: true });
  calls.connect.mockRejectedValueOnce("Something answered at that address, but it isn't Promptly.");
  fireEvent.change(screen.getByLabelText("Address"), { target: { value: "example.org" } });
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(await screen.findByText(/it isn't Promptly/)).toBeInTheDocument();
  expect(calls.connect).toHaveBeenCalledWith("example.org");
});

it("says when the server is out of reach, and what came up on the other side", async () => {
  show();
  await screen.findByRole("radio", { name: /Promptly/ });
  tell({ status: "ready", server: "home.example.org", unread: 3 });
  expect(screen.getByRole("radio", { name: /3 things unread/ })).toBeInTheDocument();
  tell({ showing: true, status: "unreachable", server: "home.example.org" });
  expect(screen.getByText("home.example.org")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(calls.reload).toHaveBeenCalled());
});

it("asks about a device that wants the projects, also while Promptly covers the page", async () => {
  show();
  await screen.findByRole("radio", { name: /Promptly/ });
  const lend = { state: "on" as const, username: "sam", ended: null, agents: [], projects: { on: true, devices: [], asking: { id: "d1", name: "Pixel 8", code: "4821" } } };
  tell({ showing: true, status: "ready", lend });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "See" }));
  expect(calls.show).toHaveBeenLastCalledWith(false);
  tell({ showing: false, lend });
  expect(screen.getByRole("dialog", { name: "Let Pixel 8 open your projects?" })).toHaveTextContent("4821");
  // Not at once: it may have come up right under a click that was meant for something else.
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Let it in" })));
  expect(calls.answerDevice).not.toHaveBeenCalled();
  await waitFor(() => expect((screen.getByRole("button", { name: "Let it in" }) as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Let it in" })));
  expect(calls.answerDevice).toHaveBeenCalledWith("d1", true);
});

it("has no Projects while that is turned off, and its settings within reach", async () => {
  show();
  await screen.findByRole("radio", { name: /Promptly/ });
  tell({ showing: true, projects_on: false });
  expect(screen.queryByRole("radio", { name: /Projects/ })).toBeNull();
  const gear = screen.getByRole("button", { name: "The app's settings" });
  expect(gear).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(gear);
  expect(calls.show).toHaveBeenLastCalledWith(false);
  expect(window.location.hash).toBe("#/settings/general");
  tell({ showing: false, projects_on: false });
  expect(screen.getByRole("button", { name: "The app's settings" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("radio", { name: /Promptly/ })).toHaveAttribute("aria-checked", "false");
});

it("has no switch in a window for one side, and a way back from the settings", async () => {
  Object.defineProperty(window, "__PP_ONLY__", { configurable: true, value: "promptly" });
  try {
    show();
    await waitFor(() => expect(calls.state).toHaveBeenCalled());
    tell({ showing: true, status: "ready", apart: ["promptly"] });
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByText("Promptly", { selector: ".only *" })).toBeInTheDocument();
    tell({ showing: false, status: "ready", apart: ["promptly"] });
    fireEvent.click(screen.getByRole("button", { name: "Back to Promptly" }));
    expect(calls.show).toHaveBeenLastCalledWith(true);
  } finally {
    Reflect.deleteProperty(window, "__PP_ONLY__");
  }
});

it("brings a side's own window forward from the switch", async () => {
  const apart = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(window, "__PP_SHELL__", { configurable: true, value: { promptly: calls, apart } });
  show();
  await screen.findByRole("radio", { name: /Promptly/ });
  tell({ apart: ["projects"] });
  const projects = screen.getByRole("radio", { name: /Projects/ });
  expect(projects).toHaveAttribute("title", "In a window of its own");
  fireEvent.click(projects);
  expect(apart).toHaveBeenCalledWith("projects");
});
