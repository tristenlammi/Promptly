import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Sidebar } from "@/features/sidebar";
import { MockEngine } from "@/lib/engine/mock";
import { setEngine } from "@/lib/engine";
import type { PpPlaces, PpSaid } from "@/lib/shell";
import { TooltipProvider } from "@/components/ui";
import { resetStores, startSync } from "@/stores";
import { ThereArea } from "./ThereArea";
import { applyPlaces, followThere, useThere } from "./store";

const PROJECT = { id: "far-1", name: "Garden planner", path: "C:\\garden", exists: true, icon: null, last_opened_at: 5, setup: { done: true, main_thread: "far-main" } };
const THREAD = { id: "far-main", project_id: "far-1", title: "Main", status: "needs_you", waits_for: null, archived: false, unread: false, updated_at: 5, created_at: 1, helper: null, side_of: null, workspace: { kind: "project" } };

/** The shell, and behind it another computer with one project. */
class Shell {
  known = true;
  calls: [string, Record<string, unknown>][] = [];
  opened: { computer: string; ask: boolean; on: (s: PpSaid) => void }[] = [];
  /** What a connection comes to by itself; null: whatever the test says. */
  answer: PpSaid | null = { open: { met: false } };
  mayLetBack = false;

  places = (over: Partial<PpPlaces> = {}): PpPlaces => ({ here: "OFFICE", up: true, computers: [{ id: "7", name: "Home PC", page: "/ui/x/b/away.html", known: this.known }], asleep: [], ...over });

  promptly = {
    there: async (op: string, args: Record<string, unknown> = {}) => {
      this.calls.push([op, args]);
      if (op === "begin") return this.places();
      if (op === "may_let_back") return this.mayLetBack;
      if (op === "say") {
        const { id, method } = JSON.parse(args.text as string) as { id: number; method: string };
        const result = { "projects.list": { projects: [PROJECT] }, "threads.list": { threads: [THREAD] }, "settings.get": { ui: {} } }[method] ?? {};
        this.opened[args.id as number]!.on({ text: JSON.stringify({ id, result }) });
      }
      return null;
    },
    openThere: async (computer: string, ask: boolean, on: (s: PpSaid) => void) => {
      this.opened.push({ computer, ask, on });
      const said = this.answer;
      if (said) setTimeout(() => on(said));
      return this.opened.length - 1;
    },
  };
}

let shell: Shell;
let stop: () => void = () => {};
let stopSync: () => void = () => {};

async function open() {
  const engine = new MockEngine({ instant: true } as ConstructorParameters<typeof MockEngine>[0]);
  setEngine(engine);
  stopSync = startSync(engine);
  engine.connect();
  render(
    <TooltipProvider>
      <Sidebar />
      <ThereArea />
    </TooltipProvider>,
  );
  act(() => void (stop = followThere()));
  await screen.findByRole("button", { name: /OFFICE/ });
}

beforeEach(() => {
  localStorage.clear();
  location.hash = "";
  shell = new Shell();
  Object.defineProperty(window, "__PP_SHELL__", { value: { promptly: shell.promptly, notify: vi.fn(async () => {}) }, configurable: true });
});
afterEach(() => {
  stop();
  stopSync();
  resetStores();
  delete (window as { __PP_SHELL__?: unknown }).__PP_SHELL__;
});

const says = (places: PpPlaces | null) => act(() => applyPlaces(places));

describe("projects on other computers", () => {
  it("are listed under their computer, and one opens in that computer's own page", async () => {
    await open();
    const row = await screen.findByRole("link", { name: /Garden planner/ });
    const names = screen.getAllByRole("button", { name: /OFFICE|Home PC/ }).map((b) => b.textContent);
    expect(names[0]).toContain("This computer");
    expect(names[1]).toContain("Home PC");
    expect(row).toHaveTextContent("Needs you");
    // Only looked at: nobody there is asked about this computer.
    expect(shell.opened.every((o) => !o.ask)).toBe(true);

    await userEvent.click(row);
    expect(location.hash).toBe("#/c/7/t/far-main");
    const frame = await screen.findByTitle("Projects on Home PC");
    expect(frame.getAttribute("sandbox")).not.toContain("same-origin");
    expect(frame.getAttribute("src")).toContain("/7/away.html?bare=1");
  });

  it("fold away under a computer that is off, and stay known", async () => {
    await open();
    await screen.findByRole("link", { name: /Garden planner/ });
    says(shell.places({ computers: [], asleep: [{ id: "7", name: "Home PC", seen: new Date().toISOString(), known: true }] }));
    const head = await screen.findByRole("button", { name: /Home PC/ });
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(head).toHaveTextContent(/Off since/);
    expect(screen.queryByRole("link", { name: /Garden planner/ })).toBeNull();
    await userEvent.click(head);
    await userEvent.click(await screen.findByRole("link", { name: /Garden planner/ }));
    expect(await screen.findByRole("heading", { name: "Home PC is off" })).toBeInTheDocument();
  });

  it("a computer without projects, or that has not been heard of, is not listed", async () => {
    await open();
    says(shell.places({ asleep: [{ id: "9", name: "Kitchen", seen: null, known: false }] }));
    expect(screen.queryByText("Kitchen")).toBeNull();
  });

  it("a new one is opened by asking, with the number to compare, and is offered the way back", async () => {
    shell.known = false;
    shell.answer = null;
    shell.mayLetBack = true;
    await open();
    expect(shell.opened).toHaveLength(0);
    await userEvent.click(await screen.findByRole("button", { name: /Home PC/ }));
    expect(shell.opened[0]).toMatchObject({ computer: "7", ask: true });
    act(() => shell.opened[0]!.on({ asking: "482 913" }));
    expect(await screen.findByText("482 913")).toBeInTheDocument();
    shell.answer = { open: { met: false } };
    act(() => shell.opened[0]!.on({ open: { met: true } }));
    shell.known = true;
    says(shell.places());
    await userEvent.click(await screen.findByRole("button", { name: "Let Home PC in" }));
    expect(shell.calls).toContainEqual(["let_back", { computer: "7" }]);
    await waitFor(() => expect(location.hash).toBe("#/c/7/p/far-1"));
  });

  it("signing out forgets them", async () => {
    await open();
    await screen.findByRole("link", { name: /Garden planner/ });
    act(() => void window.dispatchEvent(new Event("pagehide")));
    expect(localStorage.getItem("pp.there")).toContain("Garden planner");
    says(null);
    expect(localStorage.getItem("pp.there")).toBeNull();
    expect(useThere.getState().computers).toEqual([]);
    expect(screen.queryByRole("button", { name: /OFFICE/ })).toBeNull();
  });
});
