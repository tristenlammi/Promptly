import { ArrowLeft, CalendarClock, FileDiff, FolderTree, GitBranch, Globe, Inbox, LayoutList, MessagesSquare, Minimize2, Monitor, PanelLeft, PanelRight, Search, SquareTerminal, Users } from "lucide-react";
import type { ReactNode } from "react";
import { IconButton, Kbd } from "@/components/ui";
import { APP_ACTIONS, runAction, useChord } from "@/lib/keys";
import { computerName, isAway, isBare } from "@/lib/away";
import { tell } from "@/lib/engine/frame";
import { cn } from "@/lib/cn";
import { plural } from "@/lib/format";
import { useFixesReady, useGitStatus, useJobsReady, useProject, useProvider, useThread, useThreadSummary } from "@/stores";
import { ProjectPages } from "@/features/browser/chat/ProjectPages";
import { useCoordinates, useHasTeam } from "@/features/team/team";
import { RunningButton } from "@/features/running";
import { ChatSwitcher } from "@/features/sidebar/ChatSwitcher";
import { ProjectTile } from "@/features/sidebar/ProjectTile";
import { UsageChip } from "@/features/usage";
import { useWantsYou } from "@/features/overview/OverviewPanel";
import { useCurrentProjectId, useCurrentThreadId, useCurrentWorkspace } from "./context";
import { hasDock } from "./dockPrefs";
import { PHONE_WIDTH, showRightTab, toggleSidebar, toggleTerminal, useLayout, useWindowWidth, type RightTab } from "./layout";
import { href, navigate } from "./router";

const TABS: { tab: RightTab; label: string; icon: ReactNode; action: string }[] = [
  { tab: "overview", label: "Overview", icon: <LayoutList />, action: APP_ACTIONS.showOverview },
  { tab: "changes", label: "Changes", icon: <FileDiff />, action: APP_ACTIONS.showChanges },
  { tab: "files", label: "Files", icon: <FolderTree />, action: APP_ACTIONS.showFiles },
  { tab: "git", label: "Git", icon: <GitBranch />, action: APP_ACTIONS.showGit },
  { tab: "preview", label: "Preview", icon: <Globe />, action: APP_ACTIONS.showPreview },
  { tab: "team", label: "Team", icon: <Users />, action: APP_ACTIONS.showTeam },
  { tab: "issues", label: "Issues", icon: <Inbox />, action: APP_ACTIONS.showIssues },
  { tab: "jobs", label: "Jobs", icon: <CalendarClock />, action: APP_ACTIONS.showJobs },
  { tab: "side", label: "Ask", icon: <MessagesSquare />, action: APP_ACTIONS.showSide },
];

/** The palette owns its open state and listens to its action; run the action. */
function openPalette() {
  runAction(APP_ACTIONS.palette);
}

/**
 * The thin bar over the thread: where you are, the branch, and the panel toggles. The desktop shell
 * uses the system's own title bar, so nothing here is set aside for window buttons.
 */
export function TopBar({ framed = false }: { /** On a sheet, with the start page behind it. */ framed?: boolean }) {
  const layout = useLayout();
  const threadId = useCurrentThreadId();
  const projectId = useCurrentProjectId();
  const project = useProject(projectId);
  const detail = useThread(threadId);
  const summary = useThreadSummary(threadId);
  const thread = detail ?? summary;
  const workspace = useCurrentWorkspace();
  const git = useGitStatus(workspace);
  // What is checked out now, before what the thread was made on.
  const branch = git?.git?.branch ?? thread?.workspace.branch ?? null;
  const paletteChord = useChord(APP_ACTIONS.palette);
  const hasTeam = useHasTeam(threadId);
  // Fixes waiting to be merged, as a small count on the Issues button.
  const fixesReady = useFixesReady(project?.id, !!project?.setup?.issues?.enabled);
  // The same for the work of repeat jobs.
  const jobsReady = useJobsReady(project?.id);
  // What waits for the person anywhere in the project, as a small count on the Overview button.
  const wantsYou = useWantsYou(project?.id);
  // Who leads: the model of a thread that coordinates a team, by name, when that is known.
  const coordinates = useCoordinates(threadId);
  const provider = useProvider(thread?.provider_id);
  const leadModel = thread?.model ? provider?.models.find((m) => m.id === thread.model) : provider?.models.find((m) => m.is_default && m.id !== "default");
  const phone = useWindowWidth() < PHONE_WIDTH;
  const on = computerName();
  const lead = coordinates ? (leadModel?.name ?? thread?.model ?? null) : null;

  return (
    <header
      className="@container flex h-[var(--topbar-height)] shrink-0 items-center gap-1 border-b border-border-subtle bg-canvas px-2"
    >
      {/* The sidebar has its own button to hide it. */}
      {phone && isBare() ? (
        <IconButton className="no-drag" label="Back to your projects" icon={<ArrowLeft />} onClick={() => tell({ pp: "back" })} />
      ) : phone && hasDock() ? (
        <IconButton className="no-drag" label="Back to Start" icon={<ArrowLeft />} onClick={() => navigate({ name: "home" })} />
      ) : layout.sidebarOpen && !phone ? null : (
        <>
          {framed ? <IconButton className="no-drag" label="Back to Start" icon={<Minimize2 />} onClick={() => navigate({ name: "home" })} /> : null}
          <IconButton className="no-drag" label="Show sidebar" shortcut={APP_ACTIONS.toggleSidebar} icon={<PanelLeft />} onClick={toggleSidebar} />
        </>
      )}
      <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1.5 px-1 text-base">
        {project ? <ProjectTile project={project} size="sm" /> : null}
        {project && phone && on ? (
          // Two lines on a phone: the project, and under it the computer it is on.
          <span className="flex min-w-0 flex-col leading-tight">
            <a href={href({ name: "project", projectId: project.id })} className="no-drag truncate rounded-sm font-medium text-fg focus-ring">
              {project.name}
            </a>
            <span className="flex min-w-0 items-center gap-1 text-2xs text-fg-subtle">
              <Monitor aria-hidden className="size-2.5 shrink-0" />
              <span className="truncate">{on}</span>
            </span>
          </span>
        ) : project ? (
          <a href={href({ name: "project", projectId: project.id })} className="no-drag min-w-0 shrink-0 truncate rounded-sm font-medium text-fg hover:text-accent-text focus-ring">
            {project.name}
          </a>
        ) : (
          <span className="font-medium text-fg">Projects</span>
        )}
        {thread ? (
          <>
            <span aria-hidden className="text-fg-subtle">
              ·
            </span>
            <ChatSwitcher projectId={thread.project_id} threadId={thread.id} title={thread.title} />
          </>
        ) : null}
        {branch ? (
          <span className={cn("no-drag hidden min-w-0 shrink items-center gap-1.5 overflow-hidden text-fg-muted", on ? "@4xl:flex" : "@xl:flex")} title={`On the branch ${branch}`}>
            <span aria-hidden className="text-fg-subtle">
              ·
            </span>
            <span className="hidden shrink-0 @6xl:inline">branch</span>
            <span className="min-w-0 truncate font-mono text-sm">{branch}</span>
          </span>
        ) : null}
        {on && !phone ? (
          <span title={`This project is on ${on}, and is worked on there`} className="no-drag flex h-6 shrink-0 items-center gap-1.5 rounded-row bg-accent-soft px-2.5 text-xs font-medium text-accent-text">
            <Monitor aria-hidden className="size-3.5" />
            <span className="hidden max-w-40 truncate @2xl:inline">{on}</span>
          </span>
        ) : null}
      </nav>
      <UsageChip projectId={project?.id} lead={lead} className="mr-1 hidden @xl:inline-flex" />
      <button
        type="button"
        onClick={openPalette}
        className={cn(
          "no-drag hidden h-small w-48 items-center gap-2 rounded-btn bg-well px-2.5 text-sm text-fg-muted",
          "transition-colors hover:bg-active hover:text-fg focus-ring",
          // The computer's name takes its room while there is little.
          on ? "@4xl:flex" : "@3xl:flex",
        )}
      >
        <Search className="size-3.5" />
        <span className="flex-1 truncate whitespace-nowrap text-left">Ask or find</span>
        {paletteChord ? <Kbd chord={paletteChord} /> : null}
      </button>
      <div className="no-drag ml-1 flex items-center gap-0.5">
        {project && !phone ? <ProjectPages project={project} /> : null}
        {TABS.filter((t) => (!phone || t.tab === "overview") && !(isAway() && t.tab === "preview") && !(!hasTeam && t.tab === "team") && !(!project && (t.tab === "issues" || t.tab === "jobs" || t.tab === "overview"))).map((t) => {
          const count = t.tab === "issues" ? fixesReady : t.tab === "jobs" ? jobsReady : t.tab === "overview" ? wantsYou : 0;
          const button = (
            <IconButton
              key={t.tab}
              label={!count ? t.label : t.tab === "overview" ? `${t.label}, ${plural(count, "thing")} for you` : t.tab === "jobs" ? `${t.label}, ${count} ready` : `${t.label}, ${plural(count, "fix", "fixes")} ready`}
              shortcut={t.action}
              icon={t.icon}
              active={layout.rightOpen && layout.rightTab === t.tab}
              onClick={() => showRightTab(t.tab)}
            />
          );
          if (!count) return button;
          return (
            <span key={t.tab} className="relative inline-flex">
              {button}
              <span
                aria-hidden
                {...(t.tab === "issues" ? { "data-fixes-ready": true } : t.tab === "jobs" ? { "data-jobs-ready": true } : { "data-wants-you": true })}
                className="ui-count pointer-events-none absolute -right-0.5 -top-0.5 h-4! min-w-4! px-1! text-[10px]! leading-4!"
              >
                {count > 9 ? "9+" : count}
              </span>
            </span>
          );
        })}
        {phone || isAway() ? null : (
          <>
            <span className="mx-1 h-4 w-px bg-border" aria-hidden />
            <RunningButton projectId={project?.id ?? projectId} threadId={threadId} />
            <IconButton
              label={layout.terminalOpen ? "Hide terminal" : "Show terminal"}
              shortcut={APP_ACTIONS.toggleTerminal}
              icon={<SquareTerminal />}
              active={layout.terminalOpen}
              onClick={toggleTerminal}
            />
          </>
        )}
        <IconButton
          label={layout.rightOpen ? "Hide side panel" : "Show side panel"}
          shortcut={APP_ACTIONS.toggleRightPanel}
          icon={<PanelRight />}
          active={layout.rightOpen}
          onClick={() => showRightTab(layout.rightTab)}
        />
      </div>
    </header>
  );
}
