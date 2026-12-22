import { HelperThreadBar } from "@/features/team/HelperThreadBar";
import { HelpersStrip } from "@/features/team/HelpersStrip";
import { FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { EmptyState, ErrorState, Spinner } from "@/components/ui";
import { Composer } from "@/features/composer";
import { NeedsYouBar } from "@/features/approvals";
import { ProviderSetupCallout, Welcome } from "@/features/onboarding";
import { ProjectSetupPage } from "@/features/project-setup";
import { Timeline } from "@/features/timeline";
import { isAway } from "@/lib/away";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { getLastUsedProject, loadThreadDetail, upsertThread, useProject, useProjects, useSettingsStore, useThread, useThreadDetail } from "@/stores";
import { HereOnly } from "./HereOnly";
import { navigate } from "./router";

/** A thread: the timeline above, the composer below. Marks it read while shown. */
export function ThreadView({ threadId }: { threadId: string }) {
  const { status, error } = useThreadDetail(threadId);
  const thread = useThread(threadId);

  useEffect(() => {
    if (thread?.unread) void call("threads.update", { thread_id: threadId, unread: false }).catch(() => {});
  }, [thread?.unread, threadId]);

  if (status === "error" && !thread)
    return (
      <ErrorState
        title="Couldn't open this thread"
        message={error}
        onRetry={() => void loadThreadDetail(threadId)}
      />
    );
  return (
    <div className="flex h-full min-h-0 flex-col" data-thread-main>
      <HelperThreadBar threadId={threadId} />
      <div className="min-h-0 flex-1">
        <Timeline threadId={threadId} />
      </div>
      <div className="shrink-0">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 empty:hidden">
          <ProviderSetupCallout />
          <HelpersStrip threadId={threadId} />
          {/* Last, so that nothing between it and the message box comes and goes under its buttons. */}
          <NeedsYouBar threadId={threadId} />
        </div>
        <Composer threadId={threadId} />
      </div>
    </div>
  );
}

/**
 * A project: its setup the first time, afterwards straight on to its Main chat, where the
 * person talks to the orchestrator.
 */
export function ProjectView({ projectId }: { projectId: string }) {
  const project = useProject(projectId);
  const { status } = useProjects();
  if (!project) {
    if (status === "ready")
      return <ErrorState title="This project is not here" message="It may have been removed." onRetry={() => navigate({ name: "home" })} />;
    return null;
  }
  if (!project.setup.done && isAway()) return <HereOnly what={`${project.name} is not set up yet. Choose its orchestrator in Promptly Projects on your computer, then carry on from here.`} />;
  if (!project.setup.done) return <ProjectSetupPage projectId={projectId} />;
  return <OpenMain key={projectId} projectId={projectId} />;
}

/** Asks for the project's Main chat (made the first time) and goes there. */
function OpenMain({ projectId }: { projectId: string }) {
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let gone = false;
    call("projects.main", { project_id: projectId }).then(
      (main) => {
        if (gone) return;
        upsertThread(main);
        navigate({ name: "thread", threadId: main.id }, { replace: true });
      },
      (e: unknown) => {
        if (!gone) setError(errorMessage(e));
      },
    );
    return () => {
      gone = true;
    };
  }, [projectId, attempt]);

  if (error)
    return (
      <ErrorState
        title="Couldn't open this project's main chat"
        message={error}
        onRetry={() => {
          setError(null);
          setAttempt((n) => n + 1);
        }}
      />
    );
  return (
    <div className="flex h-full items-center justify-center gap-2 text-sm text-fg-subtle">
      <Spinner size="sm" label="Opening the main chat" />
      Opening the main chat…
    </div>
  );
}

/** Home: the welcome when there is no project yet, else a nudge to pick or start one. */
export function HomeView() {
  const { projects, status } = useProjects();
  // Which ones are archived is in the settings: wait for them, or for word that they won't come.
  const settled = useSettingsStore((s) => s.settings !== null || s.status === "error");
  useEffect(() => {
    // With projects, home goes to the one used last.
    if (status === "ready" && settled && projects.length) {
      const last = getLastUsedProject()!;
      navigate({ name: "project", projectId: last.id }, { replace: true });
    }
  }, [status, settled, projects]);
  if (status === "ready" && projects.length === 0) return isAway() ? <HereOnly what="There is no project yet. Add one in Promptly Projects on your computer." /> : <Welcome />;
  if (status === "error") return <ErrorState title="Couldn't load your projects" />;
  return <EmptyState icon={<FolderOpen />} title="Loading your projects…" />;
}
