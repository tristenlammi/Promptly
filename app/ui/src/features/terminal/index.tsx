import { isMac } from "@/lib/keys/chords";
import { writeClipboard } from "@/lib/clipboard";
import { Copy, ClipboardPaste, MessageSquarePlus, SquareTerminal, WifiOff } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toggleTerminal } from "@/app/layout";
import { runCommand, useRegisterCommands } from "@/lib/commands";
import { Button, Callout, ContextMenu, EmptyState, ErrorState, Spinner, toast } from "@/components/ui";
import { addSnippet } from "@/features/composer/draftStore";
import { snippetLines, snippetOf } from "@/features/composer/snippets";
import type { ProjectScript, Terminal, WorkspaceRef } from "@/protocol";
import { useConnectionStore, useProjects, useThreadSummary } from "@/stores";
import { workspaceKey } from "@/stores/git";
import { useUiSetting } from "@/stores/settings";
import "@xterm/xterm/css/xterm.css";
import "./commands";
import { SessionManager } from "./sessions";
import {
  closeTab,
  loadTabs,
  openTab,
  renameTab,
  setActive,
  setCurrent,
  useTerminalStore,
} from "./store";
import { TabBar, tabTitle } from "./TabBar";
import { createTerm } from "./xterm";

export type { TerminalRunArgs } from "./commands";

/** How much of a terminal goes to the agent when nothing is selected. */
const TAIL_LINES = 60;

/** The person's own shell in the workspace, with tabs. Mounted by the frame only while open. */
export function TerminalDrawer({ workspace }: { workspace: WorkspaceRef | null }) {
  if (!workspace) {
    return (
      <EmptyState
        compact
        icon={<SquareTerminal />}
        title="No project open"
        description="Open a project or a chat to get a terminal in its folder."
      />
    );
  }
  return <Drawer workspace={workspace} />;
}

const NO_TABS: Terminal[] = [];
const NO_SCRIPTS: ProjectScript[] = [];

function Drawer({ workspace }: { workspace: WorkspaceRef }) {
  const key = workspaceKey(workspace);
  const online = useConnectionStore((s) => s.state.status === "open");
  const tabs = useTerminalStore((s) => s.tabs[key]) ?? NO_TABS;
  const activeId = useTerminalStore((s) => s.active[key]) ?? null;
  const names = useTerminalStore((s) => s.names);
  const loading = useTerminalStore((s) => s.loading[key]);
  const problem = useTerminalStore((s) => s.problem[key]) ?? null;
  const focusTick = useTerminalStore((s) => s.focusTick);
  const copyOnSelect = useUiSetting("terminal.copyOnSelect", false);
  const copyRef = useRef(copyOnSelect);
  copyRef.current = copyOnSelect;

  const threadId = workspace.kind === "thread" ? workspace.thread_id : null;
  const summary = useThreadSummary(threadId);
  const projectId = workspace.kind === "project" ? workspace.project_id : (summary?.project_id ?? null);
  const { projects } = useProjects();
  const scripts = projects.find((p) => p.id === projectId)?.scripts ?? NO_SCRIPTS;

  const [mgr, setMgr] = useState<SessionManager | null>(null);
  useEffect(() => {
    const m = new SessionManager(createTerm, () => copyRef.current);
    m.start();
    setMgr(m);
    return () => {
      m.dispose();
      setMgr(null);
    };
  }, []);

  // Which workspace the drawer shows (for the shortcuts and commands that work without it).
  useEffect(() => {
    setCurrent(workspace);
  }, [workspace]);
  useEffect(() => () => setCurrent(null), []);

  // Tabs follow the workspace; after a reconnect read them again and redraw from scrollback.
  const wasOffline = useRef(false);
  useEffect(() => {
    if (!online) {
      wasOffline.current = true;
      return;
    }
    let live = true;
    void loadTabs(workspace).then(() => {
      if (live && wasOffline.current) {
        wasOffline.current = false;
        void mgr?.reattachAll();
      }
    });
    return () => {
      live = false;
    };
  }, [online, workspace, mgr]);

  // Every known tab gets an xterm that attaches now, so hidden tabs stay current.
  useEffect(() => {
    if (mgr) for (const t of tabs) mgr.ensure(t);
  }, [mgr, tabs]);

  // Re-theme live.
  useEffect(() => {
    if (!mgr) return;
    const mo = new MutationObserver(() => mgr.retheme());
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-look"] });
    return () => mo.disconnect();
  }, [mgr]);

  const wantFocus = useRef(false);
  const focusActive = useCallback(() => {
    mgr?.focus(activeId);
  }, [mgr, activeId]);
  const seenTick = useRef(focusTick);
  useEffect(() => {
    if (focusTick !== seenTick.current) {
      seenTick.current = focusTick;
      mgr?.focus(activeId);
    }
  }, [focusTick, mgr, activeId]);

  const onNew = useCallback(() => {
    wantFocus.current = true;
    void openTab(workspace);
  }, [workspace]);
  const onClose = useCallback(
    (id: string) => {
      mgr?.drop(id);
      void closeTab(workspace, id);
    },
    [mgr, workspace],
  );

  const shown = tabs.find((t) => t.id === activeId) ?? null;

  // What the terminal shows goes with the thread's next message: what is selected, or
  // else its last lines. Only a thread has a message box to take it.
  const sendToAgent = useCallback(() => {
    if (!mgr || !shown || !threadId) return;
    const picked = mgr.selection(shown.id);
    const snippet = snippetOf(tabTitle(shown, names, tabs), picked.trim() ? picked : mgr.tail(shown.id, TAIL_LINES));
    if (!snippet) {
      toast.warning("There is nothing in this terminal to send yet");
      return;
    }
    addSnippet(threadId, snippet);
    const n = snippetLines(snippet);
    toast.success(picked.trim() ? "The selection goes with your next message" : `The last ${n} ${n === 1 ? "line goes" : "lines go"} with your next message`, {
      description: picked.trim() ? undefined : "Select part of the output first to send only that.",
    });
    document.querySelector<HTMLTextAreaElement>("[data-thread-main] textarea[aria-label='Message']")?.focus();
  }, [mgr, shown, threadId, names, tabs]);
  const canSend = !!threadId && !!shown;
  useRegisterCommands(
    canSend
      ? [
          {
            id: "terminal.sendToAgent",
            title: "Terminal: send output to the agent",
            group: "Terminal",
            keywords: ["error", "log", "paste", "attach"],
            icon: <MessageSquarePlus />,
            run: sendToAgent,
          },
        ]
      : [],
    [canSend, sendToAgent],
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar" data-testid="terminal-drawer">
      <TabBar
        tabs={tabs}
        activeId={activeId}
        names={names}
        scripts={scripts}
        offline={!online}
        onSelect={(id) => {
          wantFocus.current = true;
          setActive(workspace, id);
        }}
        onClose={onClose}
        onRename={renameTab}
        onNew={onNew}
        onSendToAgent={canSend ? sendToAgent : undefined}
        onEditScripts={projectId ? () => runCommand("project.settings", { projectId }) : undefined}
        onRunScript={(s) => {
          wantFocus.current = true;
          void openTab(workspace, { command: s.command, title: s.name });
        }}
        onHide={toggleTerminal}
      />
      {!online ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-warning-border bg-warning-soft px-3 py-1 text-sm text-warning-text">
          <WifiOff className="size-3.5" />
          Not connected to the engine. Your terminals keep running and will reconnect.
        </div>
      ) : null}
      {problem && tabs.length > 0 ? (
        <Callout tone="danger" className="m-2 py-1.5">
          {problem}
        </Callout>
      ) : null}
      <div className="relative min-h-0 flex-1">
        {shown && mgr ? (
          <Viewport
            key={shown.id}
            mgr={mgr}
            terminal={shown}
            wantFocus={wantFocus}
            onFocusRequest={focusActive}
            onSendToAgent={canSend ? sendToAgent : undefined}
          />
        ) : tabs.length === 0 ? (
          <Empty
            loading={loading === "loading" || (loading === undefined && online)}
            online={online}
            problem={loading === "error" ? problem : null}
            onNew={onNew}
            onRetry={() => void loadTabs(workspace)}
            limitProblem={problem}
          />
        ) : null}
      </div>
    </div>
  );
}

function Empty({
  loading,
  online,
  problem,
  limitProblem,
  onNew,
  onRetry,
}: {
  loading: boolean;
  online: boolean;
  problem: string | null;
  limitProblem: string | null;
  onNew: () => void;
  onRetry: () => void;
}) {
  if (!online) {
    return (
      <EmptyState compact icon={<WifiOff />} title="Not connected" description="Terminals come back when the engine does." />
    );
  }
  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-fg-subtle">
        <Spinner />
      </div>
    );
  }
  if (problem) return <ErrorState compact title="Couldn't load the terminals" message={problem} onRetry={onRetry} />;
  return (
    <EmptyState
      compact
      icon={<SquareTerminal />}
      title="No terminals yet"
      description={limitProblem ?? "Open one to run commands in this folder."}
      action={<Button size="sm" onClick={onNew}>Open a terminal</Button>}
    />
  );
}

/** The shown tab: one xterm in the page, kept fitted to the space. Mounted per tab. */
function Viewport({
  mgr,
  terminal,
  wantFocus,
  onFocusRequest,
  onSendToAgent,
}: {
  mgr: SessionManager;
  terminal: Terminal;
  wantFocus: { current: boolean };
  onFocusRequest: () => void;
  onSendToAgent?: (() => void) | undefined;
}) {
  const host = useRef<HTMLDivElement>(null);
  const id = terminal.id;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    mgr.show(id, el, terminal, wantFocus.current);
    // Not reset at once: React's dev double-run of effects must see it too.
    const reset = setTimeout(() => (wantFocus.current = false), 0);
    const ro = new ResizeObserver(() => mgr.requestFit());
    ro.observe(el);
    const onWin = () => mgr.requestFit();
    window.addEventListener("resize", onWin);
    return () => {
      clearTimeout(reset);
      ro.disconnect();
      window.removeEventListener("resize", onWin);
      mgr.hide(id, el);
    };
    // The terminal object changes on every exit/size update; showing depends on the id only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mgr, id]);

  const paste = async () => {
    try {
      mgr.paste(id, await navigator.clipboard.readText());
    } catch {
      // The clipboard was refused.
    }
  };

  return (
    <ContextMenu
      items={[
        {
          label: "Copy",
          icon: <Copy />,
          chord: isMac ? "mod+c" : "mod+shift+c",
          onSelect: () => void writeClipboard(mgr.selection(id)).catch(() => {}),
        },
        { label: "Paste", icon: <ClipboardPaste />, chord: isMac ? "mod+v" : "mod+shift+v", disabled: terminal.exit_code != null, onSelect: () => void paste() },
        ...(onSendToAgent ? [{}, { label: "Send to the agent", icon: <MessageSquarePlus />, onSelect: onSendToAgent }] : []),
      ]}
    >
      <div
        ref={host}
        data-testid="terminal-host"
        onMouseDown={onFocusRequest}
        className="absolute inset-0 overflow-hidden px-2 py-1"
      />
    </ContextMenu>
  );
}
