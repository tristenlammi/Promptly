import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { href, parseHash } from "@/app/router";
import { ProjectView } from "@/app/views";
import { TooltipProvider } from "@/components/ui";
import { addProject } from "@/features/sidebar/ops";
import type { Helper, MethodName, Project } from "@/protocol";
import { useProjectsStore, useProvidersStore, useSettingsStore } from "@/stores";
import { updateSettings } from "@/stores/settings";
import { defaultIssuesSetup } from "@/lib/engine/mock/projectSetup";
import { setupMockEngine } from "@/test/mockEngine";
import { buildRows, helperName, helperNameOk, planLimitText, PRESETS, slowAtText, suggestTeam, teamFromRows, withChange, withPreset } from "./model";
import { ProjectSetupPage } from "./ProjectSetupPage";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let calls: { method: string; params: Record<string, unknown> }[];

beforeEach(async () => {
  env = await setupMockEngine();
  calls = [];
  const original = env.engine.call.bind(env.engine);
  vi.spyOn(env.engine, "call").mockImplementation(((method: MethodName, params: never, options?: never) => {
    calls.push({ method, params: params as Record<string, unknown> });
    return original(method, params, options);
  }) as typeof env.engine.call);
  await waitFor(() => {
    expect(useProvidersStore.getState().status).toBe("ready");
    expect(useProjectsStore.getState().status).toBe("ready");
    expect(useSettingsStore.getState().settings).not.toBeNull();
  });
});

afterEach(() => {
  env.stop();
  vi.restoreAllMocks();
  window.location.hash = "";
});

/** A project just added: its setup has not been gone through. */
async function newProject(): Promise<Project> {
  const project = await env.engine.call("projects.add", { path: "/home/sam/code/fresh", name: null });
  await waitFor(() => expect(useProjectsStore.getState().projects.some((p) => p.id === project.id)).toBe(true));
  return project;
}

function open(projectId: string) {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <ProjectSetupPage projectId={projectId} />
    </TooltipProvider>,
  );
  return { user };
}

const lastUpdate = () => calls.filter((c) => c.method === "projects.update").at(-1)?.params;

describe("limits", () => {
  it("a named set gives its numbers, and a change by hand makes it custom", () => {
    const start = { preset: "balanced" as const, ...PRESETS.balanced };
    expect(withPreset(start, "light")).toEqual({ preset: "light", helpers_at_once: 1, model_choice: "cheapest", slow_at_percent: 60 });
    expect(withPreset(start, "balanced")).toEqual({ preset: "balanced", helpers_at_once: 2, model_choice: "cheapest", slow_at_percent: 80 });
    expect(withPreset(start, "all_out")).toEqual({ preset: "all_out", helpers_at_once: 6, model_choice: "strongest", slow_at_percent: 95 });
    // "Custom" keeps what was there.
    expect(withPreset(start, "custom")).toEqual({ ...start, preset: "custom" });
    expect(withChange(start, { helpers_at_once: 3 })).toEqual({ ...start, helpers_at_once: 3, preset: "custom" });
    // The limit for one plan is the person's own, whatever the preset.
    expect(withPreset({ ...start, plan_limit_percent: 5 }, "light")).toMatchObject({ preset: "light", plan_limit_percent: 5 });
    expect(planLimitText(0)).toBe("No limit");
    expect(planLimitText(5)).toBe("5% of a week");
    expect(slowAtText(80)).toBe("80% used");
    expect(slowAtText(100)).toBe("Never");
  });
});

describe("helper names", () => {
  it("come from the model, valid and not taken", () => {
    expect(helperName("claude-sonnet-4-5", "claude", [])).toBe("claude-sonnet");
    expect(helperName("anthropic/claude-sonnet-4-5", "opencode", ["claude-sonnet"])).toBe("claude-sonnet-2");
    expect(helperName("gpt-5-codex", "codex", [])).toBe("gpt-5-codex");
    expect(helperName(null, "copilot", [])).toBe("copilot");
    expect(helperName("4.5", "x", [])).toBe("4");
    for (const id of ["Claude_Opus 4.5!", "--", "a".repeat(80), "o3"]) expect(helperNameOk(helperName(id, "agent", []))).toBe(true);
  });

  it("keeps a helper that matches no listed model, as it was", () => {
    const old: Helper = { name: "old", provider_id: "copilot", model: "gemini-x", effort: null, description: "Reads a lot.", instructions: "Be brief.", own_copy: false };
    const rows = buildRows(useProvidersStore.getState().providers, [old]);
    expect(rows.filter((r) => r.checked).map((r) => r.was?.name)).toEqual(["old"]);
    expect(teamFromRows(rows)).toEqual([old]);
  });
});

describe("the team to start with", () => {
  const providers = () => useProvidersStore.getState().providers;
  const picked = (leader: string) =>
    suggestTeam(buildRows(providers(), []), providers(), leader)
      .filter((r) => r.checked)
      .map((r) => r.key);

  it("is an everyday and a strong model of the orchestrator's own agent, and nobody else's", () => {
    expect(picked("claude")).toEqual(["claude:claude-opus-4-5", "claude:claude-sonnet-4-5"]);
    // One that is not signed in can take no work.
    expect(picked("codex")).toEqual([]);
    expect(picked("nobody")).toEqual([]);
    const other = providers().find((p) => p.id === "opencode")!;
    expect(picked("opencode").every((k) => k.startsWith("opencode:"))).toBe(true);
    expect(picked("opencode").length).toBeGreaterThan(0);
    const plain = { ...other, models: other.models.map((m, i) => ({ ...m, id: `m${i}`, name: `M${i}`, is_default: false, description: null })) };
    const [one] = suggestTeam(buildRows([plain], []), [plain], "opencode").filter((r) => r.checked);
    expect(one).toMatchObject({ model: "m0", description: "General coding work" });
  });
});

describe("the route", () => {
  it("round-trips", () => {
    expect(href({ name: "project-setup", projectId: "p 1" })).toBe("#/p/p%201/setup");
    expect(parseHash("#/p/p%201/setup")).toEqual({ name: "project-setup", projectId: "p 1" });
    expect(parseHash("#/p/p%201")).toEqual({ name: "project", projectId: "p 1" });
  });

  it("a project just added opens on its setup", async () => {
    const project = await addProject("/home/sam/code/fresh");
    expect(project.setup.done).toBe(false);
    expect(window.location.hash).toBe(`#/p/${project.id}/setup`);
  });

  it("a project that is set up goes on to its Main chat", async () => {
    render(<ProjectView projectId="p-acme-web" />);
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/t\//));
    const route = parseHash(window.location.hash);
    const main = route.name === "thread" ? env.engine.data.threads.get(route.threadId)?.thread : undefined;
    expect(main).toMatchObject({ title: "Main", project_id: "p-acme-web" });
    // The same one the next time.
    expect((await env.engine.call("projects.main", { project_id: "p-acme-web" })).id).toBe(main!.id);
  });

  it("a project not yet set up shows its setup", async () => {
    const project = await newProject();
    render(
      <TooltipProvider>
        <ProjectView projectId={project.id} />
      </TooltipProvider>,
    );
    expect(await screen.findByRole("heading", { name: "New project" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start project" })).toBeInTheDocument();
    expect(calls.some((c) => c.method === "projects.main")).toBe(false);
  });
});

describe("the project setup page", () => {
  it("shows the project, and a preset sets the numbers until one is changed by hand", async () => {
    const project = await newProject();
    const { user } = open(project.id);
    expect(await screen.findByRole("heading", { name: "New project" })).toBeInTheDocument();
    expect(screen.getByText(/code\/fresh$/)).toBeInTheDocument();
    // The first time, only what is needed to begin: the rest is there when asked for.
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Orchestrator", "The app you are building", "Team", "Check before merge"]);
    await user.click(screen.getByRole("button", { name: /^More settings/ }));
    expect(screen.getAllByRole("heading", { level: 2 }).length).toBeGreaterThan(10);

    const limits = screen.getByRole("radiogroup", { name: "Limits" });
    const preset = (name: string) => within(limits).getByRole("radio", { name });
    expect(preset("Balanced")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("spinbutton", { name: "Helpers at once" })).toHaveValue(2);
    expect(screen.getByRole("status", { name: "Hold work back at" })).toHaveTextContent("80% used");

    await user.click(preset("All out"));
    expect(screen.getByRole("spinbutton", { name: "Helpers at once" })).toHaveValue(6);
    expect(screen.getByRole("combobox", { name: "Model choice" })).toHaveTextContent("Strongest");
    expect(screen.getByRole("status", { name: "Hold work back at" })).toHaveTextContent("95% used");

    await user.click(preset("Light"));
    expect(screen.getByRole("spinbutton", { name: "Helpers at once" })).toHaveValue(1);
    expect(screen.getByRole("combobox", { name: "Model choice" })).toHaveTextContent("Cheapest that can do it");
    expect(screen.getByRole("status", { name: "Hold work back at" })).toHaveTextContent("60% used");
    expect(screen.getByRole("button", { name: "Lower: Helpers at once" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Raise: Helpers at once" }));
    expect(screen.getByRole("spinbutton", { name: "Helpers at once" })).toHaveValue(2);
    expect(preset("Custom")).toHaveAttribute("aria-checked", "true");
    expect(preset("Light")).toHaveAttribute("aria-checked", "false");

    // Typed, and to the top: never held back.
    const hold = screen.getByRole("spinbutton", { name: "Hold work back at, percent" });
    await user.clear(hold);
    await user.type(hold, "100");
    expect(screen.getByRole("status", { name: "Hold work back at" })).toHaveTextContent("Never");
  });

  it("saves the orchestrator, the team and the limits, then opens the Main chat", async () => {
    const project = await newProject();
    const { user } = open(project.id);
    await screen.findByRole("heading", { name: "New project" });

    const team = screen.getByRole("table", { name: "Team" });
    const box = (name: string) => within(team).getByRole("checkbox", { name: `Claude Code · Claude ${name} on the team` });
    expect(box("Sonnet")).toBeChecked();
    await user.click(box("Opus"));
    await user.click(box("Haiku"));
    const plans = screen.getByRole("radiogroup", { name: "Plans" });
    expect(within(plans).getByRole("radio", { name: "Hands-off" })).toHaveAttribute("aria-checked", "true");
    await user.click(within(plans).getByRole("radio", { name: "Fine-tune" }));
    const best = within(team).getByRole("textbox", { name: "Claude Code · Claude Haiku is best at" });
    await user.clear(best);
    expect(within(team).getByText(/^Not installed: .*GitHub Copilot CLI/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^More settings/ }));
    await user.click(within(screen.getByRole("radiogroup", { name: "Limits" })).getByRole("radio", { name: "All out" }));
    await user.type(screen.getByRole("textbox", { name: "Command" }), " npm test ");
    await user.type(screen.getByRole("textbox", { name: "Start command" }), " npm run dev ");
    await user.click(screen.getByRole("combobox", { name: "What it is" }));
    await user.click(await screen.findByRole("option", { name: "Website or web app" }));
    await user.click(screen.getByRole("button", { name: "Start project" }));

    await waitFor(() => expect(window.location.hash).toMatch(/^#\/t\//));
    expect(lastUpdate()).toEqual({
      project_id: project.id,
      default_provider: "claude",
      default_model: null,
      team: [
        { name: "claude-sonnet", provider_id: "claude", model: "claude-sonnet-4-5", effort: null, description: "Fast and capable for everyday work", instructions: "", own_copy: true },
        { name: "claude-haiku", provider_id: "claude", model: "claude-haiku-4-5", effort: null, description: "General coding work", instructions: "", own_copy: true },
      ],
      setup: {
        main_thread: null,
        orchestrator_effort: null,
        memory: null,
        usage: { preset: "all_out", helpers_at_once: 6, model_choice: "strongest", slow_at_percent: 95 },
        check_command: "npm test",
        app_kind: "web",
        run_command: "npm run dev",
        notify: "all",
        plans: "fine_tune",
        helper_loads: { plugins: false, connectors: false, skills: false },
        reviewer: null,
        done: true,
        issues: defaultIssuesSetup(),
      },
    });
    const saved = env.engine.data.projects.find((p) => p.id === project.id)!;
    expect(saved.setup.done).toBe(true);
    expect(window.location.hash).toBe(`#/t/${saved.setup.main_thread}`);
    expect(env.engine.data.threads.get(saved.setup.main_thread!)?.thread).toMatchObject({ title: "Main", provider_id: "claude", project_id: project.id });
  });

  it("saves the limit for one plan, who reads everyday work, and what helpers start with", async () => {
    const { user } = open("p-acme-web");
    expect(screen.getByRole("status", { name: "Most one plan may use" })).toHaveTextContent("No limit");
    fireEvent.change(screen.getByRole("spinbutton", { name: "Most one plan may use, percent of a week" }), { target: { value: "5" } });
    expect(screen.getByRole("status", { name: "Most one plan may use" })).toHaveTextContent("5% of a week");
    await user.click(screen.getByRole("combobox", { name: "Everyday work is read by" }));
    await user.click(screen.getAllByRole("option", { name: /Haiku/ })[0]!);
    await user.click(screen.getByRole("switch", { name: "Helpers get your plugins" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(lastUpdate()).toBeDefined());
    expect((lastUpdate() as { setup: Project["setup"] }).setup).toMatchObject({
      usage: { plan_limit_percent: 5, preset: "balanced" },
      reviewer: { provider_id: "claude", model: "claude-haiku-4-5" },
      helper_loads: { plugins: true, connectors: false, skills: false },
    });
  });

  it("keeps helpers from before, shows the ones for every project, and says Save the second time", async () => {
    const old: Helper = { name: "old", provider_id: "copilot", model: "gemini-x", effort: null, description: "Reads a lot.", instructions: "Be brief.", own_copy: false };
    const mine: Helper = { name: "quick", provider_id: "claude", model: "claude-haiku-4-5", effort: "low", description: "Small fixes.", instructions: "Run the tests.", own_copy: false };
    await env.engine.call("projects.update", { project_id: "p-acme-web", team: [old, mine] });
    await updateSettings({ team: [{ name: "reader", provider_id: "codex", model: null, effort: null, description: "Reads code.", instructions: "", own_copy: false }] });
    await waitFor(() => expect(useProjectsStore.getState().projects.find((p) => p.id === "p-acme-web")?.team).toHaveLength(2));

    const { user } = open("p-acme-web");
    const team = await screen.findByRole("table", { name: "Team" });
    expect(within(team).getByRole("checkbox", { name: "GitHub Copilot CLI · gemini-x on the team" })).toBeChecked();
    expect(within(team).getByRole("checkbox", { name: "Claude Code · Claude Haiku on the team" })).toBeChecked();
    const everywhere = within(team).getByText("Every project").closest("tr")!;
    expect(within(everywhere).getByText("reader")).toBeInTheDocument();
    expect(within(everywhere).getByRole("checkbox")).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/t\//));
    const sent = lastUpdate() as { team: Helper[]; setup: { done: boolean } };
    expect(sent.team).toEqual([mine, old]);
    expect(sent.setup.done).toBe(true);
  });

  it("saves how issues are handled, keeping what the engine keeps", async () => {
    const acme = env.engine.data.projects.find((p) => p.id === "p-acme-web")!;
    acme.team = [{ name: "fixer", provider_id: "claude", model: "claude-haiku-4-5", effort: null, description: "Small fixes.", instructions: "", own_copy: true }];
    acme.setup.issues = { ...defaultIssuesSetup(), last_digest_at: 1234 };
    useProjectsStore.setState({ projects: structuredClone(env.engine.data.projects) });

    const { user } = open("p-acme-web");
    const card = (await screen.findByRole("heading", { name: "Issues and fixes" })).closest("section")!;
    const on = within(card).getByRole("switch", { name: "Collect reported faults and propose fixes" });
    expect(on).not.toBeChecked();
    // The rest shows once it is on.
    expect(within(card).queryByRole("radiogroup", { name: "How fixes start" })).toBeNull();
    await user.click(on);

    const mode = within(card).getByRole("radiogroup", { name: "How fixes start" });
    expect(within(mode).getByRole("radio", { name: "Manual" })).toHaveAttribute("aria-checked", "true");
    expect(within(card).getByText("A fix starts when you ask for it.")).toBeInTheDocument();
    await user.click(within(mode).getByRole("radio", { name: "Auto fix" }));
    expect(within(card).getByText(/^Faults the app reported itself are fixed without asking, up to 5 a day\./)).toBeInTheDocument();

    await user.click(within(card).getByRole("switch", { name: "Read this project's GitHub issues" }));
    const label = within(card).getByRole("textbox", { name: "Label for the app's own reports" });
    expect(label).toHaveValue("app-report");
    await user.clear(label);
    await user.type(label, " crash ");

    await user.click(within(card).getByRole("button", { name: "Add a log file" }));
    await user.type(within(card).getByRole("textbox", { name: "Log file 1" }), "logs/app.log");
    await user.click(within(card).getByRole("button", { name: "Add a log file" }));
    await user.type(within(card).getByRole("textbox", { name: "Log file 2" }), "/var/log/acme.log");
    await user.click(within(card).getByRole("button", { name: "Add a log file" }));
    await user.click(within(card).getByRole("button", { name: "Remove log file 1" }));
    expect(within(card).getByRole("textbox", { name: "Log file 1" })).toHaveValue("/var/log/acme.log");

    await user.click(within(card).getByRole("combobox", { name: "Fixed by" }));
    expect(screen.getByRole("option", { name: "The first helper" })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "fixer" }));

    await user.click(within(card).getByRole("button", { name: "Raise: Fixes a day" }));
    expect(within(card).getByText(/up to 6 a day/)).toBeInTheDocument();
    expect(within(card).getByRole("status", { name: "Tell me about ready fixes every" })).toHaveTextContent("24 hours");
    await user.click(within(card).getByRole("button", { name: "Lower: Tell me about ready fixes every, hours" }));
    expect(within(card).getByRole("status", { name: "Tell me about ready fixes every" })).toHaveTextContent("23 hours");
    await user.click(within(card).getByRole("switch", { name: "Close the GitHub issue when its fix is merged" }));

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/t\//));
    const sent = lastUpdate() as { setup: Project["setup"] };
    expect(sent.setup.issues).toEqual({
      enabled: true,
      mode: "auto",
      github: false,
      label: "crash",
      // The row left empty is not sent.
      logs: ["/var/log/acme.log"],
      fixer: "fixer",
      daily_cap: 6,
      digest_hours: 23,
      close_on_merge: false,
      last_digest_at: 1234,
    });
    // The rest of the setup goes with it, whole.
    expect(sent.setup).toMatchObject({ done: true, usage: acme.setup.usage });
    expect(env.engine.data.projects.find((p) => p.id === "p-acme-web")!.setup.issues).toMatchObject({ enabled: true, mode: "auto", daily_cap: 6 });
      // Many small steps: give it room when the machine is busy.
  }, 20_000);

  it("does not let an agent that can't lead a team be the orchestrator", async () => {
    useProvidersStore.setState((s) => ({
      providers: s.providers.map((p) => (p.id === "opencode" ? { ...p, capabilities: { ...p.capabilities, team_lead: false } } : p)),
    }));
    const project = await newProject();
    const { user } = open(project.id);
    await user.click(await screen.findByRole("combobox", { name: "Orchestrator agent" }));
    const option = await screen.findByRole("option", { name: /OpenCode/ });
    expect(option).toHaveAttribute("aria-disabled", "true");
    expect(option).toHaveTextContent("Can't lead a team yet");
    expect(screen.getByRole("option", { name: /Claude Code/ })).not.toHaveAttribute("aria-disabled", "true");
    // One that is not installed is not offered at all.
    expect(screen.queryByRole("option", { name: /Copilot/ })).toBeNull();
  });

  it("says so, and saves nothing, when the project's agent can't lead", async () => {
    useProvidersStore.setState((s) => ({
      providers: s.providers.map((p) => (p.id === "claude" ? { ...p, capabilities: { ...p.capabilities, team_lead: false } } : p)),
    }));
    const { user } = open("p-acme-web");
    await user.click(await screen.findByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Claude Code can't lead a team yet. Choose another agent for the orchestrator.");
    expect(lastUpdate()).toBeUndefined();
  });

  it("shows what the engine says when saving fails", async () => {
    const project = await newProject();
    const { user } = open(project.id);
    await screen.findByRole("heading", { name: "New project" });
    env.engine.data.projects = env.engine.data.projects.filter((p) => p.id !== project.id);
    await user.click(screen.getByRole("button", { name: "Start project" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That project no longer exists.");
    expect(window.location.hash).not.toMatch(/^#\/t\//);
  });
});
