import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster, TooltipProvider } from "@/components/ui";
import type { MethodName } from "@/protocol";
import { useProvidersStore } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { McpSection, parsePairs, splitCommand } from "./McpSection";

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
      <McpSection />
      <Toaster />
    </TooltipProvider>,
  );
  const list = await screen.findByRole("list", { name: "MCP servers" });
  return { user, list };
}

describe("what is typed for a server", () => {
  it("splits a command into words, keeping quoted ones whole", () => {
    expect(splitCommand(`npx -y "@scope/server name" --root 'my folder'  x`)).toEqual(["npx", "-y", "@scope/server name", "--root", "my folder", "x"]);
    expect(splitCommand("   ")).toEqual([]);
  });

  it("reads NAME=value and Name: value lines, and names the lines that are neither", () => {
    expect(parsePairs("API_KEY=abc=def\n\n REGION = eu \nnonsense\n=x", "=")).toEqual({
      pairs: { API_KEY: "abc=def", REGION: "eu" },
      bad: ["nonsense", "=x"],
    });
    expect(parsePairs("Authorization: Bearer a:b", ":")).toEqual({ pairs: { Authorization: "Bearer a:b" }, bad: [] });
  });
});

describe("the MCP servers page", () => {
  it("lists the agent's servers with how they stand; only the person's own can be removed", async () => {
    const { list } = await open();
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("filesystem")).toBeInTheDocument();
    expect(within(rows[0]!).getByText("Connected")).toBeInTheDocument();
    expect(within(rows[0]!).getByRole("button", { name: "Remove filesystem" })).toBeInTheDocument();
    expect(within(rows[1]!).getByText("From a plugin")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("Needs sign-in")).toBeInTheDocument();
    expect(within(rows[1]!).queryByRole("button", { name: /^Remove/ })).not.toBeInTheDocument();
    expect(callsOf("mcp.list")[0]!.params).toMatchObject({ project_id: null });
  });

  it("adds a program with its environment for all projects, and lists it", async () => {
    const { user } = await open();
    await user.click(screen.getByRole("button", { name: "Add a server" }));
    const form = screen.getByRole("form", { name: "Add a server" });
    const add = within(form).getByRole("button", { name: "Add" });
    expect(add).toBeDisabled();
    await user.type(within(form).getByRole("textbox", { name: "Server name" }), "lucky");
    await user.type(within(form).getByRole("textbox", { name: "Command" }), 'node "my tools/lucky.cjs" --fast');
    await user.type(within(form).getByRole("textbox", { name: "Environment variables" }), "TOKEN=s3cret{Enter}oops");
    expect(within(form).getByText(/Not NAME=value: oops/)).toBeInTheDocument();
    expect(add).toBeDisabled();
    await user.type(within(form).getByRole("textbox", { name: "Environment variables" }), "=1");
    await user.click(add);
    await waitFor(() => expect(callsOf("mcp.add")).toHaveLength(1));
    expect(callsOf("mcp.add")[0]!.params).toEqual({
      provider_id: expect.any(String),
      project_id: null,
      scope: "user",
      name: "lucky",
      server: { type: "stdio", command: "node", args: ["my tools/lucky.cjs", "--fast"], env: { TOKEN: "s3cret", oops: "1" } },
    });
    const list = await screen.findByRole("list", { name: "MCP servers" });
    expect(await within(list).findByText("lucky")).toBeInTheDocument();
    // What it signs in with is nowhere on the page.
    expect(document.body.textContent).not.toContain("s3cret");
  });

  it("adds an address with a header for one project, shared or private", async () => {
    const { user } = await open();
    const project = env.engine.data.projects[0]!;
    await user.click(screen.getByRole("combobox", { name: "Project" }));
    await user.click(await screen.findByRole("option", { name: project.name }));
    await waitFor(() => expect(callsOf("mcp.list").at(-1)!.params).toMatchObject({ project_id: project.id }));
    await user.click(screen.getByRole("button", { name: "Add a server" }));
    const form = screen.getByRole("form", { name: "Add a server" });
    await user.type(within(form).getByRole("textbox", { name: "Server name" }), "docs");
    await user.click(within(form).getByRole("radio", { name: "Address" }));
    await user.type(within(form).getByRole("textbox", { name: "Address" }), "ftp://nope");
    expect(within(form).getByRole("button", { name: "Add" })).toBeDisabled();
    await user.clear(within(form).getByRole("textbox", { name: "Address" }));
    await user.type(within(form).getByRole("textbox", { name: "Address" }), "https://mcp.example.test/mcp");
    await user.type(within(form).getByRole("textbox", { name: "Headers" }), "X-Team: blue");
    await user.click(within(form).getByRole("radio", { name: `${project.name}, everyone` }));
    expect(within(form).getByText(/Do not put a secret in a shared server/)).toBeInTheDocument();
    await user.click(within(form).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(callsOf("mcp.add")).toHaveLength(1));
    expect(callsOf("mcp.add")[0]!.params).toMatchObject({
      project_id: project.id,
      scope: "project",
      name: "docs",
      server: { type: "http", url: "https://mcp.example.test/mcp", headers: { "X-Team": "blue" } },
    });
  });

  it("removes a server after a yes, and says what the agent said when it refuses", async () => {
    const { user, list } = await open();
    await user.click(within(list).getByRole("button", { name: "Remove filesystem" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(callsOf("mcp.remove")).toHaveLength(1));
    expect(callsOf("mcp.remove")[0]!.params).toMatchObject({ name: "filesystem" });
    await waitFor(() => expect(screen.queryByText("filesystem")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Add a server" }));
    const form = screen.getByRole("form", { name: "Add a server" });
    await user.type(within(form).getByRole("textbox", { name: "Server name" }), "plugin-x");
    await user.type(within(form).getByRole("textbox", { name: "Command" }), "node x.js");
    await user.click(within(form).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(callsOf("mcp.add")).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Add a server" }));
    const again = screen.getByRole("form", { name: "Add a server" });
    await user.type(within(again).getByRole("textbox", { name: "Server name" }), "plugin-x");
    await user.type(within(again).getByRole("textbox", { name: "Command" }), "node y.js");
    await user.click(within(again).getByRole("button", { name: "Add" }));
    expect(await within(again).findByText(/already there/)).toBeInTheDocument();
  });

  it("says so when no agent's servers can be managed", async () => {
    await waitFor(() => expect(useProvidersStore.getState().status).toBe("ready"));
    useProvidersStore.setState((s) => ({ providers: s.providers.map((p) => ({ ...p, capabilities: { ...p.capabilities, mcp_settings: false } })) }));
    render(
      <TooltipProvider>
        <McpSection />
      </TooltipProvider>,
    );
    expect(await screen.findByText(/No agent here can have its servers managed yet/)).toBeInTheDocument();
    expect(callsOf("mcp.list")).toHaveLength(0);
  });
});
