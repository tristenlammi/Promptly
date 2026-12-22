import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { getCommands, runCommand } from "@/lib/commands";
import { PROJECT_IDS } from "@/lib/engine/mock";
import type { WorkspaceRef } from "@/protocol";
import { setupMockEngine } from "@/test/mockEngine";
import { resetTerminalStore, useTerminalStore } from "./store";
import type { TermHandle } from "./xterm";

/** A stand-in for xterm: records what it was given, so the logic around it can be tested. */
class FakeTerm implements TermHandle {
  static all: FakeTerm[] = [];
  /** What `fit()` answers (null = hidden). */
  static dims: { cols: number; rows: number } | null = { cols: 100, rows: 30 };
  static log: string[] = [];
  /** Answers xterm would give to the output it is written (the cursor-position query). */
  writes: string[] = [];
  dataCb: ((d: string) => void) | null = null;
  disposed = false;
  opened = 0;
  detached = 0;
  resets = 0;
  focused = 0;
  themed = 0;
  /** When set, `write` calls its callback only when `flush()` runs. */
  held: Array<() => void> = [];
  hold = false;
  constructor() {
    FakeTerm.all.push(this);
    FakeTerm.log.push("create");
  }
  write(data: string, done?: () => void) {
    this.writes.push(data);
    FakeTerm.log.push("write");
    // Like xterm: processing the query makes xterm answer through onData.
    const process = () => {
      if (data.includes("\x1b[6n")) this.dataCb?.("\x1b[1;1R");
      done?.();
    };
    if (this.hold) this.held.push(process);
    else process();
  }
  flush() {
    const h = this.held;
    this.held = [];
    h.forEach((f) => f());
  }
  onData(cb: (d: string) => void) {
    this.dataCb = cb;
    FakeTerm.log.push("onData");
    return () => {
      this.dataCb = null;
    };
  }
  open() {
    this.opened++;
  }
  detach() {
    this.detached++;
  }
  fit() {
    return FakeTerm.dims;
  }
  focus() {
    this.focused++;
  }
  static selection = "";
  static lines = "";
  getSelection() {
    return FakeTerm.selection;
  }
  tail() {
    return FakeTerm.lines;
  }
  paste(t: string) {
    this.dataCb?.(t);
  }
  reset() {
    this.resets++;
  }
  retheme() {
    this.themed++;
  }
  dispose() {
    this.disposed = true;
  }
  type(data: string) {
    this.dataCb?.(data);
  }
  get text() {
    return this.writes.join("");
  }
}

vi.mock("./xterm", () => ({
  SCROLLBACK_LINES: 5000,
  createTerm: async () => new FakeTerm(),
}));

import { TerminalDrawer } from "./index";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
const acme: WorkspaceRef = { kind: "project", project_id: PROJECT_IDS.acme };
const billing: WorkspaceRef = { kind: "project", project_id: PROJECT_IDS.billing };

function calls() {
  const spy = vi.spyOn(env.engine, "call");
  return spy;
}
const wrote = (spy: ReturnType<typeof calls>) =>
  spy.mock.calls.filter((c) => c[0] === "terminal.write").map((c) => (c[1] as { data: string }).data);
const resizes = (spy: ReturnType<typeof calls>) =>
  spy.mock.calls.filter((c) => c[0] === "terminal.resize").map((c) => c[1] as { cols: number; rows: number });

function renderDrawer(ws: WorkspaceRef | null) {
  const ui = (w: WorkspaceRef | null) => (
    <TooltipProvider>
      <div style={{ height: 300 }}>
        <TerminalDrawer workspace={w} />
      </div>
    </TooltipProvider>
  );
  const r = render(ui(ws));
  return { ...r, setWorkspace: (w: WorkspaceRef | null) => r.rerender(ui(w)) };
}

const tablist = () => screen.getByRole("tablist", { name: "Terminals" });
const tabNames = () => within(tablist()).queryAllByRole("tab").map((t) => t.textContent ?? "");

beforeEach(async () => {
  FakeTerm.all = [];
  FakeTerm.log = [];
  FakeTerm.dims = { cols: 100, rows: 30 };
  resetTerminalStore();
  env = await setupMockEngine();
});
afterEach(() => {
  env.stop();
  vi.restoreAllMocks();
});

describe("states", () => {
  it("shows an empty state without a workspace", () => {
    renderDrawer(null);
    expect(screen.getByText("No project open")).toBeInTheDocument();
  });

  it("offers a first terminal when there are none, and the new tab gets an xterm", async () => {
    const user = userEvent.setup();
    renderDrawer(acme);
    expect(await screen.findByText("No terminals yet")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open a terminal" }));
    await waitFor(() => expect(tabNames()).toHaveLength(1));
    await waitFor(() => expect(FakeTerm.all).toHaveLength(1));
    await waitFor(() => expect(FakeTerm.all[0]!.opened).toBeGreaterThan(0));
  });

  it("says plainly when the engine refuses (the limit)", async () => {
    const user = userEvent.setup();
    const sentence = "You already have 32 terminals open. Close one first.";
    const real = env.engine.call.bind(env.engine);
    vi.spyOn(env.engine, "call").mockImplementation(((m: string, p: unknown, o?: unknown) =>
      m === "terminal.open"
        ? Promise.reject(Object.assign(new Error(sentence), { code: "limit", name: "EngineError" }))
        : (real as (...a: unknown[]) => unknown)(m, p, o)) as typeof env.engine.call);
    renderDrawer(acme);
    await user.click(await screen.findByRole("button", { name: "New terminal" }));
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(tabNames()).toHaveLength(0);
  });

  it("shows a disconnected state, then re-attaches on reconnect", async () => {
    const user = userEvent.setup();
    renderDrawer(acme);
    await user.click(await screen.findByRole("button", { name: "New terminal" }));
    await waitFor(() => expect(FakeTerm.all[0]?.opened).toBeGreaterThan(0));
    const term = FakeTerm.all[0]!;
    act(() => env.engine.simulateDisconnect());
    expect(await screen.findByText(/Not connected to the engine/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New terminal" })).toBeDisabled();
    act(() => env.engine.simulateReconnect());
    await waitFor(() => expect(screen.queryByText(/Not connected to the engine/)).not.toBeInTheDocument());
    await waitFor(() => expect(term.resets).toBe(1));
    expect(FakeTerm.all).toHaveLength(1);
  });
});

describe("tabs follow the workspace", () => {
  it("lists the terminals of the workspace only, and keeps the others running", async () => {
    const t1 = await env.engine.call("terminal.open", { workspace: acme, cols: 80, rows: 24, title: "one", command: null });
    await env.engine.call("terminal.open", { workspace: billing, cols: 80, rows: 24, title: "two", command: null });
    const { setWorkspace } = renderDrawer(acme);
    await waitFor(() => expect(tabNames()).toEqual(["one"]));
    setWorkspace(billing);
    await waitFor(() => expect(tabNames()).toEqual(["two"]));
    setWorkspace(acme);
    await waitFor(() => expect(tabNames()).toEqual(["one"]));
    expect(env.engine.data.terminals.has(t1.id)).toBe(true);
    expect(env.engine.data.terminals.size).toBe(2);
  });

  it("closing a tab ends the terminal; double-click renames it (session memory)", async () => {
    const user = userEvent.setup();
    const t = await env.engine.call("terminal.open", { workspace: acme, cols: 80, rows: 24, title: "build", command: null });
    renderDrawer(acme);
    await waitFor(() => expect(tabNames()).toEqual(["build"]));
    await user.dblClick(screen.getByRole("tab"));
    const input = screen.getByLabelText("Terminal name");
    await user.clear(input);
    await user.type(input, "server{Enter}");
    await waitFor(() => expect(tabNames()).toEqual(["server"]));
    expect(useTerminalStore.getState().names[t.id]).toBe("server");
    await user.click(screen.getByRole("button", { name: "Close server" }));
    await waitFor(() => expect(tabNames()).toHaveLength(0));
    expect(env.engine.data.terminals.has(t.id)).toBe(false);
    expect(FakeTerm.all[0]!.disposed).toBe(true);
  });

  it("shows the exit code of an exited terminal and keeps it readable", async () => {
    const t = await env.engine.call("terminal.open", { workspace: acme, cols: 80, rows: 24, title: "job", command: null });
    renderDrawer(acme);
    await waitFor(() => expect(FakeTerm.all[0]?.writes.length).toBeGreaterThan(0));
    await env.engine.call("terminal.write", { terminal_id: t.id, data: "exit\r" });
    await waitFor(() => expect(screen.getByRole("tab")).toHaveTextContent("exit 0"));
    expect(FakeTerm.all[0]!.disposed).toBe(false);
    expect(FakeTerm.all[0]!.text).toContain("Process exited with code 0");
  });
});

describe("attach and output", () => {
  it("wires onData before anything is written, writes scrollback, then follows output", async () => {
    const user = userEvent.setup();
    const t = await env.engine.call("terminal.open", { workspace: acme, cols: 80, rows: 24, title: null, command: null });
    await waitFor(() => expect(env.engine.data.terminals.get(t.id)!.scrollback).not.toBe(""));
    const before = env.engine.data.terminals.get(t.id)!.scrollback;
    renderDrawer(acme);
    await waitFor(() => expect(FakeTerm.all).toHaveLength(1));
    const term = FakeTerm.all[0]!;
    await waitFor(() => expect(term.text).toBe(before));
    expect(FakeTerm.log.slice(0, 3)).toEqual(["create", "onData", "write"]);
    await user.click(screen.getByTestId("terminal-host"));
    term.type("echo hi\r");
    await waitFor(() => expect(term.text).toContain("hi"));
  });

  it("forwards onData live but not the answers xterm gives while replaying scrollback", async () => {
    const t = await env.engine.call("terminal.open", { workspace: acme, cols: 80, rows: 24, title: null, command: null });
    env.engine.data.terminals.get(t.id)!.scrollback = "boot\x1b[6n";
    const spy = calls();
    renderDrawer(acme);
    await waitFor(() => expect(FakeTerm.all[0]?.text).toContain("\x1b[6n"));
    // xterm answered the replayed query: dropped, not typed into the shell.
    expect(wrote(spy)).toEqual([]);
    // Live output with a query is answered and forwarded.
    await act(async () => {
      FakeTerm.all[0]!.write("\x1b[6n");
    });
    expect(wrote(spy)).toEqual(["\x1b[1;1R"]);
  });

  it("suppresses while the scrollback write is still being processed", async () => {
    const t = await env.engine.call("terminal.open", { workspace: acme, cols: 80, rows: 24, title: null, command: null });
    env.engine.data.terminals.get(t.id)!.scrollback = "old";
    const spy = calls();
    const orig = FakeTerm.prototype.write;
    FakeTerm.prototype.write = function (this: FakeTerm, d: string, cb?: () => void) {
      this.hold = true;
      orig.call(this, d, cb);
    };
    try {
      renderDrawer(acme);
      await waitFor(() => expect(FakeTerm.all[0]?.held.length).toBe(1));
      FakeTerm.all[0]!.type("typed during replay");
      expect(wrote(spy)).toEqual([]);
      FakeTerm.all[0]!.hold = false;
      FakeTerm.all[0]!.flush();
      FakeTerm.all[0]!.type("typed after");
      expect(wrote(spy)).toEqual(["typed after"]);
    } finally {
      FakeTerm.prototype.write = orig;
    }
  });

  it("answers the start-up query of a terminal opened a moment ago, even though it is replayed", async () => {
    const real = env.engine.call.bind(env.engine);
    const spy = vi.spyOn(env.engine, "call").mockImplementation((async (m: string, p: unknown, o?: unknown) => {
      const r = await (real as (...a: unknown[]) => Promise<Record<string, unknown>>)(m, p, o);
      return m === "terminal.attach" ? { ...r, scrollback: "\x1b[6n" } : r;
    }) as typeof env.engine.call);
    const user = userEvent.setup();
    renderDrawer(acme);
    await user.click(await screen.findByRole("button", { name: "New terminal" }));
    await waitFor(() => expect(wrote(spy)).toEqual(["\x1b[1;1R"]));
  });

  it("keeps a hidden tab receiving output", async () => {
    const user = userEvent.setup();
    const a = await env.engine.call("terminal.open", { workspace: acme, cols: 80, rows: 24, title: "a", command: null });
    await env.engine.call("terminal.open", { workspace: acme, cols: 80, rows: 24, title: "b", command: null });
    renderDrawer(acme);
    await waitFor(() => expect(FakeTerm.all).toHaveLength(2));
    // "a" is shown; "b" is hidden (never opened into the page).
    await waitFor(() => expect(FakeTerm.all[0]!.opened).toBeGreaterThan(0));
    expect(FakeTerm.all[1]!.opened).toBe(0);
    await env.engine.call("terminal.write", { terminal_id: a.id, data: "echo x\r" });
    await user.click(screen.getByRole("tab", { name: /b/ }));
    await waitFor(() => expect(FakeTerm.all[1]!.opened).toBeGreaterThan(0));
    await waitFor(() => expect(FakeTerm.all[0]!.detached).toBeGreaterThan(0));
  });

  it("keeps at most 8 xterm instances alive", async () => {
    for (let i = 0; i < 10; i++) {
      await env.engine.call("terminal.open", { workspace: acme, cols: 80, rows: 24, title: `t${i}`, command: null });
    }
    renderDrawer(acme);
    await waitFor(() => expect(FakeTerm.all.length).toBeGreaterThanOrEqual(10));
    await waitFor(() => expect(FakeTerm.all.filter((t) => !t.disposed)).toHaveLength(8));
  });
});

describe("resize", () => {
  it("tells the engine only when columns or rows changed", async () => {
    const spy = calls();
    const t = await env.engine.call("terminal.open", { workspace: acme, cols: 80, rows: 24, title: null, command: null });
    renderDrawer(acme);
    await waitFor(() => expect(resizes(spy)).toEqual([{ terminal_id: t.id, cols: 100, rows: 30 }]));
    // Same size again: nothing is sent.
    fireEvent(window, new Event("resize"));
    await new Promise((r) => setTimeout(r, 150));
    expect(resizes(spy)).toHaveLength(1);
    FakeTerm.dims = { cols: 120, rows: 30 };
    fireEvent(window, new Event("resize"));
    await waitFor(() => expect(resizes(spy)).toHaveLength(2));
    expect(env.engine.data.terminals.get(t.id)!.terminal.cols).toBe(120);
  });

  it("never fits a hidden terminal (no size)", async () => {
    const spy = calls();
    FakeTerm.dims = null;
    await env.engine.call("terminal.open", { workspace: acme, cols: 80, rows: 24, title: null, command: null });
    renderDrawer(acme);
    await waitFor(() => expect(FakeTerm.all[0]?.opened).toBeGreaterThan(0));
    fireEvent(window, new Event("resize"));
    await new Promise((r) => setTimeout(r, 150));
    expect(resizes(spy)).toEqual([]);
  });
});

describe("project scripts and terminal.run", () => {
  it("runs a script in a new tab named after it", async () => {
    const user = userEvent.setup();
    renderDrawer(acme);
    await screen.findByText("No terminals yet");
    await user.click(screen.getByRole("button", { name: "Run a project script" }));
    await user.click(await screen.findByRole("menuitem", { name: "test" }));
    await waitFor(() => expect(tabNames()).toEqual(["test"]));
    const rec = [...env.engine.data.terminals.values()][0]!;
    expect(rec.terminal.title).toBe("test");
    await waitFor(() => expect(rec.scrollback).toContain("npm test"));
  });

  it("lists no scripts for a project without any", async () => {
    const user = userEvent.setup();
    renderDrawer({ kind: "project", project_id: PROJECT_IDS.notes });
    await user.click(await screen.findByRole("button", { name: "Run a project script" }));
    expect(await screen.findByText("No scripts for this project yet")).toBeInTheDocument();
  });

  it("terminal.run opens the drawer and runs the command in a new tab", async () => {
    const cmd = getCommands().find((c) => c.id === "terminal.run");
    expect(cmd).toBeTruthy();
    const { updateUiSettings } = await import("@/stores");
    updateUiSettings({ layout: { terminalOpen: false } });
    await act(async () => {
      await cmd!.run({ workspace: acme, command: "echo signed-in", title: "Sign in" });
    });
    const { getLayout } = await import("@/app/layout");
    expect(getLayout().terminalOpen).toBe(true);
    const rec = [...env.engine.data.terminals.values()][0]!;
    expect(rec.terminal.title).toBe("Sign in");
    await waitFor(() => expect(rec.scrollback).toContain("signed-in"));
    // And through runCommand, the way other features ask.
    expect(runCommand("terminal.run", { workspace: acme, command: "echo two" })).toBe(true);
    await waitFor(() => expect(env.engine.data.terminals.size).toBe(2));
    // A tab opened while the drawer was closed shows up when it mounts.
    renderDrawer(acme);
    await waitFor(() => expect(tabNames()).toEqual(["Sign in", "echo two"]));
  });
});

describe("theme", () => {
  it("re-themes live when the theme changes", async () => {
    await env.engine.call("terminal.open", { workspace: acme, cols: 80, rows: 24, title: null, command: null });
    renderDrawer(acme);
    await waitFor(() => expect(FakeTerm.all).toHaveLength(1));
    await act(async () => {
      document.documentElement.dataset.theme = "dark";
      await Promise.resolve();
    });
    await waitFor(() => expect(FakeTerm.all[0]!.themed).toBeGreaterThan(0));
  });
});

describe("sending output to the agent", () => {
  const thread: WorkspaceRef = { kind: "thread", thread_id: "t-readme" };

  async function openOne(ws: WorkspaceRef) {
    const { getDraft, resetComposerStore } = await import("@/features/composer/draftStore");
    resetComposerStore();
    FakeTerm.selection = "";
    FakeTerm.lines = "";
    const user = userEvent.setup();
    renderDrawer(ws);
    await user.click(await screen.findByRole("button", { name: "Open a terminal" }));
    await waitFor(() => expect(tabNames()).toHaveLength(1));
    return { user, getDraft };
  }

  it("sends what is selected, and without a selection the terminal's last lines", async () => {
    const { user, getDraft } = await openOne(thread);
    const send = screen.getByRole("button", { name: /^Send output to the agent/ });

    FakeTerm.lines = "$ npm test\u001b[31m\n  1 failing  \r\n\n";
    await user.click(send);
    expect(getDraft("t-readme").snippets).toEqual([{ title: tabNames()[0], text: "$ npm test\n  1 failing" }]);

    FakeTerm.selection = "AssertionError: expected 3 to be 4";
    await user.click(send);
    expect(getDraft("t-readme").snippets?.[1]?.text).toBe("AssertionError: expected 3 to be 4");
  });

  it("says so when the terminal has nothing yet, and is not offered outside a thread", async () => {
    const { user, getDraft } = await openOne(thread);
    await user.click(screen.getByRole("button", { name: /^Send output to the agent/ }));
    expect(getDraft("t-readme").snippets ?? []).toHaveLength(0);
    cleanup();
    await openOne(acme);
    expect(screen.queryByRole("button", { name: /^Send output to the agent/ })).not.toBeInTheDocument();
  });
});
