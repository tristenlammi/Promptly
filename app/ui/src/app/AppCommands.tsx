import { useEffect } from "react";
import { Blocks,
  CalendarClock,
  Component,
  FileDiff,
  Folder,
  FolderTree,
  GitBranch,
  Globe,
  GitFork,
  Inbox,
  LayoutList,
  MessagesSquare,
  Monitor,
  Moon,
  PanelLeft,
  PanelRight,
  RefreshCw,
  Settings,
  SquareTerminal,
  Sun,
  Users,
} from "lucide-react";
import { isAway } from "@/lib/away";
import { useRegisterCommands, type Command } from "@/lib/commands";
import { APP_ACTIONS } from "@/lib/keys";
import { refreshProviders, updateSettings, useProjects } from "@/stores";
import { showRightTab, toggleRightPanel, toggleSidebar, toggleTerminal } from "./layout";
import { navigate } from "./router";
import { useCurrentThreadId } from "./context";
import { forkThread } from "@/features/fork";
import { onPreviewCommand } from "@/features/preview/agent";
import { letGo, onBrowserAsked, onTurnOver } from "@/features/browser/chat/asks";
import { onPluginsAsked } from "@/features/plugins/asked";
import { tellPlaced } from "@/features/browser/chat/chats";
import { useWebStore, web } from "@/features/browser/store";
import { inBrowser, openLink } from "@/lib/openExternal";
import { getEngine, on } from "@/lib/engine";
import { holds, only, useHolds } from "@/lib/windows";
import { startSideChat } from "@/features/sidechat";
import { useThreadsStore } from "@/stores/threads";

const STATIC_COMMANDS: Command[] = [
  { id: "view.toggleSidebar", title: "Toggle sidebar", group: "View", shortcut: APP_ACTIONS.toggleSidebar, icon: <PanelLeft />, run: toggleSidebar },
  { id: "view.toggleRightPanel", title: "Toggle side panel", group: "View", shortcut: APP_ACTIONS.toggleRightPanel, icon: <PanelRight />, run: toggleRightPanel },
  { id: "view.toggleTerminal", title: "Toggle terminal", group: "View", shortcut: APP_ACTIONS.toggleTerminal, icon: <SquareTerminal />, run: toggleTerminal },
  { id: "view.changes", title: "Show changes", group: "View", shortcut: APP_ACTIONS.showChanges, icon: <FileDiff />, run: () => showRightTab("changes", { toggle: false }) },
  { id: "view.files", title: "Show files", group: "View", shortcut: APP_ACTIONS.showFiles, icon: <FolderTree />, run: () => showRightTab("files", { toggle: false }) },
  { id: "view.git", title: "Show git", group: "View", shortcut: APP_ACTIONS.showGit, icon: <GitBranch />, run: () => showRightTab("git", { toggle: false }) },
  { id: "view.preview", title: "Show preview", group: "View", shortcut: APP_ACTIONS.showPreview, icon: <Globe />, run: () => showRightTab("preview", { toggle: false }) },
  { id: "view.team", title: "Show the team", group: "View", keywords: ["helpers", "orchestrator", "workers", "agents"], shortcut: APP_ACTIONS.showTeam, icon: <Users />, run: () => showRightTab("team", { toggle: false }) },
  { id: "view.issues", title: "Show issues", group: "View", keywords: ["faults", "bugs", "fixes", "reports", "github"], shortcut: APP_ACTIONS.showIssues, icon: <Inbox />, run: () => showRightTab("issues", { toggle: false }) },
  { id: "view.jobs", title: "Show repeat jobs", group: "View", keywords: ["nightly", "schedule", "audit", "security", "every night", "recurring"], shortcut: APP_ACTIONS.showJobs, icon: <CalendarClock />, run: () => showRightTab("jobs", { toggle: false }) },
  { id: "view.overview", title: "Show the project overview", group: "View", keywords: ["status", "waiting", "needs me", "ready", "review", "everything"], shortcut: APP_ACTIONS.showOverview, icon: <LayoutList />, run: () => showRightTab("overview", { toggle: false }) },
  { id: "view.side", title: "Show Ask", group: "View", keywords: ["side chat", "question"], shortcut: APP_ACTIONS.showSide, icon: <MessagesSquare />, run: () => showRightTab("side", { toggle: false }) },
  { id: "app.plugins", title: "Open plugins", group: "General", keywords: ["connectors", "mcp", "tools", "blender", "unreal", "github"], icon: <Blocks />, run: () => navigate({ name: "plugins" }) },
  { id: "app.settings", title: "Open settings", group: "General", shortcut: APP_ACTIONS.settings, icon: <Settings />, run: () => navigate({ name: "settings", section: "general" }) },
  { id: "theme.light", title: "Theme: light", group: "General", keywords: ["appearance"], icon: <Sun />, run: () => void updateSettings({ theme: "light" }) },
  { id: "theme.dark", title: "Theme: dark", group: "General", keywords: ["appearance"], icon: <Moon />, run: () => void updateSettings({ theme: "dark" }) },
  { id: "theme.system", title: "Theme: follow the system", group: "General", keywords: ["appearance"], icon: <Monitor />, run: () => void updateSettings({ theme: "system" }) },
  { id: "providers.refresh", title: "Look again for agents", group: "General", keywords: ["providers", "sign in", "install"], icon: <RefreshCw />, run: () => void refreshProviders() },
  { id: "dev.components", title: "Developer: component gallery", group: "Developer", icon: <Component />, run: () => navigate({ name: "dev-components" }) },
];

/** What is not there on another device (see `lib/away`). */
const AT_THE_COMPUTER = new Set(["view.toggleTerminal", "view.preview", "app.settings", "theme.light", "theme.dark", "theme.system", "dev.components"]);

/** The frame's own commands (the palette lists them), and "Go to <project>" for each project. */
export function AppCommands() {
  useRegisterCommands(isAway() ? STATIC_COMMANDS.filter((c) => !AT_THE_COMPUTER.has(c.id)) : STATIC_COMMANDS, []);
  // What an agent asks of a thread's preview reaches the window through the engine.
  useEffect(() => (isAway() ? undefined : on("preview.command", (e) => void (holds("projects") && onPreviewCommand(e)))), []);
  // And what one asks of the person's own Promptly.
  useEffect(() => (isAway() ? undefined : on("plugins.asked", (e) => void (holds("projects") && onPluginsAsked(e)))), []);
  // The browser went to another window, and what was asked here is not seen there.
  const browser = useHolds("browser");
  useEffect(() => void (browser || letGo()), [browser]);
  // And what one asks of the person's own tabs.
  useEffect(() => (isAway() ? undefined : on("browser.asked", (e) => void (holds("browser") && onBrowserAsked(e)))), []);
  useEffect(() => (isAway() ? undefined : on("thread.turn", (e) => void (holds("browser") && onTurnOver(e.thread_id, e.turn)))), []);
  useEffect(() => {
    if (isAway()) return;
    inBrowser.open = (url) => openLink(useWebStore.getState().state, url, web);
    if (only()) return;
    // Told whole after each time the engine was away: it keeps this in memory only.
    const whole = () => tellPlaced(useWebStore.getState().state, true);
    if (getEngine().state.status === "open") whole();
    const offs = [
      getEngine().onState((s) => s.status === "open" && whole()),
      useWebStore.subscribe((s, had) => {
        if (s.state !== had.state) tellPlaced(s.state);
      }),
    ];
    return () => offs.forEach((off) => off());
  }, []);
  const threadId = useCurrentThreadId();
  useRegisterCommands(
    threadId
      ? [
          {
            id: "thread.fork",
            title: "Fork this thread (a copy to try another way in)",
            group: "Thread",
            keywords: ["branch", "copy", "duplicate"],
            icon: <GitFork />,
            run: () => void forkThread(threadId),
          },
          {
            id: "thread.sideChat",
            title: "Ask about the project (Ask)",
            group: "Thread",
            keywords: ["btw", "side question", "side chat", "aside"],
            icon: <MessagesSquare />,
            run: () => {
              showRightTab("side", { toggle: false });
              const has = Object.values(useThreadsStore.getState().byId).some((t) => t.side_of === threadId);
              void (has ? Promise.resolve() : startSideChat(threadId)).then(() => {
                // The panel draws its message box a moment after it opens.
                setTimeout(() => document.querySelector<HTMLTextAreaElement>("[data-side-composer] textarea")?.focus(), 80);
              });
            },
          },
        ]
      : [],
    [threadId],
  );
  const { projects } = useProjects();
  useRegisterCommands(
    projects.map((p) => ({
      id: `goto.project.${p.id}`,
      title: `Go to ${p.name}`,
      group: "Go to",
      keywords: [p.path],
      icon: <Folder />,
      run: () => navigate({ name: "project", projectId: p.id }),
    })),
    [projects],
  );
  return null;
}
