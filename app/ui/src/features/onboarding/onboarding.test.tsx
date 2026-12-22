import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { registerCommand } from "@/lib/commands";
import type { ProviderInfo } from "@/protocol";
import { useProvidersStore } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { ProviderSetupCallout, Welcome } from ".";

let env: Awaited<ReturnType<typeof setupMockEngine>>;

const caps = {
  plan_mode: false,
  approvals: false,
  questions: false,
  images: false,
  resume: false,
  interrupt: false,
  slash_commands: [],
  mcp: false,
  sub_agents: false, side_chat: false, goals: false, mcp_settings: false, fork: false, permission_rules: false, agent_preview: false, custom_agents: false, team_lead: false, hooks: false, steer: false,
};

function agent(over: Partial<ProviderInfo> & { id: string; name: string }): ProviderInfo {
  return {
    installed: true,
    version: "1",
    path: "/bin/x",
    auth: { status: "signed_in", account: null, plan: null },
    models: [],
    capabilities: caps,
    install_hint: null,
    sign_in_hint: null,
    problem: null,
    ...over,
  };
}

const NOT_INSTALLED = agent({
  id: "codex",
  name: "Codex",
  installed: false,
  auth: { status: "unknown", account: null, plan: null },
  install_hint: { text: "Install Codex with npm.", command: "npm i -g codex", url: null },
});
const SIGNED_OUT = agent({
  id: "copilot",
  name: "GitHub Copilot CLI",
  auth: { status: "signed_out", account: null, plan: null },
  sign_in_hint: { text: "Sign in once.", command: "copilot login", url: null },
});

function setProviders(list: ProviderInfo[]) {
  useProvidersStore.setState({ providers: list, status: "ready" });
}

function ui() {
  return (
    <TooltipProvider>
      <Welcome />
    </TooltipProvider>
  );
}

beforeEach(async () => {
  env = await setupMockEngine({ seed: false });
  window.location.hash = "";
});
afterEach(() => {
  delete (window as unknown as { __PP_SHELL__?: unknown }).__PP_SHELL__;
  env.stop();
  window.location.hash = "";
});

describe("Welcome: your agents", () => {
  it("says plainly that an agent is needed when none is ready", async () => {
    setProviders([NOT_INSTALLED, SIGNED_OUT]);
    render(ui());
    expect(screen.getByText("You need at least one agent to get started")).toBeInTheDocument();
    expect(screen.getByText("Not installed")).toBeInTheDocument();
    expect(screen.getByText("Needs sign-in")).toBeInTheDocument();
    expect(screen.getByText("npm i -g codex")).toBeInTheDocument();
    expect(screen.getByText("copilot login")).toBeInTheDocument();
  });

  it("says so when no agent was found at all", () => {
    setProviders([]);
    render(ui());
    expect(screen.getByText("No agents were found on this computer")).toBeInTheDocument();
  });

  it("shows a ready agent without a warning", () => {
    setProviders([agent({ id: "claude", name: "Claude Code" }), NOT_INSTALLED]);
    render(ui());
    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(screen.queryByText("You need at least one agent to get started")).not.toBeInTheDocument();
  });

  it("labels the fake provider as the demo agent, which counts as ready", () => {
    setProviders([agent({ id: "fake", name: "Fake" })]);
    render(ui());
    expect(screen.getByText("Demo agent (no sign-in needed)")).toBeInTheDocument();
    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(screen.queryByText("You need at least one agent to get started")).not.toBeInTheDocument();
  });

  it("offers Run in terminal for a sign-in when the terminal is there, and Check again refreshes", async () => {
    const run = vi.fn();
    const off = registerCommand({ id: "terminal.run", title: "Run", run });
    try {
      // A project must exist to run in.
      await env.engine.call("projects.add", { path: "/home/sam/code/x", name: null });
      setProviders([SIGNED_OUT]);
      const user = userEvent.setup();
      render(ui());
      await user.click(await screen.findByRole("button", { name: "Run in terminal" }));
      expect(run).toHaveBeenCalledWith(expect.objectContaining({ command: "copilot login" }));
      const spy = vi.spyOn(env.engine, "call");
      await user.click(screen.getByRole("button", { name: "Check again" }));
      expect(spy).toHaveBeenCalledWith("providers.refresh", {}, expect.anything());
    } finally {
      off();
    }
  });

  it("offers copy only on the welcome screen when there is no project to run in", async () => {
    const off = registerCommand({ id: "terminal.run", title: "Run", run: () => {} });
    try {
      setProviders([SIGNED_OUT]);
      render(ui());
      expect(screen.queryByRole("button", { name: "Run in terminal" })).not.toBeInTheDocument();
      expect(screen.getByText(/Open a project to run this/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Copy command/ })).toBeInTheDocument();
    } finally {
      off();
    }
  });
});

describe("Welcome: open a project", () => {
  beforeEach(() => setProviders([agent({ id: "claude", name: "Claude Code" })]));

  it("in a browser: a path field that is focused; Enter adds the project and goes to it", async () => {
    const user = userEvent.setup();
    render(ui());
    const field = screen.getByRole("textbox", { name: "Folder path" });
    expect(field).toHaveFocus();
    await user.keyboard("/home/sam/code/new-app{Enter}");
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/p\//));
    expect(env.engine.data.projects.map((p) => p.path)).toEqual(["/home/sam/code/new-app"]);
  });

  it("does nothing on Enter with an empty field, and shows the engine's sentence for a bad path", async () => {
    const user = userEvent.setup();
    render(ui());
    expect(screen.getByRole("button", { name: "Open project" })).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(window.location.hash).toBe("");
    await user.keyboard("relative/path{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("full path");
    expect(window.location.hash).toBe("");
  });

  it("in the desktop app: the button is focused, asks the shell for a folder and adds it", async () => {
    const pickFolder = vi.fn().mockResolvedValue("/home/sam/code/picked");
    Object.defineProperty(window, "__PP_SHELL__", { configurable: true, value: { pickFolder, getOpenAtLogin: vi.fn(), setOpenAtLogin: vi.fn() } });
    const user = userEvent.setup();
    render(ui());
    expect(screen.queryByRole("textbox", { name: "Folder path" })).not.toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Choose a folder…" });
    expect(button).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(pickFolder).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/p\//));
    expect(env.engine.data.projects.map((p) => p.path)).toEqual(["/home/sam/code/picked"]);
  });

  it("stays put when the folder dialog is cancelled, and shows a refusal as it is", async () => {
    const pickFolder = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce("A folder dialog is already open.");
    Object.defineProperty(window, "__PP_SHELL__", { configurable: true, value: { pickFolder, getOpenAtLogin: vi.fn(), setOpenAtLogin: vi.fn() } });
    const user = userEvent.setup();
    render(ui());
    await user.click(screen.getByRole("button", { name: "Choose a folder…" }));
    await waitFor(() => expect(pickFolder).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(window.location.hash).toBe("");
    await user.click(screen.getByRole("button", { name: "Choose a folder…" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A folder dialog is already open.");
  });
});

describe("ProviderSetupCallout", () => {
  it("links to the providers settings when no agent is ready, and is silent otherwise", () => {
    setProviders([NOT_INSTALLED]);
    const { unmount } = render(<ProviderSetupCallout />);
    const link = screen.getByRole("link", { name: "Set up an agent" });
    expect(link).toHaveAttribute("href", "#/settings/providers");
    expect(within(link.closest("div")!.parentElement!).getByText(/No coding agent is ready yet/)).toBeInTheDocument();
    unmount();

    setProviders([agent({ id: "claude", name: "Claude Code" })]);
    const second = render(<ProviderSetupCallout />);
    expect(second.container).toBeEmptyDOMElement();
  });
});
