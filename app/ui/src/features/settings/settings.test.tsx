import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeController } from "@/app/ThemeController";
import { TooltipProvider, Toaster } from "@/components/ui";
import { registerCommand } from "@/lib/commands";
import { EngineError } from "@/lib/engine";
import { registerActions } from "@/lib/keys";
import type { ProviderInfo } from "@/protocol";
import { usePromptlyStore } from "@/features/promptly";
import { loadProviders, useProvidersStore } from "@/stores";
import { useThreadsStore } from "@/stores/threads";
import { setupMockEngine } from "@/test/mockEngine";
import { SettingsPage } from ".";
import { compactMark } from "./GeneralSection";

let env: Awaited<ReturnType<typeof setupMockEngine>>;

function page(section: string): ReactNode {
  return (
    <TooltipProvider>
      <ThemeController />
      <SettingsPage section={section} />
      <Toaster />
    </TooltipProvider>
  );
}

/** Makes the next `settings.update` calls fail with a sentence. */
function failSettings(message: string) {
  const real = env.engine.call.bind(env.engine);
  vi.spyOn(env.engine, "call").mockImplementation(((method: string, params: never, options: never) =>
    method === "settings.update"
      ? Promise.reject(new EngineError({ code: "io", message }))
      : real(method as never, params, options)) as never);
}

function provider(over: Partial<ProviderInfo> & { id: string; name: string }): ProviderInfo {
  return {
    installed: true,
    version: "1.0.0",
    path: "/bin/x",
    auth: { status: "signed_in", account: "me@example.com", plan: "Pro", method: "subscription" },
    models: [],
    capabilities: {
      plan_mode: false,
      approvals: false,
      questions: false,
      images: false,
      resume: false,
      interrupt: false,
      slash_commands: [],
      mcp: false,
      sub_agents: false, side_chat: false, goals: false, mcp_settings: false, fork: false, permission_rules: false, agent_preview: false, custom_agents: false, team_lead: false, hooks: false, steer: false,
    },
    install_hint: null,
    sign_in_hint: null,
    problem: null,
    ...over,
  };
}

beforeEach(async () => {
  env = await setupMockEngine();
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  delete (window as unknown as { __PP_SHELL__?: unknown }).__PP_SHELL__;
  env.stop();
});

describe("sections", () => {
  it("lists the sections and shows General for an unknown one", async () => {
    render(page("nope"));
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    const app = within(nav).getByRole("region", { name: "App" });
    for (const name of ["General", "Providers", "Appearance", "Privacy", "About"]) expect(within(app).getByRole("link", { name })).toBeInTheDocument();
    expect(within(within(nav).getByRole("region", { name: "Projects" })).getByRole("link", { name: "Keyboard" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "General" })).toBeInTheDocument();
    expect(within(app).getByRole("link", { name: "General" })).toHaveAttribute("aria-current", "page");
  });

  it("shows each of the other sections", () => {
    for (const [section, title] of [
      ["providers", "Providers"],
      ["appearance", "Appearance"],
      ["projects", "General"],
      ["projects-look", "Appearance"],
      ["keyboard", "Keyboard"],
      ["privacy", "Privacy"],
      ["about", "About"],
    ] as const) {
      const { unmount } = render(page(section));
      expect(screen.getByRole("heading", { level: 1, name: title })).toBeInTheDocument();
      unmount();
    }
  });
});

describe("General", () => {
  it("saves a switch as a merge patch and keeps it", async () => {
    const user = userEvent.setup();
    const { unmount } = render(page("projects"));
    const sw = await screen.findByRole("switch", { name: "New chats get their own worktree" });
    expect(sw).not.toBeChecked();
    await user.click(sw);
    await waitFor(() => expect(env.engine.data.settings.worktree_by_default).toBe(true));
    expect(sw).toBeChecked();
    unmount();
    render(page("general"));
    await user.click(await screen.findByRole("switch", { name: "Notifications" }));
    await waitFor(() => expect(env.engine.data.settings.notifications).toBe(false));
  });

  it("a slider from 150k to 1m says when a long chat is compacted, and saves when it is let go", async () => {
    render(page("projects"));
    const slider = await screen.findByRole("slider", { name: "Compact long conversations" });
    expect(slider).toHaveAttribute("min", "150000");
    expect(slider).toHaveAttribute("max", "1000000");
    expect(slider).toHaveValue("150000");
    expect(screen.getByText("150k")).toBeInTheDocument();
    fireEvent.change(slider, { target: { value: "400000" } });
    expect(screen.getByText("400k")).toBeInTheDocument();
    // Still being dragged: nothing is saved yet.
    expect(env.engine.data.settings.compact_at_tokens).toBe(150000);
    fireEvent.pointerUp(slider);
    await waitFor(() => expect(env.engine.data.settings.compact_at_tokens).toBe(400000));
    fireEvent.change(slider, { target: { value: "1000000" } });
    expect(screen.getByText("1m")).toBeInTheDocument();
    expect(compactMark(60)).toBe(150000);
    expect(compactMark(5_000_000)).toBe(1000000);
  });

  it("keeping the computer awake can be turned off, and what a mid-turn message does can be chosen", async () => {
    const user = userEvent.setup();
    const { unmount } = render(page("general"));
    const sw = await screen.findByRole("switch", { name: "Keep the computer awake while agents work" });
    expect(sw).toBeChecked();
    await user.click(sw);
    await waitFor(() => expect(env.engine.data.settings.keep_awake).toBe(false));
    unmount();
    render(page("projects"));
    await user.click(await screen.findByRole("radio", { name: "Send now" }));
    await waitFor(() => expect((env.engine.data.settings.ui as { composer?: { steerFirst?: boolean } }).composer?.steerFirst).toBe(true));
  });

  it("puts the value back and shows the engine's sentence when saving fails", async () => {
    const user = userEvent.setup();
    render(page("projects"));
    const sw = await screen.findByRole("switch", { name: "New chats get their own worktree" });
    failSettings("The disk is full.");
    await user.click(sw);
    expect(await screen.findByText("The disk is full.")).toBeInTheDocument();
    await waitFor(() => expect(sw).not.toBeChecked());
    expect(env.engine.data.settings.worktree_by_default).toBe(false);
  });

  it("chooses the default agent (installed ones only) and then its model and effort", async () => {
    const user = userEvent.setup();
    render(page("projects"));
    await user.click(await screen.findByRole("combobox", { name: "Agent for new chats" }));
    const options = await screen.findAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["Ask each time", "Claude Code", "Codex", "OpenCode", "Demo agent"]);
    await user.click(screen.getByRole("option", { name: "Claude Code" }));
    await waitFor(() => expect(env.engine.data.settings.default_provider).toBe("claude"));

    await user.click(screen.getByRole("combobox", { name: "Model" }));
    await user.click(await screen.findByRole("option", { name: "Claude Sonnet" }));
    await waitFor(() => expect(env.engine.data.settings.default_model).toBe("claude-sonnet-4-5"));

    await user.click(screen.getByRole("combobox", { name: "Thinking effort" }));
    // Sonnet takes low, medium and high.
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual(["The model's default", "Low", "Medium", "High"]);
    await user.click(screen.getByRole("option", { name: "High" }));
    await waitFor(() => expect(env.engine.data.settings.default_effort).toBe("high"));
  });

  it("saves mode, and confirms before full access", async () => {
    const user = userEvent.setup();
    render(page("projects"));
    await user.click(await screen.findByRole("radio", { name: "Plan" }));
    await waitFor(() => expect(env.engine.data.settings.default_mode).toBe("plan"));

    await user.click(screen.getByRole("radio", { name: "Supervised" }));
    await waitFor(() => expect(env.engine.data.settings.default_access).toBe("supervised"));

    await user.click(screen.getByRole("radio", { name: "Full access" }));
    const dialog = await screen.findByRole("dialog", { name: "Give new chats full access?" });
    expect(env.engine.data.settings.default_access).toBe("supervised");
    await user.click(within(dialog).getByRole("button", { name: "Use full access" }));
    await waitFor(() => expect(env.engine.data.settings.default_access).toBe("full_access"));
    expect(screen.getByText(/without asking/)).toHaveClass("text-warning-text");
  });

  it("declining the full access confirmation changes nothing", async () => {
    const user = userEvent.setup();
    render(page("projects"));
    await user.click(await screen.findByRole("radio", { name: "Full access" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(env.engine.data.settings.default_access).toBe("auto_edit");
  });

  it("picks a known editor, or a custom command that is saved when you leave the field", async () => {
    const user = userEvent.setup();
    render(page("projects"));
    await user.click(await screen.findByRole("combobox", { name: "Editor" }));
    await user.click(await screen.findByRole("option", { name: "Zed" }));
    await waitFor(() => expect(env.engine.data.settings.editor).toBe("zed"));

    await user.click(screen.getByRole("combobox", { name: "Editor" }));
    await user.click(await screen.findByRole("option", { name: "Custom command" }));
    const field = await screen.findByRole("textbox", { name: "Command" });
    expect(screen.getByText("{line}")).toBeInTheDocument();
    await user.click(field);
    await user.paste("mine {file}:{line}");
    expect(env.engine.data.settings.editor).toBe("zed");
    fireEvent.blur(field);
    await waitFor(() => expect(env.engine.data.settings.editor).toBe("mine {file}:{line}"));
  });

  it("tests the editor by opening the open project's folder with it", async () => {
    const user = userEvent.setup();
    render(page("projects"));
    await user.click(await screen.findByRole("combobox", { name: "Editor" }));
    await user.click(await screen.findByRole("option", { name: "VS Code" }));
    await waitFor(() => expect(env.engine.data.settings.editor).toBe("vscode"));
    const spy = vi.spyOn(env.engine, "call");
    const test = screen.getByRole("button", { name: "Test" });
    await waitFor(() => expect(test).toBeEnabled());
    await user.click(test);
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        "files.open",
        expect.objectContaining({ path: "", with: "editor", editor: "vscode", workspace: expect.objectContaining({ kind: "project" }) }),
        undefined,
      ),
    );
  });

  it("shows Open at sign-in only inside the desktop app, and saves it through the shell", async () => {
    const { unmount } = render(page("general"));
    await screen.findByRole("switch", { name: "Notifications" });
    expect(screen.queryByRole("switch", { name: "Open at sign-in" })).not.toBeInTheDocument();
    unmount();

    const set = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, "__PP_SHELL__", {
      configurable: true,
      value: { getOpenAtLogin: () => Promise.resolve(false), setOpenAtLogin: set, pickFolder: vi.fn() },
    });
    const user = userEvent.setup();
    render(page("general"));
    const sw = await screen.findByRole("switch", { name: "Open at sign-in" });
    await waitFor(() => expect(sw).toBeEnabled());
    await user.click(sw);
    expect(set).toHaveBeenCalledWith(true);
    expect(sw).toBeChecked();
  });

  it("puts Open at sign-in back when the shell refuses", async () => {
    Object.defineProperty(window, "__PP_SHELL__", {
      configurable: true,
      value: {
        getOpenAtLogin: () => Promise.resolve(false),
        setOpenAtLogin: () => Promise.reject("The system refused."),
        pickFolder: vi.fn(),
      },
    });
    const user = userEvent.setup();
    render(page("general"));
    const sw = await screen.findByRole("switch", { name: "Open at sign-in" });
    await waitFor(() => expect(sw).toBeEnabled());
    await user.click(sw);
    expect(await screen.findByText("The system refused.")).toBeInTheDocument();
    await waitFor(() => expect(sw).not.toBeChecked());
  });
});

describe("Providers", () => {
  it("shows a card for each state with its hints", async () => {
    render(page("providers"));
    const claude = await screen.findByRole("region", { name: "Claude Code" });
    expect(within(claude).getByText("Ready")).toBeInTheDocument();
    expect(within(claude).getByText("2.4.1")).toBeInTheDocument();
    expect(within(claude).getByText("/home/sam/.local/bin/claude")).toBeInTheDocument();
    expect(within(claude).getByText(/sam@example.com, Max/)).toBeInTheDocument();
    expect(within(claude).getByText(/Claude Opus \(default\)/)).toBeInTheDocument();

    const codex = screen.getByRole("region", { name: "Codex" });
    expect(within(codex).getByText("Needs sign-in")).toBeInTheDocument();
    expect(within(codex).getByText("codex login")).toBeInTheDocument();
    expect(within(codex).getByRole("button", { name: /Copy command/ })).toBeInTheDocument();

    const copilot = screen.getByRole("region", { name: "GitHub Copilot CLI" });
    expect(within(copilot).getByText("Not installed")).toBeInTheDocument();
    expect(within(copilot).getByText("npm install -g @github/copilot")).toBeInTheDocument();
    expect(within(copilot).getByRole("button", { name: "Documentation" })).toBeInTheDocument();
    expect(screen.getByText(/never sees or stores a password, key or token/)).toBeInTheDocument();
  });

  it("warns that an API key is billed to the key, and shows a problem", async () => {
    useProvidersStore.setState({
      status: "ready",
      providers: [
        provider({ id: "claude", name: "Claude Code", auth: { status: "signed_in", account: null, plan: "API key", method: "api_key" } }),
        provider({ id: "codex", name: "Codex", problem: "This version of Codex is too old." }),
      ],
    });
    render(page("providers"));
    const claude = await screen.findByRole("region", { name: "Claude Code" });
    expect(within(claude).getByText(/billed to that key, not to a subscription plan/)).toBeInTheDocument();
    const codex = screen.getByRole("region", { name: "Codex" });
    expect(within(codex).getByText("Can't be used")).toBeInTheDocument();
    expect(within(codex).getByText("This version of Codex is too old.")).toBeInTheDocument();
  });

  it("shows rate-limit windows when known", async () => {
    render(page("providers"));
    await screen.findByRole("region", { name: "Claude Code" });
    // What the page asks for itself, which would otherwise come after what is set here.
    await screen.findByText("34% used");
    useProvidersStore.setState({
      limits: { claude: { provider_id: "claude", windows: [{ label: "5 hours", used_percent: 42, status: null, resets_at: Date.now() + 3_600_000, models: [] }] } },
    });
    expect(await screen.findByText("42% used")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "5 hours used" })).toHaveAttribute("aria-valuenow", "42");
  });

  it("Check again asks the engine to look again, with progress", async () => {
    const user = userEvent.setup();
    render(page("providers"));
    await screen.findByRole("region", { name: "Claude Code" });
    const spy = vi.spyOn(env.engine, "call");
    // The engine now finds Copilot installed.
    env.engine.data.providers = env.engine.data.providers.map((p) => (p.id === "copilot" ? { ...p, installed: true, install_hint: null } : p));
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(spy).toHaveBeenCalledWith("providers.refresh", {}, expect.anything());
    await waitFor(() => expect(within(screen.getByRole("region", { name: "GitHub Copilot CLI" })).queryByText("Not installed")).not.toBeInTheDocument());
  });

  it("says when a newer version is out, and updates the agent", async () => {
    const user = userEvent.setup();
    const update = { version: "2.5.0", can_update: true };
    env.engine.data.providers = env.engine.data.providers.map((p) =>
      p.id === "claude" ? { ...p, update } : p.id === "opencode" ? { ...p, update: { version: "0.16.0", can_update: false } } : p,
    );
    await loadProviders();
    render(page("providers"));
    const claude = await screen.findByRole("region", { name: "Claude Code" });
    expect(within(claude).getByText("Version 2.5.0 is out")).toBeInTheDocument();
    expect(within(claude).getByText(/You have 2\.4\.1/)).toBeInTheDocument();
    // One that the app can't update says so, without a button.
    const opencode = screen.getByRole("region", { name: "OpenCode" });
    expect(within(opencode).getByText(/the way you installed it/)).toBeInTheDocument();
    expect(within(opencode).queryByRole("button", { name: "Update" })).toBeNull();
    await user.click(within(claude).getByRole("button", { name: "Update" }));
    await waitFor(() => expect(within(claude).queryByText("Version 2.5.0 is out")).toBeNull(), { timeout: 4000 });
    expect(within(claude).getByText("2.5.0")).toBeInTheDocument();
  });

  it("Run in terminal calls terminal.run with the project's workspace", async () => {
    const run = vi.fn();
    const off = registerCommand({ id: "terminal.run", title: "Run in terminal", run });
    try {
      const user = userEvent.setup();
      render(page("providers"));
      const codex = await screen.findByRole("region", { name: "Codex" });
      const button = await within(codex).findByRole("button", { name: "Run in terminal" });
      await user.click(button);
      expect(run).toHaveBeenCalledWith({
        workspace: { kind: "project", project_id: expect.any(String) },
        command: "codex login",
        title: "Sign in to Codex",
      });
    } finally {
      off();
    }
  });

  it("falls back to copying when the terminal command is not there", async () => {
    render(page("providers"));
    const codex = await screen.findByRole("region", { name: "Codex" });
    expect(within(codex).queryByRole("button", { name: "Run in terminal" })).not.toBeInTheDocument();
    expect(within(codex).getByText(/terminal is not available here/)).toBeInTheDocument();
    expect(within(codex).getByRole("button", { name: /Copy command/ })).toBeInTheDocument();
  });

  it("offers copy only when no project is open", async () => {
    await env.engine.call("projects.list", {});
    env.stop();
    env = await setupMockEngine({ seed: false });
    const off = registerCommand({ id: "terminal.run", title: "Run in terminal", run: () => {} });
    try {
      render(page("providers"));
      const codex = await screen.findByRole("region", { name: "Codex" });
      expect(within(codex).queryByRole("button", { name: "Run in terminal" })).not.toBeInTheDocument();
      expect(within(codex).getByText(/Open a project to run this/)).toBeInTheDocument();
    } finally {
      off();
    }
  });
});

describe("Appearance", () => {
  it("switches the theme at once and saves it", async () => {
    const user = userEvent.setup();
    render(page("appearance"));
    await user.click(await screen.findByRole("radio", { name: "Dark" }));
    await waitFor(() => expect(env.engine.data.settings.theme).toBe("dark"));
    expect(document.documentElement.dataset.theme).toBe("dark");
    await user.click(screen.getByRole("radio", { name: "Light" }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));
  });

  it("saves code font size and diff layout inside ui.appearance without losing other ui keys", async () => {
    env.engine.data.settings.ui = { layout: { sidebarWidth: 300 } };
    const user = userEvent.setup();
    render(page("projects-look"));
    await user.click(await screen.findByRole("combobox", { name: "Code font size" }));
    await user.click(await screen.findByRole("option", { name: "15 px" }));
    await user.click(screen.getByRole("radio", { name: "Side by side" }));
    await waitFor(() =>
      expect(env.engine.data.settings.ui).toEqual({ layout: { sidebarWidth: 300 }, appearance: { codeFontSize: 15, diffMode: "split" } }),
    );
    expect(screen.getByLabelText("Code font preview")).toHaveStyle({ fontSize: "15px" });
  });
});

describe("Keyboard", () => {
  beforeEach(() => {
    registerActions([{ id: "test.alpha", title: "Alpha thing", defaultChord: "mod+shift+0", group: "Testing" }]);
  });

  const press = (init: KeyboardEventInit) => fireEvent.keyDown(document.body, init);

  it("lists actions in groups and filters them", async () => {
    const user = userEvent.setup();
    render(page("keyboard"));
    expect(screen.getByRole("region", { name: "Testing" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "View" })).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Search shortcuts" }), "alpha");
    expect(screen.getByText("Alpha thing")).toBeInTheDocument();
    expect(screen.queryByText("Toggle sidebar")).not.toBeInTheDocument();
  });

  it("records a new chord into Settings.keybindings", async () => {
    const user = userEvent.setup();
    render(page("keyboard"));
    await user.click(screen.getByRole("button", { name: "Change shortcut for Alpha thing" }));
    expect(screen.getByText("Press the new keys…")).toBeInTheDocument();
    press({ key: "Control", code: "ControlLeft", ctrlKey: true });
    press({ key: "8", code: "Digit8", ctrlKey: true, altKey: true });
    await waitFor(() => expect(env.engine.data.settings.keybindings).toEqual({ "test.alpha": "mod+alt+8" }));
    expect(screen.queryByText("Press the new keys…")).not.toBeInTheDocument();
  });

  it("asks for a modifier, and Esc cancels", async () => {
    const user = userEvent.setup();
    render(page("keyboard"));
    await user.click(screen.getByRole("button", { name: "Change shortcut for Alpha thing" }));
    press({ key: "q", code: "KeyQ" });
    expect(screen.getByText(/Hold Ctrl or Alt/)).toBeInTheDocument();
    press({ key: "Escape", code: "Escape" });
    expect(screen.queryByText("Press the new keys…")).not.toBeInTheDocument();
    expect(env.engine.data.settings.keybindings).toEqual({});
  });

  it("flags a conflict and only saves when told to", async () => {
    const user = userEvent.setup();
    render(page("keyboard"));
    await user.click(screen.getByRole("button", { name: "Change shortcut for Alpha thing" }));
    press({ key: "k", code: "KeyK", ctrlKey: true }); // the command palette's chord
    const alert = await screen.findByRole("alert", { name: "Shortcut conflict" });
    expect(alert).toHaveTextContent("already used by Command palette");
    expect(env.engine.data.settings.keybindings).toEqual({});
    await user.click(within(alert).getByRole("button", { name: "Use it anyway" }));
    await waitFor(() => expect(env.engine.data.settings.keybindings).toEqual({ "test.alpha": "mod+k" }));
    // Both rows now carry the warning.
    expect((await screen.findAllByText(/Same keys as/)).length).toBe(2);
  });

  it("can drop a conflict, reset one action and reset all", async () => {
    const user = userEvent.setup();
    await env.engine.call("settings.update", { patch: { keybindings: { "test.alpha": "mod+alt+8", "app.toggleSidebar": "mod+alt+7" } } });
    render(page("keyboard"));
    const resetAlpha = await screen.findByRole("button", { name: "Reset shortcut for Alpha thing" });
    await waitFor(() => expect(resetAlpha).toBeEnabled());
    await user.click(resetAlpha);
    await waitFor(() => expect(env.engine.data.settings.keybindings).toEqual({ "app.toggleSidebar": "mod+alt+7" }));
    await user.click(screen.getByRole("button", { name: "Reset all" }));
    await waitFor(() => expect(env.engine.data.settings.keybindings).toEqual({}));
  });

  it("unbinds with an empty chord, and recording the default again removes the override", async () => {
    const user = userEvent.setup();
    render(page("keyboard"));
    await user.click(screen.getByRole("button", { name: "Remove shortcut for Alpha thing" }));
    await waitFor(() => expect(env.engine.data.settings.keybindings).toEqual({ "test.alpha": "" }));
    await user.click(screen.getByRole("button", { name: "Change shortcut for Alpha thing" }));
    press({ key: "0", code: "Digit0", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(env.engine.data.settings.keybindings).toEqual({}));
  });
});

describe("Privacy and About", () => {
  it("states what the app does not do and where the data lives", async () => {
    render(page("privacy"));
    expect(screen.getByText(/no telemetry and no analytics/i)).toBeInTheDocument();
    expect(screen.getByText(/no account with us/i)).toBeInTheDocument();
    expect(await screen.findByText("/home/sam/.local/share/promptly")).toBeInTheDocument();
  });

  it("shows version, platform and the data folder", async () => {
    render(page("about"));
    expect(await screen.findByText("0.1.0-mock")).toBeInTheDocument();
    expect(screen.getByText("Linux")).toBeInTheDocument();
    expect(screen.getByText("~/.local/share/promptly")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /http/ })).not.toBeInTheDocument();
  });
});

describe("Projects turned on or off", () => {
  const calls = { state: vi.fn().mockResolvedValue(null), useProjects: vi.fn().mockResolvedValue(undefined), show: vi.fn() };
  const tell = (on: boolean) => usePromptlyStore.setState({ state: { showing: false, status: "none", server: null, signing_in_at: null, unread: 0, projects_on: on } });
  beforeEach(() => void Object.defineProperty(window, "__PP_SHELL__", { configurable: true, value: { promptly: calls, getOpenAtLogin: () => Promise.resolve(false) } }));
  afterEach(() => {
    Reflect.deleteProperty(window, "__PP_SHELL__");
    act(() => usePromptlyStore.setState({ state: null }));
    calls.useProjects.mockClear();
  });

  it("leaves only the app's own settings while it is off", async () => {
    tell(false);
    render(page("team"));
    const nav = await screen.findByRole("navigation", { name: "Settings sections" });
    expect(within(nav).getAllByRole("link").map((a) => a.textContent)).toEqual(["General", "Appearance", "Providers", "Privacy", "About"]);
    const it = await screen.findByRole("switch", { name: "Projects" });
    expect(it).not.toBeChecked();
    fireEvent.click(it);
    await waitFor(() => expect(calls.useProjects).toHaveBeenCalledWith(true));
  });

  it("is not turned off over work that is going on", async () => {
    tell(true);
    render(page("general"));
    const it = await screen.findByRole("switch", { name: "Projects" });
    const before = useThreadsStore.getState().byId;
    const one = Object.values(before)[0]!;
    act(() => useThreadsStore.setState({ byId: { [one.id]: { ...one, status: "running" } } }));
    fireEvent.click(it);
    expect(await screen.findByText("Projects is still at work")).toBeInTheDocument();
    expect(calls.useProjects).not.toHaveBeenCalled();
    act(() => useThreadsStore.setState({ byId: { [one.id]: { ...one, status: "idle" } } }));
    fireEvent.click(it);
    await waitFor(() => expect(calls.useProjects).toHaveBeenCalledWith(false));
  });
});
