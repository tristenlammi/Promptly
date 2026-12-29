import { HelperThreadBar } from "@/features/team/HelperThreadBar";
import { HelpersStrip } from "@/features/team/HelpersStrip";
import { FolderOpen, Monitor } from "lucide-react";
import { useEffect, useState } from "react";
import { EmptyState, ErrorState, Spinner } from "@/components/ui";
import { Composer } from "@/features/composer";
import { NeedsYouBar } from "@/features/approvals";
import { ProviderSetupCallout, Welcome } from "@/features/onboarding";
import { ProjectSetupPage } from "@/features/project-setup";
import { useListed } from "@/features/there";
import { Timeline } from "@/features/timeline";
import { computerName, isAway, theComputer } from "@/lib/away";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { getLastUsedProject, loadThreadDetail, upsertThread, useProject, useProjects, useSettingsStore, useThread, useThreadDetail } from "@/stores";
import { StartPage } from "@/features/start/StartPage";
import { hasDock } from "./dockPrefs";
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
        title="Couldn't open this chat"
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
        <WorksOn />
      </div>
    </div>
  );
}

/** Under the message box of a page opened from elsewhere: where the work is done. On a phone the top says it. */
function WorksOn() {
  const name = computerName();
  if (!name) return null;
  return (
    <p className="mx-auto -mt-1 flex w-full max-w-3xl items-center gap-1.5 px-5 pb-2 text-xs text-fg-subtle max-[720px]:hidden">
      <Monitor aria-hidden className="size-3 shrink-0" />
      <span className="truncate">Works on {name}</span>
    </p>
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
  if (!project.setup.done && isAway()) return <HereOnly what={`${project.name} is not set up yet. Choose its orchestrator in the Promptly app on ${theComputer()}, then carry on from here.`} />;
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

/** Home: the welcome when there is no project yet, else the start page. On another device, the project used last. */
export function HomeView() {
  const { projects, status } = useProjects();
  // Which ones are archived is in the settings: wait for them, or for word that they won't come.
  const settled = useSettingsStore((s) => s.settings !== null || s.status === "error");
  const page = hasDock();
  useEffect(() => {
    if (!page && status === "ready" && settled && projects.length) {
      const last = getLastUsedProject()!;
      navigate({ name: "project", projectId: last.id }, { replace: true });
    }
  }, [page, status, settled, projects]);
  // None here, but on another computer: the one that is there.
  const elsewhere = useListed().find((c) => c.standing === "on" && c.projects.length > 0)?.id;
  const none = status === "ready" && projects.length === 0;
  useEffect(() => {
    if (none && elsewhere) navigate({ name: "there", computer: elsewhere }, { replace: true });
  }, [none, elsewhere]);
  if (none && elsewhere) return null;
  if (none) return isAway() ? <HereOnly what={`There is no project yet. Add one in the Promptly app on ${theComputer()}.`} /> : <Welcome />;
  if (status === "error") return <ErrorState title="Couldn't load your projects" />;
  if (page && status === "ready" && settled) return <StartPage />;
  return <EmptyState icon={<FolderOpen />} title="Loading your projects…" />;
}
