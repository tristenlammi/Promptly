import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineError } from "@/lib/engine";
import { ACME, diskOf, emitChanged, renderPanel, setup, spyCalls, user, type Env } from "./testkit";

let env: Env;
beforeEach(async () => {
  env = await setup();
});
afterEach(() => env.stop());

const row = (name: string) => screen.findByRole("treeitem", { name: new RegExp(`^${name.replace(".", "\\.")}`) });

describe("tree", () => {
  it("lists the top lazily and one folder per expansion", async () => {
    const calls = spyCalls(env);
    renderPanel(ACME);
    expect(await row("src")).toBeInTheDocument();
    expect(calls.of("files.list").map((p) => p.path)).toEqual([""]);

    await user().click(await row("src"));
    await row("components");
    expect(calls.of("files.list").map((p) => p.path)).toEqual(["", "src"]);
    // Folders first, ignored entries dimmed.
    const names = screen.getAllByRole("treeitem").map((r) => r.textContent ?? "");
    expect(names[0]).toMatch(/^node_modules/);
    expect(screen.getByRole("treeitem", { name: /^node_modules/ }).className).toMatch(/opacity-70/);
  });

  it("remembers what was open when the panel is shown again", async () => {
    const a = renderPanel(ACME);
    await user().click(await row("src"));
    await row("components");
    a.unmount();
    renderPanel(ACME);
    expect(await row("components")).toBeInTheDocument();
  });

  it("refreshes only the opened folders that contain the changed paths", async () => {
    const calls = spyCalls(env);
    renderPanel(ACME);
    await user().click(await row("src"));
    await row("components");
    calls.spy.mockClear();

    diskOf(env).write("src/fresh.ts", { kind: "text", text: "export {};\n" });
    emitChanged(env, ACME, ["src/fresh.ts"]);
    await row("fresh.ts");
    expect(calls.of("files.list").map((p) => p.path)).toEqual(["src"]);
  });

  it("refreshes everything open when the paths are empty", async () => {
    const calls = spyCalls(env);
    renderPanel(ACME);
    await user().click(await row("src"));
    await row("components");
    calls.spy.mockClear();

    diskOf(env).write("src/another.ts", { kind: "text", text: "1\n" });
    diskOf(env).write("top.txt", { kind: "text", text: "1\n" });
    emitChanged(env, ACME, []);
    await row("another.ts");
    await row("top.txt");
    expect(calls.of("files.list").map((p) => p.path).sort()).toEqual(["", "src"]);
  });

  it("says when a folder is cut off at the engine's limit", async () => {
    const real = env.engine.call.bind(env.engine);
    vi.spyOn(env.engine, "call").mockImplementation(((m: string, p: unknown, o: unknown) => {
      if (m === "files.list") {
        return Promise.resolve({
          entries: [{ name: "a.txt", path: "a.txt", is_dir: false, size: 1, ignored: false }],
          truncated: true,
        });
      }
      return (real as (m: string, p: unknown, o: unknown) => Promise<unknown>)(m, p, o);
    }) as never);
    renderPanel(ACME);
    expect(await screen.findByText(/Showing the first 5,000/)).toBeInTheDocument();
  });

  it("marks files the git store knows about", async () => {
    renderPanel(ACME);
    const readme = await row("README.md");
    await waitFor(() => expect(within(readme).getByLabelText("modified")).toBeInTheDocument());
    // A folder with changed files inside is marked too.
    expect(within(await row("src")).getByLabelText("contains changes")).toBeInTheDocument();
  });
});

describe("states", () => {
  it("has a state for no workspace", () => {
    renderPanel(null);
    expect(screen.getByText("No project open")).toBeInTheDocument();
  });

  it("says so when the folder has gone", async () => {
    const real = env.engine.call.bind(env.engine);
    vi.spyOn(env.engine, "call").mockImplementation(((m: string, p: unknown, o: unknown) => {
      if (m === "files.list") return Promise.reject(new EngineError({ code: "not_found", message: "That folder isn't there." }));
      return (real as (m: string, p: unknown, o: unknown) => Promise<unknown>)(m, p, o);
    }) as never);
    renderPanel(ACME);
    expect(await screen.findByText("This folder has gone")).toBeInTheDocument();
  });

  it("says so when the folder is empty", async () => {
    const real = env.engine.call.bind(env.engine);
    vi.spyOn(env.engine, "call").mockImplementation(((m: string, p: unknown, o: unknown) => {
      if (m === "files.list") return Promise.resolve({ entries: [] });
      return (real as (m: string, p: unknown, o: unknown) => Promise<unknown>)(m, p, o);
    }) as never);
    renderPanel(ACME);
    expect(await screen.findByText("This folder is empty")).toBeInTheDocument();
  });

  it("shows the engine's sentence when listing fails, and tries again", async () => {
    const real = env.engine.call.bind(env.engine);
    let fail = true;
    vi.spyOn(env.engine, "call").mockImplementation(((m: string, p: unknown, o: unknown) => {
      if (m === "files.list" && fail) return Promise.reject(new EngineError({ code: "internal", message: "The disk did not answer." }));
      return (real as (m: string, p: unknown, o: unknown) => Promise<unknown>)(m, p, o);
    }) as never);
    renderPanel(ACME);
    expect(await screen.findByText("The disk did not answer.")).toBeInTheDocument();
    fail = false;
    await user().click(screen.getByRole("button", { name: "Try again" }));
    expect(await row("src")).toBeInTheDocument();
  });

  it("says when the engine is not connected", async () => {
    env.engine.simulateDisconnect();
    await waitFor(() => expect(env.engine.state.status).not.toBe("open"));
    renderPanel(ACME);
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
    act(() => env.engine.simulateReconnect());
    expect(await row("src")).toBeInTheDocument();
  });
});

describe("keyboard", () => {
  it("moves with the arrows, opens with Enter, collapses and expands with Left and Right", async () => {
    renderPanel(ACME);
    await row("src");
    const tree = screen.getByRole("tree", { name: "Files" });
    const u = user();
    act(() => tree.focus());
    expect(tree.getAttribute("aria-activedescendant")).toBe("ft-0"); // focus lands on the first entry
    await u.keyboard("{ArrowDown}{ArrowDown}"); // src
    expect(tree.getAttribute("aria-activedescendant")).toBe("ft-2");

    await u.keyboard("{ArrowRight}");
    await row("components");
    expect(screen.getByRole("treeitem", { name: /^src/ })).toHaveAttribute("aria-expanded", "true");

    await u.keyboard("{ArrowRight}"); // into the folder
    expect(tree.getAttribute("aria-activedescendant")).toBe("ft-3");
    await u.keyboard("{ArrowLeft}"); // back up to the parent
    expect(tree.getAttribute("aria-activedescendant")).toBe("ft-2");
    await u.keyboard("{ArrowLeft}"); // collapse
    await waitFor(() => expect(screen.queryByRole("treeitem", { name: /^components/ })).toBeNull());

    // Type-ahead jumps by name; Enter opens a file.
    await u.keyboard("r");
    expect(tree.getAttribute("aria-activedescendant")).toBe(`ft-${screen.getAllByRole("treeitem").findIndex((r) => /^README/.test(r.textContent ?? ""))}`);
    await u.keyboard("{Enter}");
    expect(await screen.findByRole("tab", { name: /README\.md/ })).toBeInTheDocument();
  });
});
