import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster, TooltipProvider } from "@/components/ui";
import type { MethodName } from "@/protocol";
import { setupMockEngine } from "@/test/mockEngine";
import { helperNameOk, HelpersSection, splitTools } from "./HelpersSection";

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
      <HelpersSection />
      <Toaster />
    </TooltipProvider>,
  );
  const list = await screen.findByRole("list", { name: "Helper agents" });
  return { user, list };
}

describe("what is typed for a helper", () => {
  it("takes names that are safe as a file's name", () => {
    for (const ok of ["a", "test-runner", "r2-d2"]) expect(helperNameOk(ok)).toBe(true);
    for (const bad of ["", "Test", "a b", "-a", "a-", "a/b", "..", "a.md"]) expect(helperNameOk(bad)).toBe(false);
  });

  it("splits tools at commas, but not inside brackets", () => {
    expect(splitTools("Read,  Bash(git log:*, git diff:*) ,, Grep")).toEqual(["Read", "Bash(git log:*, git diff:*)", "Grep"]);
    expect(splitTools("  ")).toEqual([]);
  });
});

describe("the helper agents page", () => {
  it("lists the helpers with the model each runs on", async () => {
    const { list } = await open();
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("test-runner");
    expect(rows[0]).toHaveTextContent("Haiku");
    expect(rows[1]).toHaveTextContent("reviewer");
    expect(rows[1]).toHaveTextContent("Same model as the thread");
  });

  it("makes a helper with its own model, for every project", async () => {
    const { user, list } = await open();
    await user.click(screen.getByRole("button", { name: "New helper" }));
    const form = screen.getByRole("form", { name: "New helper" });
    const make = within(form).getByRole("button", { name: "Make the helper" });
    expect(make).toBeDisabled();

    await user.type(within(form).getByLabelText("Helper name"), "Word Counter");
    await user.type(within(form).getByLabelText("When to use it"), "Counts words.");
    await user.type(within(form).getByLabelText("Instructions"), "Count the words.");
    expect(make).toBeDisabled();
    await user.clear(within(form).getByLabelText("Helper name"));
    await user.type(within(form).getByLabelText("Helper name"), "word-counter");
    await user.type(within(form).getByLabelText("Tools"), "Read, Bash(wc:*)");
    await user.click(within(form).getByRole("combobox", { name: "Model" }));
    await user.click(await screen.findByRole("option", { name: "Opus (most capable)" }));
    await user.click(make);

    await waitFor(() => expect(callsOf("agents.save")).toHaveLength(1));
    expect(callsOf("agents.save")[0]!.params).toMatchObject({
      scope: "user",
      project_id: null,
      replaces: null,
      agent: { name: "word-counter", description: "Counts words.", model: "opus", tools: ["Read", "Bash(wc:*)"], prompt: "Count the words." },
    });
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(3));
    expect(screen.queryByRole("form", { name: "New helper" })).toBeNull();
  });

  it("changes a helper, saying which one it replaces, and shows what the engine refuses", async () => {
    const { user, list } = await open();
    await user.click(within(list).getByRole("button", { name: "Change test-runner" }));
    const form = screen.getByRole("form", { name: "Change test-runner" });
    expect(within(form).getByLabelText("Instructions")).toHaveValue("Run the tests. Reply with what failed.");
    expect(within(form).getByLabelText("Tools")).toHaveValue("Bash, Read");

    // Onto the other helper's name: refused, and the form stays.
    await user.clear(within(form).getByLabelText("Helper name"));
    await user.type(within(form).getByLabelText("Helper name"), "reviewer");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect(await within(form).findByText(/already a helper called "reviewer"/)).toBeInTheDocument();

    await user.clear(within(form).getByLabelText("Helper name"));
    await user.type(within(form).getByLabelText("Helper name"), "tests");
    await user.click(within(form).getByRole("combobox", { name: "Model" }));
    await user.click(await screen.findByRole("option", { name: "Same model as the thread" }));
    await user.click(within(form).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(callsOf("agents.save")).toHaveLength(2));
    expect(callsOf("agents.save")[1]!.params).toMatchObject({ replaces: "test-runner", agent: { name: "tests", model: null } });
    await waitFor(() => expect(within(list).getAllByRole("listitem")[0]).toHaveTextContent("tests"));
  });

  it("removes a helper after a yes", async () => {
    const { user, list } = await open();
    await user.click(within(list).getByRole("button", { name: "Remove reviewer" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("reviewer.md");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(callsOf("agents.remove")).toHaveLength(1));
    expect(callsOf("agents.remove")[0]!.params).toMatchObject({ scope: "user", name: "reviewer" });
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(1));
  });
});
