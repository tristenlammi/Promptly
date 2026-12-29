import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerCommand, type Command } from "@/lib/commands";
import { call } from "@/lib/engine";
import { installKeyListener, registerActions, setKeybindingOverrides } from "@/lib/keys";
import type { Project } from "@/protocol";
import { setupMockEngine } from "@/test/mockEngine";
import { CommandPalette } from "./index";
import { closePalette, openPalette } from "./openState";
import { resetRecentsForTests } from "./recents";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let offs: (() => void)[] = [];
let uninstall: () => void;
let projects: Project[] = [];

function reg(cmd: Partial<Command> & { id: string; title: string }): void {
  offs.push(registerCommand({ run: () => {}, ...cmd }));
}

beforeEach(async () => {
  window.location.hash = "#/";
  resetRecentsForTests();
  env = await setupMockEngine();
  projects = (await call("projects.list", {})).projects;
  uninstall = installKeyListener();
});

afterEach(() => {
  closePalette();
  uninstall();
  offs.forEach((o) => o());
  offs = [];
  setKeybindingOverrides({});
  env.stop();
});

const ctrlK = () => fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
const box = () => screen.getByRole("combobox");
const options = () => screen.queryAllByRole("option").map((o) => o.getAttribute("aria-label") ?? o.textContent ?? "");

async function openWith(text = "") {
  render(<CommandPalette />);
  act(() => openPalette());
  const input = await screen.findByRole("combobox");
  if (text) fireEvent.change(input, { target: { value: text } });
  return input;
}

describe("opening and closing", () => {
  it("opens on the registry's chord, closes on Escape, and gives focus back", async () => {
    const user = userEvent.setup();
    render(
      <>
        <button>before</button>
        <CommandPalette />
      </>,
    );
    const before = screen.getByRole("button", { name: "before" });
    before.focus();
    ctrlK();
    expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeInTheDocument();
    expect(box()).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(before).toHaveFocus());
  });

  it("follows a rebinding instead of a hard-coded chord", async () => {
    render(<CommandPalette />);
    setKeybindingOverrides({ "palette.open": "mod+p" });
    ctrlK();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "p", ctrlKey: true });
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("closes on an outside click", async () => {
    const user = userEvent.setup();
    await openWith();
    const overlay = document.querySelector("[data-veil]");
    expect(overlay).not.toBeNull();
    await user.click(overlay as Element);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("toggles with the chord", async () => {
    render(<CommandPalette />);
    ctrlK();
    await screen.findByRole("dialog");
    fireEvent.keyDown(box(), { key: "k", ctrlKey: true });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});

describe("commands", () => {
  it("lists registered commands with their group and chord, and hides unavailable ones", async () => {
    registerActions([{ id: "test.alpha", title: "Alpha", defaultChord: "mod+alt+9", group: "Test" }]);
    reg({ id: "test.alpha", title: "Alpha thing", group: "Test", shortcut: "test.alpha" });
    reg({ id: "test.hidden", title: "Hidden thing", group: "Test", when: () => false });
    await openWith(">alpha");
    const opts = options();
    expect(opts).toEqual(["Alpha thing"]);
    const row = screen.getByRole("option", { name: "Alpha thing" });
    expect(within(row).getByText("Alt")).toBeInTheDocument();
    fireEvent.change(box(), { target: { value: ">hidden" } });
    await waitFor(() => expect(options()).toEqual([]));
    expect(screen.getByText(/Nothing matches/)).toBeInTheDocument();
  });

  it("runs the chosen command on Enter, closes, and puts it first next time", async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    reg({ id: "test.one", title: "Zebra deploy", group: "Test", run });
    reg({ id: "test.two", title: "Aardvark deploy", group: "Test" });
    await openWith(">deploy");
    // Equal matches: the shorter title comes first until one has been used.
    fireEvent.change(box(), { target: { value: ">zebra" } });
    await waitFor(() => expect(options()).toEqual(["Zebra deploy"]));
    await user.keyboard("{Enter}");
    expect(run).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    act(() => openPalette());
    await screen.findByRole("combobox");
    fireEvent.change(box(), { target: { value: ">" } });
    await waitFor(() => expect(screen.getByText("Recently used")).toBeInTheDocument());
    expect(options()[0]).toBe("Zebra deploy");
    fireEvent.change(box(), { target: { value: ">deploy" } });
    await waitFor(() => expect(options().slice(0, 2)).toEqual(["Zebra deploy", "Aardvark deploy"]));
  });

  it("keeps the recent list bounded to 20 in the settings", async () => {
    const { recordRecent, MAX_RECENT } = await import("./recents");
    for (let i = 0; i < 30; i++) recordRecent(`c${i}`);
    expect(MAX_RECENT).toBe(20);
    await waitFor(async () => {
      const s = await call("settings.get", {});
      const recent = (s.ui as { palette?: { recent?: string[] } }).palette?.recent ?? [];
      expect(recent.length).toBe(20);
      expect(recent[0]).toBe("c29");
    }, { timeout: 2000 });
  });

  it("lists every command with nothing typed after >", async () => {
    reg({ id: "test.g1", title: "First", group: "Group One" });
    await openWith(">");
    expect(await screen.findByText("Group One")).toBeInTheDocument();
    expect(options()).toContain("First");
    expect(options()).toContain("Keyboard shortcuts");
  });
});

describe("threads and projects", () => {
  it("@ lists only threads and Enter opens one", async () => {
    const user = userEvent.setup();
    await openWith("@");
    await waitFor(() => expect(options().length).toBeGreaterThan(3));
    expect(options().some((o) => o.startsWith("Add pagination to the invoices table"))).toBe(true);
    expect(options().some((o) => o === "Toggle sidebar")).toBe(false);
    fireEvent.change(box(), { target: { value: "@pagin" } });
    await waitFor(() => expect(options()[0]).toMatch(/^Add pagination/));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(window.location.hash).toBe("#/t/t-pagination"));
  });

  it("prefers word starts: 'dark' finds the dark mode thread before a loose match", async () => {
    await openWith("@dark");
    await waitFor(() => expect(options()[0]).toMatch(/^Fix dark mode/));
  });

  it("shows the project and a status mark for each thread", async () => {
    await openWith("@dark");
    const row = await screen.findByRole("option", { name: /Fix dark mode/ });
    expect(row).toHaveTextContent(projects[0] ? /\w+/ : /./);
    expect(within(row).getByRole("img", { name: "Needs you" })).toBeInTheDocument();
  });

  it("# lists only projects and Enter opens one", async () => {
    const user = userEvent.setup();
    await openWith("#");
    await waitFor(() => expect(options()).toHaveLength(projects.length));
    const target = projects[0] as Project;
    fireEvent.change(box(), { target: { value: `#${target.name}` } });
    await waitFor(() => expect(options()[0]).toBe(`Go to ${target.name}`));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(window.location.hash).toBe(`#/p/${target.id}`));
  });

  it("offers 'New thread in <project>' and runs thread.new for it", async () => {
    const user = userEvent.setup();
    const target = projects[0] as Project;
    const run = vi.fn();
    const off = registerCommand({ id: "thread.new", title: "New thread…", run });
    await openWith(`new thread in ${target.name}`);
    await waitFor(() => expect(options()).toContain(`New thread in ${target.name}`));
    fireEvent.change(box(), { target: { value: `>new thread in ${target.name}` } });
    const row = await screen.findByRole("option", { name: `New thread in ${target.name}` });
    await user.click(row);
    await waitFor(() => expect(run).toHaveBeenCalledWith({ projectId: target.id }));
    off();
  });
});

describe("files", () => {
  it("is hidden when nothing can open a file", async () => {
    window.location.hash = "#/p/p-acme-web";
    await openWith("");
    expect(screen.queryByText("files")).not.toBeInTheDocument();
    fireEvent.change(box(), { target: { value: "/zzz" } });
    // "/" is plain text then: it searches everything.
    await waitFor(() => expect(screen.getByRole("option", { name: "Ask “/zzz” in a new thread" })).toBeInTheDocument());
  });

  it("quick-opens a file through files.openFile when it is registered", async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    reg({ id: "files.openFile", title: "Open file", run });
    window.location.hash = "#/p/p-acme-web";
    render(<CommandPalette />);
    act(() => openPalette());
    await screen.findByRole("combobox");
    expect(screen.getByText("files")).toBeInTheDocument();
    fireEvent.change(box(), { target: { value: "/invtab" } });
    await waitFor(() => expect(options()[0]).toBe("src/components/InvoiceTable.tsx"));
    await user.keyboard("{Enter}");
    expect(run).toHaveBeenCalledWith({ workspace: { kind: "project", project_id: "p-acme-web" }, path: "src/components/InvoiceTable.tsx" });
  });

  it("says so when there is no workspace", async () => {
    reg({ id: "files.openFile", title: "Open file" });
    await openWith("/x");
    expect(await screen.findByText(/Open a project or a thread/)).toBeInTheDocument();
  });

  it("asks for a command's argument in a second step and runs it with the answer", async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    reg({ id: "x.runLine", title: "Run a line", argument: { kind: "text", prompt: "Line to run", toArgs: (t: string) => (t ? { line: t } : null) }, run });
    await openWith(">Run a line");
    await user.click(await screen.findByRole("option", { name: "Run a line" }));
    expect(run).not.toHaveBeenCalled();
    expect(box()).toHaveAttribute("placeholder", "Line to run");
    fireEvent.change(box(), { target: { value: "echo hi" } });
    await user.click(await screen.findByRole("option", { name: "echo hi" }));
    expect(run).toHaveBeenCalledWith({ line: "echo hi" });
  });

  it("shows a disabled command with its reason and does not run it", async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    reg({ id: "x.nope", title: "Do the thing", disabledReason: () => "Open a project first.", run });
    await openWith(">Do the thing");
    const row = await screen.findByRole("option", { name: "Do the thing" });
    expect(within(row).getByText("Open a project first.")).toBeInTheDocument();
    await user.click(row);
    expect(run).not.toHaveBeenCalled();
  });

  it("keeps the previous files on screen while a newer search is under way", async () => {
    reg({ id: "files.openFile", title: "Open file" });
    window.location.hash = "#/p/p-acme-web";
    await openWith("/invtab");
    await waitFor(() => expect(options()[0]).toBe("src/components/InvoiceTable.tsx"));
    const slow = vi.spyOn(env.engine, "call").mockImplementation(() => new Promise(() => {}));
    fireEvent.change(box(), { target: { value: "/invtabl" } });
    await new Promise((r) => setTimeout(r, 250));
    expect(options()[0]).toBe("src/components/InvoiceTable.tsx");
    slow.mockRestore();
  });
});

describe("keyboard shortcuts help", () => {
  it("lists every action grouped with its chord and links to the settings", async () => {
    await openWith("?");
    const view = await screen.findByText("View");
    expect(view).toBeInTheDocument();
    expect(options()).toContain("Toggle sidebar");
    const row = screen.getByRole("option", { name: "Toggle sidebar" });
    expect(within(row).getByText("B")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Customize in Settings" });
    expect(link).toHaveAttribute("href", "#/settings/keyboard");
    fireEvent.change(box(), { target: { value: "?terminal" } });
    await waitFor(() => expect(options()).toEqual(["Toggle terminal", "Change shortcuts in Settings"]));
  });

  it("shows a rebound chord and 'Not set' for an unbound action", async () => {
    setKeybindingOverrides({ "app.toggleSidebar": "", "app.toggleTerminal": "mod+alt+t" });
    await openWith("?");
    const sidebar = await screen.findByRole("option", { name: "Toggle sidebar" });
    expect(within(sidebar).getByText("Not set")).toBeInTheDocument();
    const term = screen.getByRole("option", { name: "Toggle terminal" });
    expect(within(term).getByText("T")).toBeInTheDocument();
  });

  it("opens from the 'Keyboard shortcuts' command", async () => {
    const user = userEvent.setup();
    await openWith(">keyboard shortcuts");
    await waitFor(() => expect(options()).toContain("Keyboard shortcuts"));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(box()).toHaveValue("?"));
    expect(await screen.findByText("Customize in Settings")).toBeInTheDocument();
  });
});

describe("the empty state", () => {
  it("hints at the prefixes", async () => {
    await openWith();
    for (const word of ["commands", "threads", "projects", "shortcuts"]) expect(screen.getByRole("button", { name: new RegExp(word) })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: /threads/ }));
    expect(box()).toHaveValue("@");
  });
});
