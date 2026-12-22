import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster, TooltipProvider } from "@/components/ui";
import type { MethodName } from "@/protocol";
import { setupMockEngine } from "@/test/mockEngine";
import { HooksSection, matcherProblem } from "./HooksSection";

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

describe("the hooks page", () => {
  it("takes tool names with | between them, and nothing that isn't one", () => {
    expect(matcherProblem("")).toBeNull();
    expect(matcherProblem("Edit|Write")).toBeNull();
    expect(matcherProblem("mcp__github__*")).toBeNull();
    expect(matcherProblem("Bash(rm *)")).not.toBeNull();
    expect(matcherProblem("Edit Write")).not.toBeNull();
  });

  it("adds a hook after edits for every project, then one without tools, and removes one", async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <HooksSection />
        <Toaster />
      </TooltipProvider>,
    );
    expect(await screen.findByText("No hooks yet")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add a hook" }));
    let form = screen.getByRole("form", { name: "Add a hook" });
    expect(within(form).getByRole("button", { name: "Add" })).toBeDisabled();
    await user.type(within(form).getByLabelText("For which tools"), "Edit|Write");
    await user.type(within(form).getByLabelText("Command"), "npx prettier --write .");
    await user.click(within(form).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(callsOf("settings.update")).toHaveLength(1));
    expect(callsOf("settings.update")[0]!.params).toEqual({ patch: { hooks: [{ event: "after_tool", matcher: "Edit|Write", command: "npx prettier --write ." }] } });

    // An event that is not about a tool has no tools to name.
    await user.click(screen.getByRole("button", { name: "Add a hook" }));
    form = screen.getByRole("form", { name: "Add a hook" });
    await user.click(within(form).getByRole("combobox", { name: "When" }));
    await user.click(await screen.findByRole("option", { name: "When the agent finishes" }));
    expect(within(form).queryByLabelText("For which tools")).toBeNull();
    await user.type(within(form).getByLabelText("Command"), "npm test");
    await user.click(within(form).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(callsOf("settings.update")).toHaveLength(2));
    expect((callsOf("settings.update")[1]!.params.patch as { hooks: unknown[] }).hooks[1]).toEqual({ event: "turn_end", matcher: null, command: "npm test" });

    const list = await screen.findByRole("list", { name: "Hooks" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    await user.click(within(list).getByRole("button", { name: "Remove the hook: npx prettier --write ." }));
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(1));
    expect(within(list).getByRole("listitem")).toHaveTextContent("npm test");
  });
});
