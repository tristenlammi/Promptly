import { CalendarClock, FileDiff, FolderTree, GitBranch, Globe, Inbox, LayoutList, MessagesSquare, Users, X } from "lucide-react";
import { IconButton, TabPanel, Tabs } from "@/components/ui";
import { ChangesPanel } from "@/features/changes";
import { FilesPanel } from "@/features/files";
import { GitPanel } from "@/features/git";
import { IssuesPanel } from "@/features/issues";
import { JobsPanel } from "@/features/jobs";
import { OverviewPanel } from "@/features/overview/OverviewPanel";
import { PreviewPanel } from "@/features/preview";
import { SideChatPanel } from "@/features/sidechat";
import { useHasTeam } from "@/features/team/team";
import { TeamPanel } from "@/features/team/TeamPanel";
import { isAway } from "@/lib/away";
import { useProject } from "@/stores";
import { useCurrentProjectId, useCurrentThreadId, useCurrentWorkspace } from "./context";
import { setLayout, useLayout, type RightTab } from "./layout";

/** The right panel: Overview, Changes, Files, Git, Preview, Team, Issues, Jobs, Ask. Only the open tab is mounted. */
export function RightPanel() {
  const layout = useLayout();
  const threadId = useCurrentThreadId();
  // The team's tab is there for a thread that has a team (or helpers that worked for it).
  const hasTeam = useHasTeam(threadId);
  // The issues' and the jobs' tabs are there whenever a project is in view.
  const projectId = useCurrentProjectId();
  const hasProject = !!useProject(projectId);
  const rightTab = (!hasTeam && layout.rightTab === "team") || (!hasProject && (layout.rightTab === "issues" || layout.rightTab === "jobs" || layout.rightTab === "overview")) || (isAway() && layout.rightTab === "preview") ? "changes" : layout.rightTab;
  const workspace = useCurrentWorkspace();
  return (
    <aside aria-label="Side panel" className="flex h-full min-h-0 flex-col bg-canvas">
      <Tabs<RightTab>
        aria-label="Side panel"
        value={rightTab}
        onChange={(t) => setLayout({ rightTab: t })}
        className="h-full"
        tabs={[
          ...(hasProject ? [{ value: "overview" as const, label: "Overview", icon: <LayoutList /> }] : []),
          { value: "changes", label: "Changes", icon: <FileDiff /> },
          { value: "files", label: "Files", icon: <FolderTree /> },
          { value: "git", label: "Git", icon: <GitBranch /> },
          // The preview shows a page of that computer's own, which no other device can reach.
          ...(isAway() ? [] : [{ value: "preview" as const, label: "Preview", icon: <Globe /> }]),
          ...(hasTeam ? [{ value: "team" as const, label: "Team", icon: <Users /> }] : []),
          ...(hasProject ? [{ value: "issues" as const, label: "Issues", icon: <Inbox /> }] : []),
          ...(hasProject ? [{ value: "jobs" as const, label: "Jobs", icon: <CalendarClock /> }] : []),
          // "Ask" is the side chat (its id stays `side`, so a saved layout still opens it). It is
          // there beside an orchestrator too: a question asked here does not steer the work.
          { value: "side", label: "Ask", icon: <MessagesSquare /> },
        ]}
        actions={<IconButton size="sm" label="Close panel" icon={<X />} onClick={() => setLayout({ rightOpen: false })} />}
      >
        {hasProject ? (
          <TabPanel value="overview">
            <OverviewPanel projectId={projectId} />
          </TabPanel>
        ) : null}
        <TabPanel value="changes">
          <ChangesPanel threadId={threadId} />
        </TabPanel>
        <TabPanel value="files">
          <FilesPanel workspace={workspace} />
        </TabPanel>
        <TabPanel value="git">
          <GitPanel workspace={workspace} />
        </TabPanel>
        <TabPanel value="preview">
          <PreviewPanel threadId={threadId} />
        </TabPanel>
        {hasTeam ? (
          <TabPanel value="team">
            <TeamPanel threadId={threadId} />
          </TabPanel>
        ) : null}
        {hasProject ? (
          <TabPanel value="issues">
            <IssuesPanel projectId={projectId} />
          </TabPanel>
        ) : null}
        {hasProject ? (
          <TabPanel value="jobs">
            <JobsPanel projectId={projectId} />
          </TabPanel>
        ) : null}
        <TabPanel value="side">
          <SideChatPanel threadId={threadId} />
        </TabPanel>
      </Tabs>
    </aside>
  );
}
