import { getLayout, setLayout } from "@/app/layout";
import { parseHash } from "@/app/router";
import { registerCommand, type CommandArgsMap } from "@/lib/commands";
import { registerActions } from "@/lib/keys";
import type { WorkspaceRef } from "@/protocol";
import { workspaceKey } from "@/stores/git";
import { closeTab, openTab, requestFocus, stepTab, useTerminalStore } from "./store";

/** What `terminal.run` takes: the line is typed into a new shell, which stays open afterwards;
 *  the tab is named `title`, else the line. */
export type TerminalRunArgs = CommandArgsMap["terminal.run"];

registerActions([
  { id: "terminal.new", title: "New terminal", defaultChord: "mod+shift+t", group: "Terminal", inTerminal: true },
  { id: "terminal.close", title: "Close terminal", defaultChord: "mod+shift+w", group: "Terminal", inTerminal: true },
  { id: "terminal.next", title: "Next terminal tab", defaultChord: "mod+shift+]", group: "Terminal", inTerminal: true },
  { id: "terminal.prev", title: "Previous terminal tab", defaultChord: "mod+shift+[", group: "Terminal", inTerminal: true },
  { id: "terminal.focus", title: "Focus the terminal", defaultChord: "mod+alt+j", group: "Terminal" },
]);

/** The workspace the terminal is for now: the open drawer's, else what the route shows. */
function currentWorkspace(): WorkspaceRef | null {
  const shown = useTerminalStore.getState().current;
  if (shown) return shown;
  const r = parseHash(window.location.hash);
  if (r.name === "thread") return { kind: "thread", thread_id: r.threadId };
  if (r.name === "project") return { kind: "project", project_id: r.projectId };
  return null;
}

function showDrawer() {
  if (!getLayout().terminalOpen) setLayout({ terminalOpen: true });
}

/** Opens the drawer and a new tab, optionally running a command in it. */
export async function runInTerminal(args: Partial<TerminalRunArgs> & { workspace?: WorkspaceRef | null }): Promise<void> {
  const ws = args.workspace ?? currentWorkspace();
  if (!ws) return;
  showDrawer();
  await openTab(ws, { command: args.command ?? null, title: args.title ?? null });
}

const hasDrawer = () => useTerminalStore.getState().current !== null;

function withActive(fn: (ws: WorkspaceRef, activeId: string | null) => void) {
  const ws = useTerminalStore.getState().current;
  if (!ws) return;
  fn(ws, useTerminalStore.getState().active[workspaceKey(ws)] ?? null);
}

/**
 * Commands, for the life of the app (the drawer is mounted only while open, and these have
 * to work when it is closed too).
 *
 * `terminal.run`: `runCommand("terminal.run", { workspace, command, title })`. From the
 * palette it asks for the line first.
 */
registerCommand({
  id: "terminal.run",
  title: "Run a command in a new terminal…",
  group: "Terminal",
  keywords: ["shell", "execute"],
  argument: {
    kind: "text",
    prompt: "Command to run in a new terminal",
    toArgs: (command, { workspace }) => (command.trim() ? { workspace, command: command.trim() } : null),
  },
  run: (args) => runInTerminal(args ?? {}),
});
registerCommand({
  id: "terminal.new",
  title: "New terminal",
  group: "Terminal",
  keywords: ["shell", "console"],
  shortcut: "terminal.new",
  disabledReason: () => (currentWorkspace() ? null : "Open a project or a thread first."),
  run: () => runInTerminal({}),
});
registerCommand({
  id: "terminal.focus",
  title: "Focus the terminal",
  group: "Terminal",
  shortcut: "terminal.focus",
  run: () => {
    showDrawer();
    requestFocus();
  },
});
registerCommand({
  id: "terminal.close",
  title: "Close terminal",
  group: "Terminal",
  shortcut: "terminal.close",
  when: hasDrawer,
  run: () => withActive((ws, id) => id && void closeTab(ws, id)),
});
registerCommand({
  id: "terminal.next",
  title: "Next terminal tab",
  group: "Terminal",
  shortcut: "terminal.next",
  when: hasDrawer,
  run: () => withActive((ws) => stepTab(ws, 1)),
});
registerCommand({
  id: "terminal.prev",
  title: "Previous terminal tab",
  group: "Terminal",
  shortcut: "terminal.prev",
  when: hasDrawer,
  run: () => withActive((ws) => stepTab(ws, -1)),
});

