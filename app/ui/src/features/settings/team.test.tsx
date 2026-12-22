import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster, TooltipProvider } from "@/components/ui";
import type { MethodName } from "@/protocol";
import { useSettingsStore } from "@/stores/settings";
import { setupMockEngine } from "@/test/mockEngine";
import { teamNameOk, TeamSection } from "./TeamSection";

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
});

afterEach(() => {
  env.stop();
  vi.restoreAllMocks();
});

const callsOf = (m: string) => calls.filter((c) => c.method === m);

async function open() {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <TeamSection />
      <Toaster />
    </TooltipProvider>,
  );
  await screen.findByRole("heading", { name: "Team" });
  return { user };
}

describe("the team page", () => {
  it("takes names the leading agent can call a helper by", () => {
    for (const ok of ["a", "reader", "gemini-2"]) expect(teamNameOk(ok)).toBe(true);
    for (const bad of ["", "Reader", "a b", "-a", "a-"]) expect(teamNameOk(bad)).toBe(false);
  });

  it("the agent only coordinates unless that is turned off", async () => {
    const { user } = await open();
    const sw = screen.getByRole("switch", { name: "The agent you talk to only coordinates" });
    expect(sw).toBeChecked();
    await user.click(sw);
    await waitFor(() => expect(useSettingsStore.getState().settings?.orchestrate).toBe(false));
  });

  it("adds a helper run by another agent, for every project", async () => {
    const { user } = await open();
    expect(screen.getByText("No helpers yet")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add a helper" }));
    const form = screen.getByRole("form", { name: "Add a helper" });
    const add = within(form).getByRole("button", { name: "Add to the team" });
    expect(add).toBeDisabled();

    await user.type(within(form).getByLabelText("Helper name"), "reader");
    await user.click(within(form).getByRole("combobox", { name: "Agent" }));
    await user.click(await screen.findByRole("option", { name: /Copilot/ }));
    await user.type(within(form).getByLabelText("What it is good for"), "Reads code quickly.");
    await user.type(within(form).getByLabelText("Standing instructions"), "Never edit files.");
    await user.click(add);

    await waitFor(() => expect(callsOf("settings.update")).toHaveLength(1));
    expect(callsOf("settings.update")[0]!.params).toMatchObject({
      patch: { team: [{ name: "reader", provider_id: "copilot", model: null, description: "Reads code quickly.", instructions: "Never edit files." }] },
    });
    const list = await screen.findByRole("list", { name: "Helpers" });
    expect(within(list).getByRole("listitem")).toHaveTextContent("reader");
    expect(screen.queryByRole("form", { name: "Add a helper" })).toBeNull();
    expect(useSettingsStore.getState().settings?.team).toHaveLength(1);

    // A second helper may not take the first one's name.
    await user.click(screen.getByRole("button", { name: "Add a helper" }));
    const again = screen.getByRole("form", { name: "Add a helper" });
    await user.type(within(again).getByLabelText("Helper name"), "reader");
    await user.type(within(again).getByLabelText("What it is good for"), "x");
    expect(within(again).getByText("Another helper here has that name.")).toBeInTheDocument();
    expect(within(again).getByRole("button", { name: "Add to the team" })).toBeDisabled();
  });

  it("keeps a project's helpers with the project, and shows the ones for every project beside them", async () => {
    const { user } = await open();
    await user.click(screen.getByRole("button", { name: "Add a helper" }));
    let form = screen.getByRole("form", { name: "Add a helper" });
    await user.type(within(form).getByLabelText("Helper name"), "everywhere");
    await user.type(within(form).getByLabelText("What it is good for"), "Helps anywhere.");
    await user.click(within(form).getByRole("button", { name: "Add to the team" }));
    await screen.findByRole("list", { name: "Helpers" });

    const project = env.engine.data.projects[0]!;
    await user.click(screen.getByRole("combobox", { name: "Project" }));
    await user.click(await screen.findByRole("option", { name: project.name }));
    await user.click(screen.getByRole("button", { name: "Add a helper" }));
    form = screen.getByRole("form", { name: "Add a helper" });
    await user.type(within(form).getByLabelText("Helper name"), "local");
    await user.type(within(form).getByLabelText("What it is good for"), "Knows this project.");
    await user.click(within(form).getByRole("button", { name: "Add to the team" }));

    await waitFor(() => expect(callsOf("projects.update")).toHaveLength(1));
    expect(callsOf("projects.update")[0]!.params).toMatchObject({ project_id: project.id, team: [{ name: "local" }] });
    const rows = within(await screen.findByRole("list", { name: "Helpers" })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("local");
    expect(rows[1]).toHaveTextContent("everywhere");
    expect(rows[1]).toHaveTextContent("Every project");
    // Only the project's own can be changed here.
    expect(within(rows[1]!).queryByRole("button")).toBeNull();

    await user.click(within(rows[0]!).getByRole("button", { name: "Remove local" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(callsOf("projects.update")).toHaveLength(2));
    expect(callsOf("projects.update")[1]!.params).toMatchObject({ team: [] });
  });
});
