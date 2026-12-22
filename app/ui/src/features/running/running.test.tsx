import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { PreviewPanel } from "@/features/preview";
import { requestOpen, usePreviewBus } from "@/features/preview/bus";
import { EngineError } from "@/lib/engine";
import { PROJECT_IDS } from "@/lib/engine/mock";
import type { MethodName } from "@/protocol";
import { loadThreadDetail, useProjectsStore, useRunningStore } from "@/stores";
import { loadSettings } from "@/stores/settings";
import { setupMockEngine } from "@/test/mockEngine";
import { RunningButton } from "./RunningButton";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let calls: { method: string; params: Record<string, unknown> }[];
/** Methods the engine refuses in this test, with what it says. */
let refuse: Record<string, string>;

beforeEach(async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null)));
  env = await setupMockEngine();
  calls = [];
  refuse = {};
  const real = env.engine.call.bind(env.engine);
  vi.spyOn(env.engine, "call").mockImplementation(((method: MethodName, params: never, options?: never) => {
    calls.push({ method, params: params as Record<string, unknown> });
    const said = refuse[method];
    if (said) return Promise.reject(new EngineError({ code: "invalid", message: said }));
    return real(method, params, options);
  }) as typeof env.engine.call);
  await loadSettings();
  await waitFor(() => expect(useProjectsStore.getState().status).toBe("ready"));
  usePreviewBus.setState({ open: null });
});

afterEach(() => {
  env.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.location.hash = "";
});

const NOTES = PROJECT_IDS.notes;
const THREAD = "t-notes-main";
const of = (method: string) => calls.filter((c) => c.method === method);
const row = (pid: number) => document.querySelector<HTMLElement>(`[data-running="${pid}"]`);

function show(props: { projectId?: string | null; threadId?: string | null } = { projectId: NOTES, threadId: THREAD }) {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <RunningButton {...props} />
    </TooltipProvider>,
  );
  return user;
}

describe("the running button", () => {
  it("counts the servers of the project in view and lists them all, the others apart", async () => {
    const user = show();
    const button = await screen.findByRole("button", { name: "Running, 1 server" });
    expect(document.querySelector("[data-running-count]")).toHaveTextContent("1");
    await user.click(button);

    expect(screen.getByText("Running now")).toBeInTheDocument();
    const mine = screen.getByRole("list", { name: "Running now" });
    expect(within(mine).getByText("localhost:5173")).toBeInTheDocument();
    const command = within(mine).getByText(/^node · node node_modules\/vite/);
    expect(command).toHaveAttribute("title", "node node_modules/vite/bin/vite.js --port 5173 --strictPort");

    const others = screen.getByRole("list", { name: "Other projects" });
    expect(within(others).getByText("localhost:3000")).toBeInTheDocument();
    // A server of another project says whose it is.
    expect(within(others).getByText("acme-web")).toBeInTheDocument();
    expect(within(mine).queryByText("notes")).toBeNull();
    expect(screen.getByText("These keep running until you stop them or quit the app.")).toBeInTheDocument();
  });

  it("counts every server when no project is in view", async () => {
    show({});
    expect(await screen.findByRole("button", { name: "Running, 2 servers" })).toBeInTheDocument();
  });

  it("says so when nothing is running", async () => {
    await env.engine.call("running.stop", { pid: 4312 });
    await env.engine.call("running.stop", { pid: 9120 });
    const user = show();
    await waitFor(() => expect(useRunningStore.getState().status).toBe("ready"));
    await user.click(screen.getByRole("button", { name: "Running" }));
    expect(screen.getByText("Nothing is running. Servers your agents start show up here.")).toBeInTheDocument();
    expect(document.querySelector("[data-running-count]")).toBeNull();
  });

  it("stops a server and takes its row away", async () => {
    const user = show();
    await user.click(await screen.findByRole("button", { name: "Running, 1 server" }));
    await user.click(screen.getByRole("button", { name: "Stop localhost:5173" }));
    await waitFor(() => expect(row(4312)).toBeNull());
    expect(of("running.stop").map((c) => c.params)).toEqual([{ pid: 4312 }]);
    expect(await screen.findByRole("button", { name: "Running" })).toBeInTheDocument();
    expect(row(9120)).not.toBeNull();
    expect((await env.engine.call("running.list", {})).servers.map((s) => s.pid)).toEqual([9120]);
  });

  it("says in the row why a server could not be stopped", async () => {
    refuse["running.stop"] = "That program could not be stopped: access was denied.";
    const user = show();
    await user.click(await screen.findByRole("button", { name: "Running, 1 server" }));
    await user.click(screen.getByRole("button", { name: "Stop localhost:5173" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("That program could not be stopped: access was denied.");
    expect(row(4312)).toContainElement(alert);
    expect(screen.getByRole("button", { name: "Running, 1 server" })).toBeInTheDocument();
  });

  it("opens a server in the thread's preview", async () => {
    const user = show();
    await user.click(await screen.findByRole("button", { name: "Running, 1 server" }));
    await user.click(screen.getByRole("button", { name: "Open localhost:5173" }));
    expect(usePreviewBus.getState().open).toEqual({ threadId: THREAD, url: "http://localhost:5173" });
    await waitFor(() => expect((env.engine.data.settings.ui as { layout?: { rightTab?: string; rightOpen?: boolean } }).layout).toMatchObject({ rightTab: "preview", rightOpen: true }));
  });

  it("opens it in the browser when no thread is in view", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const user = show({ projectId: NOTES });
    await user.click(await screen.findByRole("button", { name: "Running, 1 server" }));
    await user.click(screen.getByRole("button", { name: "Open localhost:5173" }));
    expect(opened).toHaveBeenCalledWith("http://localhost:5173", "_blank", "noopener,noreferrer");
    expect(usePreviewBus.getState().open).toBeNull();
  });
});

describe("the mock engine", () => {
  it("refuses to stop what it did not start", async () => {
    await expect(env.engine.call("running.stop", { pid: 1 })).rejects.toThrow("That program is not one this app started, or it has ended already.");
  });
});

describe("the preview panel", () => {
  const address = () => screen.getByRole("textbox", { name: "Address" });

  it("offers what is running for the thread's project, and goes there on a click", async () => {
    await loadThreadDetail(THREAD);
    const user = userEvent.setup();
    render(<PreviewPanel threadId={THREAD} />, { wrapper: TooltipProvider });
    const group = await screen.findByRole("group", { name: "Running now" });
    // Only this project's: the other project's server is not offered.
    expect(within(group).getAllByRole("button")).toHaveLength(1);
    await user.click(within(group).getByRole("button", { name: "Open localhost:5173, running now" }));
    expect(address()).toHaveValue("http://localhost:5173/");
  });

  it("goes to an address asked for from elsewhere, once", async () => {
    requestOpen(THREAD, "http://localhost:3000");
    render(<PreviewPanel threadId={THREAD} />, { wrapper: TooltipProvider });
    await waitFor(() => expect(address()).toHaveValue("http://localhost:3000/"));
    expect(usePreviewBus.getState().open).toBeNull();
  });
});

describe("starting the project's own app", () => {
  it("starts it from the Running list and shows it as running", async () => {
    const { RunningButton } = await import("./RunningButton");
    const { loadProjects } = await import("@/stores/projects");
    const { call } = await import("@/lib/engine");
    const { setupMockEngine } = await import("@/test/mockEngine");
    const env = await setupMockEngine();
    try {
      await loadProjects();
      const project = env.engine.data.projects.find((p) => p.setup.done)!;
      await call("projects.main", { project_id: project.id });
      await loadProjects();
      const user = userEvent.setup();
      render(
        <TooltipProvider>
          <RunningButton projectId={project.id} threadId={null} />
        </TooltipProvider>,
      );
      await user.click(screen.getByRole("button", { name: /^Running/ }));
      await user.click(await screen.findByRole("button", { name: `Run ${project.name}` }));
      await waitFor(async () => expect((await call("running.list", {})).servers.some((s) => s.project_id === project.id && s.command.startsWith("run:"))).toBe(true));
    } finally {
      env.stop();
    }
  });
});
