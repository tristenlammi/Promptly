import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster, TooltipProvider } from "@/components/ui";
import type { MethodName } from "@/protocol";
import { setupMockEngine } from "@/test/mockEngine";
import { fileName, MemorySection } from "./MemorySection";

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

describe("the memory page", () => {
  it("names a file by its last part, whichever way the slashes lean", () => {
    expect(fileName("C:\\Users\\sam\\.claude\\CLAUDE.md")).toBe("CLAUDE.md");
    expect(fileName("/home/sam/code/AGENTS.md")).toBe("AGENTS.md");
  });

  it("lists the files for all projects, then a project's own, with who reads each", async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <MemorySection />
        <Toaster />
      </TooltipProvider>,
    );
    const list = await screen.findByRole("list", { name: "Instruction files" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    const project = env.engine.data.projects[0]!;
    await user.click(screen.getByRole("combobox", { name: "Project" }));
    await user.click(await screen.findByRole("option", { name: project.name }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Instruction files" })).getAllByRole("listitem")).toHaveLength(3));
    const rows = within(screen.getByRole("list", { name: "Instruction files" })).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("CLAUDE.md");
    expect(rows[0]).toHaveTextContent("Read by Claude Code");
    expect(rows[1]).toHaveTextContent("Read by Codex, Antigravity CLI");
    expect(rows[1]).toHaveTextContent("Not written yet");
  });

  it("opens a file, changes it and saves; an untouched file can't be saved", async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <MemorySection />
        <Toaster />
      </TooltipProvider>,
    );
    const list = await screen.findByRole("list", { name: "Instruction files" });
    await user.click(within(list).getByRole("button", { name: "Write it" }));
    const box = await screen.findByRole("textbox", { name: "Contents of CLAUDE.md" });
    expect(box).toHaveValue("");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.type(box, "Always answer in short sentences.");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(callsOf("memory.write")).toHaveLength(1));
    expect(callsOf("memory.write")[0]!.params).toMatchObject({ project_id: null, path: "/home/sam/.claude/CLAUDE.md", text: "Always answer in short sentences." });
    await waitFor(() => expect(within(list).queryByText("Not written yet")).toBeNull());
    expect(within(list).getByRole("button", { name: "Open" })).toBeInTheDocument();
  });
});
