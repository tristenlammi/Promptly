import { useAddingStore } from "./adding";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { EngineError } from "@/lib/engine";
import { PROJECT_IDS } from "@/lib/engine/mock";
import { getCommands, runCommand } from "@/lib/commands";
import { installKeyListener } from "@/lib/keys";
import { createThreadAndOpen } from "@/app/actions";
import { removeThread, upsertThread, updateSettings, updateUiSettings, useProjectsStore, useProvidersStore, useSettingsStore, useThreadsStore } from "@/stores";
import type { Thread } from "@/protocol";
import { setupMockEngine } from "@/test/mockEngine";
import { AppDialogs, Sidebar } from "./index";
import { closeNewThread } from "./NewThreadDialog";
import { addProject } from "./ops";

let env: Awaited<ReturnType<typeof setupMockEngine>>;

beforeEach(async () => {
  window.location.hash = "";
  env = await setupMockEngine();
});
afterEach(() => {
  closeNewThread();
  useAddingStore.setState({ open: false });
  env.stop();
  delete (window as unknown as { __PP_SHELL__?: unknown }).__PP_SHELL__;
  window.location.hash = "";
  vi.restoreAllMocks();
});

/** Shows the sidebar with every project opened up, unless `folded`: the way it starts. */
async function renderSidebar({ folded = false }: { folded?: boolean } = {}) {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <Sidebar />
      <AppDialogs />
    </TooltipProvider>,
  );
  await screen.findByRole("link", { name: /^acme-web/ });
  await waitFor(() => expect(Object.keys(useThreadsStore.getState().byId).length).toBeGreaterThan(5));
  await waitFor(() => expect(useSettingsStore.getState().settings).not.toBeNull());
  if (!folded) act(() => updateUiSettings({ sidebar: { open: Object.fromEntries(Object.values(PROJECT_IDS).map((id) => [id, true])) } }));
  return user;
}

/** A project's row: the link that opens its Main chat. */
const projectLink = (name: string) => screen.getByRole("link", { name: new RegExp(`^${name}`) });
/** The row of a project, with its chevron and its buttons. */
const projectRow = (id: string) => document.querySelector<HTMLElement>(`[data-row-key="p:${id}"]`)!;
const NOTES_MAIN = "t-notes-main";
const showFilters = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Filter threads" }));

const rowKeys = () => Array.from(document.querySelectorAll<HTMLElement>("[data-row-key]")).map((e) => e.dataset.rowKey);
const threadLink = (title: string) => screen.getAllByTitle(title)[screen.getAllByTitle(title).length - 1]!;
const dataOf = (id: string) => env.engine.data.threads.get(id)!.thread;

describe("one row per project", () => {
  it("starts as nothing but the projects, each saying how all of it stands", async () => {
    await renderSidebar({ folded: true });
    expect(rowKeys()).toEqual([`p:${PROJECT_IDS.acme}`, `p:${PROJECT_IDS.billing}`, `p:${PROJECT_IDS.notes}`]);
    // Two chats of acme-web wait; in notes one helper does, which counts once.
    expect(projectLink("acme-web")).toHaveTextContent("2 need you");
    expect(projectLink("notes")).toHaveTextContent("Needs you: Draft the weekly summary");
    expect(projectLink("billing-service")).toHaveTextContent("To read: Retry failed webhooks with backoff");
  });

  it("goes straight to what waits from the count on the row, and through all of it from the heading", async () => {
    const user = await renderSidebar({ folded: true });
    await user.click(screen.getByRole("button", { name: "1 chat needs you in notes" }));
    expect(window.location.hash).toBe("#/t/t-notes-h-draft");
    // The row stands for the chat that is folded away inside it.
    expect(projectLink("notes")).toHaveAttribute("aria-current", "true");
    await user.click(screen.getByRole("button", { name: "3 need you" }));
    expect(["#/t/t-dark-mode", "#/t/t-showcase"]).toContain(window.location.hash);
    act(() => {
      for (const t of Object.values(useThreadsStore.getState().byId)) if (t.status === "needs_you") upsertThread({ ...t, status: "idle" });
    });
    expect(screen.queryByRole("button", { name: /needs? you/ })).not.toBeInTheDocument();
  });

  it("moves from project to project with next thread, also from a chat that is folded away", async () => {
    window.location.hash = "#/t/t-notes-h-draft";
    await renderSidebar({ folded: true });
    const uninstall = installKeyListener();
    try {
      const user = userEvent.setup();
      await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
      // Notes is the only one with a Main chat here, so it goes round to it.
      await waitFor(() => expect(window.location.hash).toBe(`#/t/${NOTES_MAIN}`));
    } finally {
      uninstall();
    }
  });
});

describe("the list", () => {
  it("groups threads under projects, newest project and newest thread first, archived hidden", async () => {
    await renderSidebar();
    const keys = rowKeys();
    const at = (k: string) => keys.indexOf(k);
    expect(at(`p:${PROJECT_IDS.acme}`)).toBeLessThan(at(`p:${PROJECT_IDS.billing}`));
    expect(at(`p:${PROJECT_IDS.billing}`)).toBeLessThan(at(`p:${PROJECT_IDS.notes}`));
    // Inside a project: latest update first.
    const acme = keys.slice(at(`p:${PROJECT_IDS.acme}`) + 1, at(`p:${PROJECT_IDS.billing}`)).filter((k) => k?.startsWith("t:"));
    const updated = acme.map((k) => dataOf(k!.slice(2)).updated_at);
    expect(updated).toEqual([...updated].sort((a, b) => b - a));
    expect(screen.queryByTitle("Upgrade to React 19")).not.toBeInTheDocument();
  });

  it("highlights the open thread", async () => {
    window.location.hash = "#/t/t-flaky";
    await renderSidebar();
    expect(threadLink("Investigate flaky date test")).toHaveAttribute("aria-current", "page");
    expect(threadLink("Tidy up the README")).not.toHaveAttribute("aria-current");
  });

  it("draws a nested thread on one line, with the full title as a tooltip", async () => {
    await renderSidebar();
    const link = threadLink("Try Codex on the login form");
    expect(link).toHaveTextContent("Try Codex on the login form");
    expect(link.closest("[data-row-key]")).toHaveStyle({ height: "30px" });
  });

  it("marks a worktree thread, and names its branch", async () => {
    await renderSidebar();
    const link = threadLink("Fix dark mode contrast in settings");
    expect(within(link).getByRole("img", { name: "Own worktree" })).toBeInTheDocument();
    expect(within(link).getByTitle(/on pp\/dark-contrast/)).toBeInTheDocument();
  });

  it("draws a mark for every state", async () => {
    await renderSidebar();
    act(() => {
      const t = dataOf("t-schema");
      upsertThread({ ...t, status: "running", unread: false });
    });
    expect(within(threadLink("Fix dark mode contrast in settings")).getByRole("img", { name: "Needs you" })).toBeInTheDocument();
    expect(within(threadLink("Investigate flaky date test")).getByRole("img", { name: "Failed" })).toBeInTheDocument();
    expect(within(threadLink("Tidy up the README")).getByRole("img", { name: "Unread" })).toBeInTheDocument();
    expect(within(threadLink("Make API errors readable")).getByRole("img", { name: "Idle" })).toBeInTheDocument();
    expect(within(threadLink("Explain the invoice SQL schema")).getByRole("status", { name: "Running" })).toBeInTheDocument();
  });

  it("marks a project whose folder is gone", async () => {
    await renderSidebar();
    expect(screen.queryByText("Folder missing")).not.toBeInTheDocument();
    act(() => {
      useProjectsStore.setState((s) => ({ projects: s.projects.map((p) => (p.id === PROJECT_IDS.notes ? { ...p, exists: false } : p)) }));
    });
    expect(projectLink("notes")).toHaveTextContent("Folder missing");
  });

  it("draws only the visible part of a long list", async () => {
    await renderSidebar();
    act(() => {
      const base = dataOf("t-schema");
      for (let i = 0; i < 300; i++) upsertThread({ ...base, id: `bulk-${i}`, title: `Bulk ${i}`, updated_at: i });
    });
    expect(screen.queryAllByTitle(/^Bulk /).length).toBeLessThan(300);
  });
});

describe("a project's row is its Main chat", () => {
  it("has no Main row of its own, and shows on its mark how the project stands", async () => {
    await renderSidebar();
    expect(rowKeys()).not.toContain(`t:${NOTES_MAIN}`);
    const mark = () => projectLink("notes").querySelector<HTMLElement>("[data-standing]")?.dataset.standing;
    expect(mark()).toBe("waiting");
    const quiet = () => {
      for (const t of Object.values(useThreadsStore.getState().byId)) if (t.project_id === PROJECT_IDS.notes) upsertThread({ ...t, status: "idle", unread: false });
    };
    act(quiet);
    expect(mark()).toBeUndefined();
    act(() => upsertThread({ ...dataOf(NOTES_MAIN), status: "running", unread: false }));
    expect(mark()).toBe("running");
    expect(projectLink("notes")).toHaveTextContent("Working");
    act(() => upsertThread({ ...dataOf(NOTES_MAIN), status: "idle", unread: true }));
    expect(mark()).toBe("unread");
    expect(projectLink("notes")).toHaveTextContent("To read: Main");
  });

  it("says how many fixes are ready, and a click opens Main with the issues beside it", async () => {
    const user = await renderSidebar();
    const row = () => within(projectRow(PROJECT_IDS.notes));
    const pill = await row().findByRole("button", { name: "1 fix" });
    expect(pill).toHaveClass("text-accent-text");
    // Only where issues are on and a fix waits.
    expect(within(projectRow(PROJECT_IDS.acme)).queryByRole("button", { name: /\d+ fix/ })).toBeNull();
    // It is beside the row's link, not part of it.
    expect(projectLink("notes")).not.toHaveTextContent("1 fix");

    await user.click(pill);
    expect(window.location.hash).toBe(`#/t/${NOTES_MAIN}`);
    await waitFor(() => expect((env.engine.data.settings.ui as { layout?: object }).layout).toMatchObject({ rightOpen: true, rightTab: "issues" }));

    // It follows the engine: merged, nothing waits.
    await env.engine.call("issues.merge", { issue_id: "iss-notes-export" });
    await waitFor(() => expect(row().queryByRole("button", { name: /\d+ fix/ })).toBeNull());
  });

  it("opens Main on a click, and is the current row while Main is open", async () => {
    const user = await renderSidebar();
    const notes = projectLink("notes");
    expect(notes).toHaveAttribute("href", `#/t/${NOTES_MAIN}`);
    expect(notes).not.toHaveAttribute("aria-current");
    await user.click(notes);
    expect(window.location.hash).toBe(`#/t/${NOTES_MAIN}`);
    expect(projectLink("notes")).toHaveAttribute("aria-current", "page");
    expect(projectLink("notes").parentElement).toHaveClass("bg-active");
    expect(projectLink("acme-web")).not.toHaveAttribute("aria-current");
  });

  it("goes to the project (which sets up or makes Main) while no Main is known, and is current there", async () => {
    const user = await renderSidebar();
    const acme = projectLink("acme-web");
    expect(acme).toHaveAttribute("href", `#/p/${PROJECT_IDS.acme}`);
    await user.click(acme);
    expect(window.location.hash).toBe(`#/p/${PROJECT_IDS.acme}`);
    expect(projectLink("acme-web")).toHaveAttribute("aria-current", "page");
    // Opened up, a chat that is not its Main has a row of its own to light.
    await user.click(threadLink("Investigate flaky date test"));
    expect(projectLink("acme-web")).not.toHaveAttribute("aria-current");
  });

  it("hides and shows the nested chats with the chevron, which a project without any does not have", async () => {
    const user = await renderSidebar();
    const row = () => within(projectRow(PROJECT_IDS.notes));
    expect(screen.getByTitle("Collect last week's meeting notes · researcher")).toBeInTheDocument();
    const hide = row().getByRole("button", { name: "Hide nested chats" });
    expect(hide).toHaveAttribute("aria-expanded", "true");
    await user.click(hide);
    expect(screen.queryByTitle("Collect last week's meeting notes · researcher")).not.toBeInTheDocument();
    expect(screen.queryByTitle("Brainstorm names for the digest")).not.toBeInTheDocument();
    // The click on the chevron is not a click on the row.
    expect(window.location.hash).toBe("");
    const show = row().getByRole("button", { name: "Show nested chats" });
    expect(show).toHaveAttribute("aria-expanded", "false");
    await user.click(show);
    expect(screen.getByTitle("Collect last week's meeting notes · researcher")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add project" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a project" });
    await user.type(within(dialog).getByRole("textbox", { name: "Folder" }), "/home/sam/code/bare{Enter}");
    await screen.findByRole("link", { name: /^bare/ });
    const bare = Array.from(document.querySelectorAll<HTMLElement>("[data-row-key^='p:']")).find((el) => within(el).queryByText("bare"))!;
    expect(within(bare).queryByRole("button", { name: /nested chats/ })).not.toBeInTheDocument();
  });

  it("nests Main's helpers first, then the project's other threads", async () => {
    await renderSidebar();
    const keys = rowKeys();
    const at = keys.indexOf(`p:${PROJECT_IDS.notes}`);
    const mine = keys.slice(at + 1).filter((k) => !k!.startsWith("p:"));
    const firstThread = mine.findIndex((k) => k!.startsWith("t:"));
    expect(mine.slice(0, 3).sort()).toEqual(["h:t-notes-h-actions", "h:t-notes-h-collect", "h:t-notes-h-draft"]);
    // The three that made versions for Main come after them, older.
    expect(mine.slice(3, 6).sort()).toEqual(["h:t-notes-v-cards", "h:t-notes-v-list", "h:t-notes-v-timeline"]);
    expect(firstThread).toBe(6);
    expect(mine.slice(6).every((k) => k!.startsWith("t:"))).toBe(true);
    const brainstorm = screen.getByTitle("Brainstorm names for the digest").closest<HTMLElement>("[data-row-key]")!.dataset.rowKey;
    expect(mine.slice(3)).toContain(brainstorm);
  });
});

describe("helpers", () => {
  const MAIN = "t-readme";
  const helper = (id: string, name: string, task: string, patch: Partial<Thread> = {}): Thread => ({
    ...structuredClone(dataOf(MAIN)),
    id,
    title: `${name}: ${task}`,
    status: "idle",
    unread: false,
    helper: { of: MAIN, name, task, review: "none", in_review: false },
    ...patch,
  });
  const asMain = () =>
    act(() => {
      useProjectsStore.setState((s) => ({ projects: s.projects.map((p) => (p.id === PROJECT_IDS.acme ? { ...p, setup: { ...p.setup, main_thread: MAIN } } : p)) }));
    });

  it("nests Main's helpers right under the project, by task and helper, with how each stands, and opens one on a click", async () => {
    const user = await renderSidebar();
    asMain();
    const t = Date.now();
    act(() => {
      upsertThread(helper("h-run", "reader", "Count the tests", { status: "running", updated_at: t }));
      upsertThread(helper("h-ask", "writer", "Draft the notes", { status: "needs_you", updated_at: t - 1 }));
      upsertThread(helper("h-done", "reader", "Read the README", { unread: true, updated_at: t - 2 }));
      upsertThread(helper("h-old", "reader", "List the files", { updated_at: t - 3 }));
    });
    const keys = rowKeys();
    const at = keys.indexOf(`p:${PROJECT_IDS.acme}`);
    expect(keys.slice(at + 1, at + 5)).toEqual(["h:h-run", "h:h-ask", "h:h-done", "h:h-old"]);
    // Then the project's other threads; Main and the helpers are no threads of their own.
    expect(keys[at + 5]).toMatch(/^t:/);
    expect(keys).not.toContain(`t:${MAIN}`);
    expect(keys).not.toContain("t:h-run");

    const run = screen.getByTitle("Count the tests · reader");
    expect(run).toHaveTextContent("Count the tests· reader");
    expect(within(run).getByRole("img", { name: "Working" })).toBeInTheDocument();
    expect(within(screen.getByTitle("Read the README · reader")).getByRole("img", { name: "Finished" })).toBeInTheDocument();
    expect(within(screen.getByTitle("List the files · reader")).getByRole("img", { name: "Idle" })).toBeInTheDocument();
    expect(within(screen.getByTitle("Draft the notes · writer")).getByRole("img", { name: "Needs you" })).toBeInTheDocument();

    await user.click(run);
    expect(window.location.hash).toBe("#/t/h-run");
    expect(screen.getByTitle("Count the tests · reader")).toHaveAttribute("aria-current", "page");
  });

  it("nests the helpers of another thread one level deeper, under that thread", async () => {
    await renderSidebar();
    act(() => upsertThread(helper("h-deep", "reader", "Look around", { updated_at: Date.now() })));
    const keys = rowKeys();
    expect(keys[keys.indexOf(`t:${MAIN}`) + 1]).toBe("h:h-deep");
    const deep = screen.getByTitle("Look around · reader").closest("[data-thread-id]")!;
    const shallow = screen.getByTitle("Collect last week's meeting notes · researcher").closest("[data-thread-id]")!;
    expect(deep).toHaveClass("pl-12");
    expect(shallow).toHaveClass("pl-8");
  });

  it("folds the older idle helpers and the archived ones into one row that opens in place", async () => {
    const user = await renderSidebar();
    asMain();
    const t = Date.now();
    act(() => {
      for (let i = 0; i < 7; i++) upsertThread(helper(`h-${i}`, "reader", `Task ${i}`, { updated_at: t - i }));
      upsertThread(helper("h-arch", "reader", "Filed away", { updated_at: t - 50, archived: true }));
    });
    expect(screen.getByTitle("Task 4 · reader")).toBeInTheDocument();
    expect(screen.queryByTitle("Task 5 · reader")).not.toBeInTheDocument();
    expect(screen.queryByTitle("Filed away · reader")).not.toBeInTheDocument();
    const fold = screen.getByRole("button", { name: "3 finished" });
    expect(fold).toHaveAttribute("aria-expanded", "false");

    await user.click(fold);
    expect(screen.getByRole("button", { name: "3 finished" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTitle("Task 5 · reader")).toBeInTheDocument();
    expect(screen.getByTitle("Task 6 · reader")).toBeInTheDocument();
    expect(screen.getByTitle("Filed away · reader")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "3 finished" }));
    expect(screen.queryByTitle("Task 6 · reader")).not.toBeInTheDocument();
  });

  it("keeps side chats out of the list", async () => {
    await renderSidebar();
    act(() => upsertThread({ ...structuredClone(dataOf(MAIN)), id: "side-1", title: "Side chat", side_of: MAIN }));
    expect(rowKeys()).not.toContain("t:side-1");
    expect(screen.queryByTitle("Side chat")).not.toBeInTheDocument();
  });
});

describe("filters", () => {
  it("filters by title as you type", async () => {
    const user = await renderSidebar();
    await user.type(screen.getByRole("textbox", { name: "Search projects and threads" }), "readme");
    expect(screen.getByTitle("Tidy up the README")).toBeInTheDocument();
    expect(screen.queryByTitle("Investigate flaky date test")).not.toBeInTheDocument();
    expect(screen.queryByText("billing-service")).not.toBeInTheDocument();
    await user.clear(screen.getByRole("textbox", { name: "Search projects and threads" }));
    expect(screen.getByTitle("Investigate flaky date test")).toBeInTheDocument();
  });

  it("shows only unread threads, and only running ones", async () => {
    const user = await renderSidebar();
    expect(screen.queryByRole("button", { name: /^Unread/ })).not.toBeInTheDocument();
    await showFilters(user);
    await user.click(screen.getByRole("button", { name: /^Unread/ }));
    expect(screen.getByTitle("Tidy up the README")).toBeInTheDocument();
    expect(screen.queryByTitle("Investigate flaky date test")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Unread/ }));
    act(() => upsertThread({ ...dataOf("t-schema"), status: "running" }));
    await user.click(screen.getByRole("button", { name: /^Running/ }));
    expect(screen.getByTitle("Explain the invoice SQL schema")).toBeInTheDocument();
    expect(screen.queryByTitle("Tidy up the README")).not.toBeInTheDocument();
  });

  it("shows archived threads only when asked", async () => {
    const user = await renderSidebar();
    expect(screen.queryByTitle("Upgrade to React 19")).not.toBeInTheDocument();
    await showFilters(user);
    await user.click(screen.getByRole("button", { name: /^Archived/ }));
    expect(await screen.findByTitle("Upgrade to React 19")).toBeInTheDocument();
    expect(screen.queryByTitle("Tidy up the README")).not.toBeInTheDocument();
  });

  it("keeps a project listed when it or a nested chat matches, and finds a project by its name", async () => {
    const user = await renderSidebar();
    const search = screen.getByRole("textbox", { name: "Search projects and threads" });
    await user.type(search, "readme");
    expect(projectLink("acme-web")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^notes/ })).not.toBeInTheDocument();
    await user.clear(search);
    await user.type(search, "billing");
    expect(projectLink("billing-service")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^acme-web/ })).not.toBeInTheDocument();
    await user.clear(search);
    // Running: notes has a helper at work under Main.
    await showFilters(user);
    await user.click(screen.getByRole("button", { name: /^Running/ }));
    expect(projectLink("notes")).toBeInTheDocument();
    expect(screen.getByTitle("Collect last week's meeting notes · researcher")).toBeInTheDocument();
    expect(screen.queryByTitle("Draft the weekly summary · writer")).not.toBeInTheDocument();
  });

  it("says when nothing matches", async () => {
    const user = await renderSidebar();
    await user.type(screen.getByRole("textbox", { name: "Search projects and threads" }), "zzzz");
    expect(screen.getByText("Nothing matches")).toBeInTheDocument();
  });
});

describe("new thread", () => {
  it("creates a thread with the defaults and opens it", async () => {
    const user = await renderSidebar();
    const spy = vi.spyOn(env.engine, "call");
    await user.click(screen.getByRole("button", { name: "New thread" }));
    const dialog = await screen.findByRole("dialog", { name: "New thread" });
    await user.click(within(dialog).getByRole("button", { name: "Create with Claude Code" }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/t\//));
    const create = spy.mock.calls.find((c) => c[0] === "threads.create");
    expect(create?.[1]).toMatchObject({ project_id: PROJECT_IDS.acme, provider_id: "claude", mode: "build", workspace: { kind: "local" } });
    expect(spy.mock.calls.some((c) => c[0] === "turns.start")).toBe(false);
  });

  it("with a first message, Enter creates the thread and sends the message", async () => {
    const user = await renderSidebar();
    const spy = vi.spyOn(env.engine, "call");
    await user.click(screen.getByRole("button", { name: "New thread" }));
    const dialog = await screen.findByRole("dialog", { name: "New thread" });
    await user.click(within(dialog).getByRole("radio", { name: "Plan" }));
    const box = within(dialog).getByRole("textbox", { name: "First message" });
    await user.click(box);
    await user.keyboard("Add a spinner{Enter}");
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/t\//));
    const create = spy.mock.calls.find((c) => c[0] === "threads.create")?.[1] as Record<string, unknown>;
    expect(create).toMatchObject({ mode: "plan", title: "Add a spinner", model: "claude-opus-4-5", effort: "high" });
    const start = spy.mock.calls.find((c) => c[0] === "turns.start")?.[1];
    expect(start).toMatchObject({ input: [{ type: "text", text: "Add a spinner" }], mode: "plan", model: "claude-opus-4-5" });
  });

  describe("which agent it starts with", () => {
    /** No agent chosen anywhere: the project's own default (the seed's acme-web has one) is cleared. */
    const noProjectDefault = async () => {
      for (const p of env.engine.data.projects) await env.engine.call("projects.update", { project_id: p.id, default_provider: null });
    };
    const agentValue = (dialog: HTMLElement) => within(dialog).getByRole("combobox", { name: "Agent" });
    const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole("button", { name: "New thread" }));
      return await screen.findByRole("dialog", { name: "New thread" });
    };

    it("follows the person's own choice, shown next to the button", async () => {
      await noProjectDefault();
      await updateSettings({ default_provider: "codex" });
      // Codex is signed out in the mock; signed in it is usable.
      const codex = env.engine.data.providers.find((p) => p.id === "codex")!;
      codex.installed = true;
      codex.auth = { status: "signed_in", account: null, plan: null };
      const user = await renderSidebar();
      await act(async () => {
        const { providers } = await env.engine.call("providers.list", {});
        useProvidersStore.setState({ providers });
      });
      const dialog = await openDialog(user);
      expect(agentValue(dialog)).toHaveTextContent("Codex");
      expect(within(dialog).getByRole("button", { name: /^Create with Codex$/ })).toBeEnabled();
    });

    it("else the agent of the most recent thread", async () => {
      await noProjectDefault();
      await updateSettings({ default_provider: null });
      const user = await renderSidebar();
      const newest = Object.values(useThreadsStore.getState().byId).sort((a, b) => b.created_at - a.created_at)[0]!;
      const dialog = await openDialog(user);
      const name = useProvidersStore.getState().providers.find((p) => p.id === newest.provider_id)!.name;
      expect(agentValue(dialog)).toHaveTextContent(name);
      expect(within(dialog).getByRole("button", { name: `Create with ${name}` })).toBeInTheDocument();
    });

    it("else none: Enter only focuses the picker, says to choose an agent, and starts nothing", async () => {
      await noProjectDefault();
      await updateSettings({ default_provider: null });
      env.engine.data.threads.clear();
      const user = userEvent.setup();
      render(
        <TooltipProvider>
          <Sidebar />
          <AppDialogs />
        </TooltipProvider>,
      );
      await screen.findByRole("link", { name: /^acme-web/ });
      const spy = vi.spyOn(env.engine, "call");
      const dialog = await openDialog(user);
      expect(within(dialog).getByText("Choose an agent")).toBeInTheDocument();
      const create = within(dialog).getByRole("button", { name: "Create thread" });
      expect(create).toBeDisabled();
      const box = within(dialog).getByRole("textbox", { name: "First message" });
      await user.click(box);
      await user.keyboard("Do the thing{Enter}");
      expect(agentValue(dialog)).toHaveFocus();
      expect(spy.mock.calls.some((c) => c[0] === "threads.create" || c[0] === "turns.start")).toBe(false);
      expect(window.location.hash).toBe("");
    });

    it("never preselects the demo agent while a real one is ready", async () => {
      await noProjectDefault();
      await updateSettings({ default_provider: null });
      for (const t of env.engine.data.threads.values()) t.thread.provider_id = "fake";
      const user = await renderSidebar();
      const dialog = await openDialog(user);
      expect(within(dialog).getByText("Choose an agent")).toBeInTheDocument();
    });
  });

  describe("Enter in the message box", () => {
    const openBox = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole("button", { name: "New thread" }));
      const dialog = await screen.findByRole("dialog", { name: "New thread" });
      return { dialog, box: within(dialog).getByRole("textbox", { name: "First message" }) };
    };

    it("does not create the thread while an input method is composing, and does once the text is confirmed", async () => {
      const user = await renderSidebar();
      const spy = vi.spyOn(env.engine, "call");
      const { box } = await openBox(user);
      fireEvent.keyDown(box, { key: "Enter", isComposing: true });
      fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
      expect(spy.mock.calls.some((c) => c[0] === "threads.create")).toBe(false);
      fireEvent.keyDown(box, { key: "Enter" });
      await waitFor(() => expect(spy.mock.calls.some((c) => c[0] === "threads.create")).toBe(true));
    });

    it("leaves Shift+Enter for a new line", async () => {
      const user = await renderSidebar();
      const spy = vi.spyOn(env.engine, "call");
      const { box } = await openBox(user);
      await user.click(box);
      await user.keyboard("one{Shift>}{Enter}{/Shift}two");
      expect(box).toHaveValue("one\ntwo");
      expect(spy.mock.calls.some((c) => c[0] === "threads.create")).toBe(false);
    });

    it("pressed before the agents and settings have arrived, waits for them and then creates the thread (not dropped)", async () => {
      const user = await renderSidebar();
      const settings = useSettingsStore.getState().settings;
      useSettingsStore.setState({ settings: null });
      const spy = vi.spyOn(env.engine, "call");
      const { box } = await openBox(user);
      fireEvent.keyDown(box, { key: "Enter" });
      expect(spy.mock.calls.some((c) => c[0] === "threads.create")).toBe(false);
      act(() => useSettingsStore.setState({ settings }));
      await waitFor(() => expect(spy.mock.calls.some((c) => c[0] === "threads.create")).toBe(true));
    });

    it("works with the worktree choice once its branches have loaded, and says what is missing if there are none", async () => {
      await updateSettings({ worktree_by_default: true });
      const user = await renderSidebar();
      const spy = vi.spyOn(env.engine, "call");
      await user.click(screen.getByRole("button", { name: "New thread in acme-web" }));
      const dialog = await screen.findByRole("dialog", { name: "New thread" });
      const box = within(dialog).getByRole("textbox", { name: "First message" });
      fireEvent.keyDown(box, { key: "Enter" });
      await waitFor(() => expect(spy.mock.calls.find((c) => c[0] === "threads.create")?.[1]).toMatchObject({ workspace: { kind: "worktree", base_branch: "main" } }));
    });
  });

  it("offers a worktree, from a base branch, for a git project only", async () => {
    const user = await renderSidebar();
    const spy = vi.spyOn(env.engine, "call");
    await user.click(screen.getByRole("button", { name: `New thread in acme-web` }));
    let dialog = await screen.findByRole("dialog", { name: "New thread" });
    expect(within(dialog).getByRole("radio", { name: "In the project folder" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("radio", { name: "In its own worktree" }));
    await waitFor(() => expect(within(dialog).getByRole("combobox", { name: "Start from" })).toHaveTextContent("main"));
    await user.type(within(dialog).getByRole("textbox", { name: "Branch name" }), "pp/spinner");
    await user.click(within(dialog).getByRole("button", { name: "Create with Claude Code" }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/t\//));
    const create = spy.mock.calls.find((c) => c[0] === "threads.create")?.[1];
    expect(create).toMatchObject({ workspace: { kind: "worktree", base_branch: "main", branch: "pp/spinner" } });
    expect(spy.mock.calls.some((c) => c[0] === "git.branches")).toBe(true);

    // A folder that is not a repository has no such choice.
    window.location.hash = "";
    await user.click(screen.getByRole("button", { name: "New thread in notes" }));
    // notes has a Main chat: a second chat is asked about first.
    await user.click(within(await screen.findByRole("dialog", { name: "This project already has a main chat" })).getByRole("button", { name: "Create anyway" }));
    dialog = await screen.findByRole("dialog", { name: "New thread" });
    expect(within(dialog).getByText("In notes")).toBeInTheDocument();
    expect(within(dialog).queryByRole("radio", { name: "In its own worktree" })).not.toBeInTheDocument();
  });

  it("starts in a worktree when the settings say so", async () => {
    await updateSettings({ worktree_by_default: true });
    const user = await renderSidebar();
    await user.click(screen.getByRole("button", { name: "New thread in acme-web" }));
    const dialog = await screen.findByRole("dialog", { name: "New thread" });
    expect(within(dialog).getByRole("radio", { name: "In its own worktree" })).toBeChecked();
  });

  it("points to the settings when an agent cannot be used, and shows the engine's sentence on a failure", async () => {
    const user = await renderSidebar();
    await user.click(screen.getByRole("button", { name: "New thread" }));
    const dialog = await screen.findByRole("dialog", { name: "New thread" });
    expect(within(dialog).getByRole("link", { name: "Set them up" })).toHaveAttribute("href", "#/settings/providers");

    const original = env.engine.call.bind(env.engine);
    vi.spyOn(env.engine, "call").mockImplementation(((method: string, params: unknown) => {
      if (method === "threads.create") return Promise.reject(new EngineError({ code: "invalid", message: "That folder is not a git repository." }));
      return (original as (m: string, p: unknown) => Promise<unknown>)(method, params);
    }) as typeof env.engine.call);
    await user.click(within(dialog).getByRole("button", { name: "Create with Claude Code" }));
    expect(await within(dialog).findByText("That folder is not a git repository.")).toBeInTheDocument();
    expect(window.location.hash).toBe("");
  });
});

describe("a second chat in a project that has a Main chat", () => {
  const WARNING = "This project already has a main chat";
  const created = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.filter((c) => c[0] === "threads.create");

  it("asks before New thread, and Open Main goes to Main without making a thread", async () => {
    const user = await renderSidebar();
    const spy = vi.spyOn(env.engine, "call");
    await user.click(screen.getByRole("button", { name: "New thread in notes" }));
    const warning = await screen.findByRole("dialog", { name: WARNING });
    expect(warning).toHaveTextContent(
      "Work is meant to go through notes's Main chat, which hands it to helpers in their own worktrees. A second chat working in the same folder can conflict with it: two agents changing the same files at once.",
    );
    expect(screen.queryByRole("dialog", { name: "New thread" })).not.toBeInTheDocument();
    await user.click(within(warning).getByRole("button", { name: "Open Main" }));
    await waitFor(() => expect(window.location.hash).toBe(`#/t/${NOTES_MAIN}`));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(created(spy)).toHaveLength(0);
  });

  it("Create anyway goes on exactly as before", async () => {
    const user = await renderSidebar();
    const spy = vi.spyOn(env.engine, "call");
    await user.click(screen.getByRole("button", { name: "New thread in notes" }));
    await user.click(within(await screen.findByRole("dialog", { name: WARNING })).getByRole("button", { name: "Create anyway" }));
    const dialog = await screen.findByRole("dialog", { name: "New thread" });
    expect(within(dialog).getByText("In notes")).toBeInTheDocument();
    expect(created(spy)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Create with Claude Code" }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/t\//));
    // Asked once, not again on the way out.
    expect(screen.queryByRole("dialog", { name: WARNING })).not.toBeInTheDocument();
    expect(created(spy)).toHaveLength(1);
    expect(created(spy)[0]![1]).toMatchObject({ project_id: PROJECT_IDS.notes });
    expect(window.location.hash).not.toBe(`#/t/${NOTES_MAIN}`);
  });

  it("Cancel does nothing", async () => {
    const user = await renderSidebar();
    const spy = vi.spyOn(env.engine, "call");
    await user.click(screen.getByRole("button", { name: "New thread in notes" }));
    await user.click(within(await screen.findByRole("dialog", { name: WARNING })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(window.location.hash).toBe("");
    expect(created(spy)).toHaveLength(0);
  });

  it("does not ask in a project without a Main chat, nor when its Main is archived or gone", async () => {
    const user = await renderSidebar();
    await user.click(screen.getByRole("button", { name: "New thread in acme-web" }));
    expect(await screen.findByRole("dialog", { name: "New thread" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: WARNING })).not.toBeInTheDocument();
    act(() => closeNewThread());

    act(() => upsertThread({ ...dataOf(NOTES_MAIN), archived: true }));
    await user.click(screen.getByRole("button", { name: "New thread in notes" }));
    expect(await screen.findByRole("dialog", { name: "New thread" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: WARNING })).not.toBeInTheDocument();
    act(() => closeNewThread());

    act(() => removeThread(NOTES_MAIN));
    await user.click(screen.getByRole("button", { name: "New thread in notes" }));
    expect(await screen.findByRole("dialog", { name: "New thread" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: WARNING })).not.toBeInTheDocument();
  });

  it("asks for the thread.new command too, and when another project is picked inside the dialog", async () => {
    const user = await renderSidebar();
    const spy = vi.spyOn(env.engine, "call");
    act(() => {
      runCommand("thread.new", { projectId: PROJECT_IDS.notes });
    });
    await user.click(within(await screen.findByRole("dialog", { name: WARNING })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    // In through a project without Main, then over to one with it: asked on Create.
    await user.click(screen.getByRole("button", { name: "New thread in acme-web" }));
    const dialog = await screen.findByRole("dialog", { name: "New thread" });
    await user.click(within(dialog).getByRole("combobox", { name: "Project" }));
    await user.click(await screen.findByRole("option", { name: "notes" }));
    await user.click(within(dialog).getByRole("button", { name: "Create with Claude Code" }));
    const warning = await screen.findByRole("dialog", { name: WARNING });
    expect(created(spy)).toHaveLength(0);
    await user.click(within(warning).getByRole("button", { name: "Open Main" }));
    await waitFor(() => expect(window.location.hash).toBe(`#/t/${NOTES_MAIN}`));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(created(spy)).toHaveLength(0);
  });

  it("asks before createThreadAndOpen makes one (the composer's \"new thread with another agent\")", async () => {
    const user = await renderSidebar();
    const spy = vi.spyOn(env.engine, "call");
    let result: string | null | undefined;
    act(() => {
      void createThreadAndOpen(PROJECT_IDS.notes).then((id) => (result = id));
    });
    await user.click(within(await screen.findByRole("dialog", { name: WARNING })).getByRole("button", { name: "Open Main" }));
    await waitFor(() => expect(result).toBeNull());
    expect(created(spy)).toHaveLength(0);
    expect(window.location.hash).toBe(`#/t/${NOTES_MAIN}`);

    act(() => {
      void createThreadAndOpen(PROJECT_IDS.notes).then((id) => (result = id));
    });
    await user.click(within(await screen.findByRole("dialog", { name: WARNING })).getByRole("button", { name: "Create anyway" }));
    await waitFor(() => expect(created(spy)).toHaveLength(1));
    await waitFor(() => expect(window.location.hash).toBe(`#/t/${result}`));

    // No Main: made at once.
    await act(async () => {
      await createThreadAndOpen(PROJECT_IDS.acme);
    });
    expect(created(spy)).toHaveLength(2);
    expect(screen.queryByRole("dialog", { name: WARNING })).not.toBeInTheDocument();
  });
});

describe("thread actions", () => {
  const openMenu = async (user: ReturnType<typeof userEvent.setup>, title: string) => {
    await user.click(screen.getAllByRole("button", { name: `Actions for ${title}` }).at(-1)!);
  };

  it("renames in place", async () => {
    const user = await renderSidebar();
    threadLink("Tidy up the README").focus();
    await user.keyboard("{F2}");
    const input = await screen.findByRole("textbox", { name: "Thread title" });
    await user.clear(input);
    await user.keyboard("Polish the README{Enter}");
    await waitFor(() => expect(dataOf("t-readme").title).toBe("Polish the README"));
    expect(await screen.findByTitle("Polish the README")).toBeInTheDocument();
  });

  it("cancels a rename with Escape", async () => {
    const user = await renderSidebar();
    threadLink("Tidy up the README").focus();
    await user.keyboard("{F2}");
    await screen.findByRole("textbox", { name: "Thread title" });
    await user.keyboard("zzz{Escape}");
    expect(dataOf("t-readme").title).toBe("Tidy up the README");
    expect(screen.queryByRole("textbox", { name: "Thread title" })).not.toBeInTheDocument();
  });

  it("marks a thread as read and as unread", async () => {
    const user = await renderSidebar();
    await openMenu(user, "Tidy up the README");
    await user.click(await screen.findByRole("menuitem", { name: /Mark as read/ }));
    await waitFor(() => expect(dataOf("t-readme").unread).toBe(false));
    await openMenu(user, "Tidy up the README");
    await user.click(await screen.findByRole("menuitem", { name: /Mark as unread/ }));
    await waitFor(() => expect(dataOf("t-readme").unread).toBe(true));
  });

  it("archives a thread, and brings it back", async () => {
    const user = await renderSidebar();
    await openMenu(user, "Tidy up the README");
    await user.click(await screen.findByRole("menuitem", { name: /^Archive/ }));
    await waitFor(() => expect(screen.queryByTitle("Tidy up the README")).not.toBeInTheDocument());
    expect(dataOf("t-readme").archived).toBe(true);
    await showFilters(user);
    await user.click(screen.getByRole("button", { name: /^Archived/ }));
    await openMenu(user, "Tidy up the README");
    await user.click(await screen.findByRole("menuitem", { name: /Unarchive/ }));
    await waitFor(() => expect(dataOf("t-readme").archived).toBe(false));
  });

  it("deletes a thread after asking", async () => {
    const user = await renderSidebar();
    await openMenu(user, "Tidy up the README");
    await user.click(await screen.findByRole("menuitem", { name: /Delete/ }));
    const dialog = await screen.findByRole("dialog", { name: "Delete this thread?" });
    expect(within(dialog).queryByRole("checkbox")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(env.engine.data.threads.has("t-readme")).toBe(false));
    expect(screen.queryByTitle("Tidy up the README")).not.toBeInTheDocument();
  });

  it("offers to remove a worktree too, and retries with force after the engine refuses", async () => {
    const user = await renderSidebar();
    const original = env.engine.call.bind(env.engine);
    const spy = vi.spyOn(env.engine, "call").mockImplementation(((method: string, params: { force?: boolean }) => {
      if (method === "threads.delete" && !params.force) {
        return Promise.reject(new EngineError({ code: "conflict", message: "The worktree has changes that are in no commit." }));
      }
      return (original as (m: string, p: unknown) => Promise<unknown>)(method, params);
    }) as typeof env.engine.call);
    await openMenu(user, "Fix dark mode contrast in settings");
    await user.click(await screen.findByRole("menuitem", { name: /Delete/ }));
    const dialog = await screen.findByRole("dialog", { name: "Delete this thread?" });
    await user.click(within(dialog).getByRole("checkbox", { name: /Also remove its worktree and branch/ }));
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(await within(dialog).findByText(/The worktree has changes that are in no commit\./)).toBeInTheDocument();
    expect(env.engine.data.threads.has("t-dark-mode")).toBe(true);
    await user.click(within(dialog).getByRole("button", { name: "Remove anyway" }));
    await waitFor(() => expect(env.engine.data.threads.has("t-dark-mode")).toBe(false));
    const calls = spy.mock.calls.filter((c) => c[0] === "threads.delete").map((c) => c[1]);
    expect(calls).toEqual([
      { thread_id: "t-dark-mode", remove_worktree: true, force: false },
      { thread_id: "t-dark-mode", remove_worktree: true, force: true },
    ]);
  });

  it("copies the workspace path and opens it in the file manager and the editor", async () => {
    const user = await renderSidebar();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const spy = vi.spyOn(env.engine, "call");
    await openMenu(user, "Tidy up the README");
    await user.click(await screen.findByRole("menuitem", { name: "Copy workspace path" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(dataOf("t-readme").workspace.path));
    await openMenu(user, "Tidy up the README");
    await user.click(await screen.findByRole("menuitem", { name: /file manager/ }));
    await openMenu(user, "Tidy up the README");
    await user.click(await screen.findByRole("menuitem", { name: /in the editor/ }));
    const opens = spy.mock.calls.filter((c) => c[0] === "files.open").map((c) => c[1]);
    expect(opens).toMatchObject([
      { workspace: { kind: "thread", thread_id: "t-readme" }, path: "", with: "file_manager" },
      { workspace: { kind: "thread", thread_id: "t-readme" }, path: "", with: "editor" },
    ]);
  });
});

describe("projects", () => {
  it("adds a project by a pasted path in a browser", async () => {
    const user = await renderSidebar();
    await user.click(screen.getByRole("button", { name: "Add project" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a project" });
    await user.type(within(dialog).getByRole("textbox", { name: "Folder" }), "/home/sam/code/new-app{Enter}");
    await waitFor(() => expect(env.engine.data.projects.some((p) => p.path === "/home/sam/code/new-app")).toBe(true));
    expect(window.location.hash).toMatch(/^#\/p\/.+\/setup$/);
    expect(await screen.findByRole("link", { name: /^new-app/ })).toBeInTheDocument();
  });

  it("opens the Main chat of a folder that is a project already, instead of setting it up again", async () => {
    const user = await renderSidebar();
    const spy = vi.spyOn(env.engine, "call");
    const before = env.engine.data.projects.length;
    await user.click(screen.getByRole("button", { name: "Add project" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a project" });
    const notes = env.engine.data.projects.find((p) => p.id === PROJECT_IDS.notes)!;
    await user.type(within(dialog).getByRole("textbox", { name: "Folder" }), `${notes.path}{Enter}`);
    await waitFor(() => expect(window.location.hash).toBe(`#/t/${NOTES_MAIN}`));
    expect(env.engine.data.projects).toHaveLength(before);
    expect(spy.mock.calls.filter((c) => c[0] === "projects.add")).toHaveLength(1);
    // A project without a Main chat yet: the project, which goes on to it.
    const acme = env.engine.data.projects.find((p) => p.id === PROJECT_IDS.acme)!;
    await act(async () => {
      await addProject(acme.path);
    });
    expect(window.location.hash).toBe(`#/p/${PROJECT_IDS.acme}`);
  });

  it("shows the engine's sentence when the path is refused", async () => {
    const user = await renderSidebar();
    await user.click(screen.getByRole("button", { name: "Add project" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a project" });
    await user.type(within(dialog).getByRole("textbox", { name: "Folder" }), "relative/path{Enter}");
    expect(await within(dialog).findByText(/full path/)).toBeInTheDocument();
  });

  it("uses the system folder dialog inside the desktop app", async () => {
    const pickFolder = vi.fn().mockResolvedValue("/home/sam/code/picked");
    (window as unknown as { __PP_SHELL__: unknown }).__PP_SHELL__ = { pickFolder };
    const user = await renderSidebar();
    await user.click(screen.getByRole("button", { name: "Add project" }));
    await waitFor(() => expect(env.engine.data.projects.some((p) => p.path === "/home/sam/code/picked")).toBe(true));
    expect(pickFolder).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("adds nothing when the folder dialog is cancelled", async () => {
    (window as unknown as { __PP_SHELL__: unknown }).__PP_SHELL__ = { pickFolder: vi.fn().mockResolvedValue(null) };
    const user = await renderSidebar();
    const before = env.engine.data.projects.length;
    await user.click(screen.getByRole("button", { name: "Add project" }));
    expect(env.engine.data.projects).toHaveLength(before);
  });

  it("renames a project in place", async () => {
    const user = await renderSidebar();
    await user.click(screen.getByRole("button", { name: "Actions for notes" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = await screen.findByRole("textbox", { name: "Project name" });
    await user.clear(input);
    await user.keyboard("journal{Enter}");
    await waitFor(() => expect(env.engine.data.projects.find((p) => p.id === PROJECT_IDS.notes)?.name).toBe("journal"));
  });

  it("removes a project from the app after saying the folder is never touched", async () => {
    const user = await renderSidebar();
    await user.click(screen.getByRole("button", { name: "Actions for notes" }));
    await user.click(await screen.findByRole("menuitem", { name: /Remove from the app/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/never touched/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Remove project" }));
    await waitFor(() => expect(env.engine.data.projects.some((p) => p.id === PROJECT_IDS.notes)).toBe(false));
    await waitFor(() => expect(screen.queryByRole("link", { name: /^notes/ })).not.toBeInTheDocument());
    expect(screen.queryByTitle("Brainstorm names for the digest")).not.toBeInTheDocument();
  });

  it("tells which worktrees stay on disk when a project is removed, and removes them when asked", async () => {
    const user = await renderSidebar();
    const spy = vi.spyOn(env.engine, "call");
    // Left alone: they are listed, with where they are.
    await user.click(screen.getByRole("button", { name: "Actions for acme-web" }));
    await user.click(await screen.findByRole("menuitem", { name: /Remove from the app/ }));
    let dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove project" }));
    const left = await screen.findByRole("dialog", { name: "acme-web was removed" });
    expect(spy.mock.calls.find((c) => c[0] === "projects.remove")?.[1]).toEqual({ project_id: PROJECT_IDS.acme });
    const items = within(left).getAllByRole("listitem");
    expect(items.length).toBeGreaterThanOrEqual(2);
    expect(within(left).getByText(/pp\/dark-contrast/)).toBeInTheDocument();
    expect(within(left).queryByText(/Not removed/)).toBeNull();
    await user.click(within(left).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    // Asked for: the call says so, and the ones git refuses come back with the reason.
    await user.click(screen.getByRole("button", { name: "Actions for billing-service" }));
    await user.click(await screen.findByRole("menuitem", { name: /Remove from the app/ }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("checkbox", { name: /Also remove .*worktree/ }));
    const original = env.engine.call.bind(env.engine);
    spy.mockImplementation(((method: string, params: unknown) => {
      if (method === "projects.remove") {
        return Promise.resolve({
          worktrees_left: [{ thread_id: "t-x", title: "Retry webhooks", path: "/work/wt/webhook", branch: "pp/webhook-retry", reason: "It has 2 files with changes that aren't committed." }],
        });
      }
      return (original as (m: string, p: unknown) => Promise<unknown>)(method, params);
    }) as typeof env.engine.call);
    await user.click(within(dialog).getByRole("button", { name: "Remove project" }));
    const refused = await screen.findByRole("dialog", { name: "billing-service was removed" });
    expect(spy.mock.calls.filter((c) => c[0] === "projects.remove").at(-1)?.[1]).toEqual({ project_id: PROJECT_IDS.billing, remove_worktrees: true });
    expect(within(refused).getByText(/Not removed: It has 2 files/)).toBeInTheDocument();
  });

  it("saves a project's defaults, setup command and scripts", async () => {
    const user = await renderSidebar();
    await user.click(screen.getByRole("button", { name: "Actions for billing-service" }));
    await user.click(await screen.findByRole("menuitem", { name: /Project settings/ }));
    const dialog = await screen.findByRole("dialog", { name: "Project settings" });
    await user.type(within(dialog).getByRole("textbox", { name: "Setup command" }), "cargo fetch");
    await user.click(within(dialog).getByRole("button", { name: "Add a script" }));
    await user.type(within(dialog).getByRole("textbox", { name: "Script 3 name" }), "fmt");
    await user.type(within(dialog).getByRole("textbox", { name: "Script 3 command" }), "cargo fmt");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(env.engine.data.projects.find((p) => p.id === PROJECT_IDS.billing)?.setup_command).toBe("cargo fetch"));
    expect(env.engine.data.projects.find((p) => p.id === PROJECT_IDS.billing)?.scripts.at(-1)).toEqual({ name: "fmt", command: "cargo fmt" });
  });

  it("remembers which projects are opened up", async () => {
    const user = await renderSidebar({ folded: true });
    const row = () => within(projectRow(PROJECT_IDS.billing));
    const saved = () => (useSettingsStore.getState().settings?.ui as { sidebar?: { open?: Record<string, boolean> } }).sidebar?.open?.[PROJECT_IDS.billing];
    expect(screen.queryByTitle("Make API errors readable")).not.toBeInTheDocument();
    await user.click(row().getByRole("button", { name: "Show nested chats" }));
    expect(screen.getByTitle("Make API errors readable")).toBeInTheDocument();
    expect(saved()).toBe(true);
    await user.click(row().getByRole("button", { name: "Hide nested chats" }));
    expect(screen.queryByTitle("Make API errors readable")).not.toBeInTheDocument();
    expect(saved()).toBeUndefined();
  });
});

describe("keyboard", () => {
  it("moves through the rows with the arrow keys and opens a thread with Enter", async () => {
    const user = await renderSidebar();
    const first = projectLink("acme-web");
    first.focus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(document.activeElement).not.toBe(first));
    const second = document.activeElement as HTMLElement;
    expect(second.hasAttribute("data-primary")).toBe(true);
    expect(second.tagName).toBe("A");
    await user.keyboard("{ArrowUp}");
    await waitFor(() => expect(document.activeElement).toBe(first));
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/t\//));
  });

  it("folds and unfolds a project with the left and right arrows, and goes from a nested chat up to its project", async () => {
    const user = await renderSidebar();
    const notes = () => projectLink("notes");
    notes().focus();
    await user.keyboard("{ArrowLeft}");
    await waitFor(() => expect(screen.queryByTitle("Brainstorm names for the digest")).not.toBeInTheDocument());
    await user.keyboard("{ArrowRight}");
    expect(await screen.findByTitle("Brainstorm names for the digest")).toBeInTheDocument();
    screen.getByTitle("Collect last week's meeting notes · researcher").focus();
    await user.keyboard("{ArrowLeft}");
    await waitFor(() => expect(document.activeElement).toBe(notes()));
  });

  it("walks Main, its helpers and then the other chats with next thread", async () => {
    window.location.hash = `#/t/${NOTES_MAIN}`;
    await renderSidebar();
    const uninstall = installKeyListener();
    try {
      const user = userEvent.setup();
      await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
      await waitFor(() => expect(window.location.hash).toMatch(/^#\/t\/t-notes-h-/));
      await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
      await waitFor(() => expect(window.location.hash).toBe(`#/t/${NOTES_MAIN}`));
    } finally {
      uninstall();
    }
  });

  it("goes to the next thread and to the next that needs you, by shortcut", async () => {
    window.location.hash = "#/t/t-flaky";
    await renderSidebar();
    const uninstall = installKeyListener();
    try {
      const user = userEvent.setup();
      await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
      await waitFor(() => expect(window.location.hash).toBe("#/t/t-readme"));
      await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
      await waitFor(() => expect(window.location.hash).toBe("#/t/t-flaky"));
      await user.keyboard("{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}");
      await waitFor(() => expect(["#/t/t-dark-mode", "#/t/t-showcase"]).toContain(window.location.hash));
    } finally {
      uninstall();
    }
  });
});

describe("commands", () => {
  it("registers its commands while mounted, and thread.new opens the dialog with the message box focused", async () => {
    await renderSidebar();
    const ids = getCommands().map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["thread.new", "sidebar.addProject", "sidebar.nextThread", "sidebar.prevThread", "sidebar.nextNeedsYou", "sidebar.search"]));
    act(() => {
      runCommand("thread.new", { projectId: "p-billing" });
    });
    const dialog = await screen.findByRole("dialog", { name: "New thread" });
    expect(within(dialog).getByText("In billing-service")).toBeInTheDocument();
    expect(within(dialog).getByRole("textbox", { name: "First message" })).toHaveFocus();
  });
});

describe("the footer", () => {
  it("shows a dot per installed agent and links to settings", async () => {
    await renderSidebar();
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "#/settings/general");
    expect(screen.getByRole("img", { name: "Claude Code: signed in" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Codex: not signed in" })).toBeInTheDocument();
  });

  it("warns when no agent is signed in", async () => {
    await renderSidebar();
    act(() => {
      useProvidersStore.setState((s) => ({
        providers: s.providers.map((p) => ({ ...p, auth: { ...p.auth, status: "signed_out" as const } })),
      }));
    });
    expect(screen.getByRole("link", { name: /No agent signed in/ })).toHaveAttribute("href", "#/settings/providers");
  });
});
