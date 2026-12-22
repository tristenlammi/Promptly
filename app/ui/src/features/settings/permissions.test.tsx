import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster, TooltipProvider } from "@/components/ui";
import type { MethodName } from "@/protocol";
import { loadSettings } from "@/stores/settings";
import { setupMockEngine } from "@/test/mockEngine";
import { PermissionsSection, ruleProblem } from "./PermissionsSection";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let calls: { method: string; params: Record<string, unknown> }[];

beforeEach(async () => {
  env = await setupMockEngine();
  await loadSettings();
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

function open() {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <PermissionsSection />
      <Toaster />
    </TooltipProvider>,
  );
  return { user };
}

describe("what can be a rule", () => {
  it("is a tool's name, with what it applies to in brackets if wanted", () => {
    for (const ok of ["Edit", "Bash(npm run *)", "Read(./secrets/**)", "mcp__github__create_issue", "mcp__github__*"]) expect(ruleProblem(ok, []), ok).toBeNull();
    for (const bad of ["", "  ", "--dangerously-skip-permissions", "Bash(unclosed", "Bash()", "two words", "1abc"]) expect(ruleProblem(bad, []), bad).not.toBeNull();
    expect(ruleProblem("Edit", ["Edit"])).toMatch(/already/);
  });
});

describe("the permissions page", () => {
  it("adds and removes rules for every project, in the app's own settings", async () => {
    const { user } = open();
    const allow = await screen.findByRole("group", { name: "Allowed without asking" });
    expect(within(allow).getByText("No rules.")).toBeInTheDocument();
    await user.type(within(allow).getByRole("textbox"), "Bash(npm run *){Enter}");
    await waitFor(() => expect(callsOf("settings.update")).toHaveLength(1));
    expect(callsOf("settings.update")[0]!.params).toEqual({ patch: { permission_rules: { allow: ["Bash(npm run *)"], ask: [], deny: [] } } });
    expect(await within(allow).findByText("Bash(npm run *)")).toBeInTheDocument();

    const deny = screen.getByRole("group", { name: "Never allowed" });
    await user.type(within(deny).getByRole("textbox"), "Read(./.env){Enter}");
    await waitFor(() => expect(callsOf("settings.update")).toHaveLength(2));
    expect(callsOf("settings.update")[1]!.params).toEqual({
      patch: { permission_rules: { allow: ["Bash(npm run *)"], ask: [], deny: ["Read(./.env)"] } },
    });

    await user.click(within(allow).getByRole("button", { name: "Remove the rule Bash(npm run *)" }));
    await waitFor(() => expect(within(allow).queryByText("Bash(npm run *)")).not.toBeInTheDocument());
    expect(callsOf("settings.update").at(-1)!.params).toEqual({ patch: { permission_rules: { allow: [], ask: [], deny: ["Read(./.env)"] } } });
  });

  it("says why something can't be a rule and saves nothing", async () => {
    const { user } = open();
    const ask = await screen.findByRole("group", { name: "Always ask" });
    await user.type(within(ask).getByRole("textbox"), "--skip everything{Enter}");
    expect(within(ask).getByText(/A rule is a tool's name/)).toBeInTheDocument();
    expect(callsOf("settings.update")).toHaveLength(0);
  });

  it("keeps a project's own rules with the project", async () => {
    const { user } = open();
    const project = env.engine.data.projects[0]!;
    await user.click(await screen.findByRole("combobox", { name: "Project" }));
    await user.click(await screen.findByRole("option", { name: project.name }));
    const ask = screen.getByRole("group", { name: "Always ask" });
    await user.type(within(ask).getByRole("textbox"), "Bash(git push *){Enter}");
    await waitFor(() => expect(callsOf("projects.update")).toHaveLength(1));
    expect(callsOf("projects.update")[0]!.params).toEqual({
      project_id: project.id,
      permission_rules: { allow: [], ask: ["Bash(git push *)"], deny: [] },
    });
    expect(callsOf("settings.update")).toHaveLength(0);
    expect(await within(ask).findByText("Bash(git push *)")).toBeInTheDocument();
  });
});
