import { create } from "zustand";
import { currentProjectForNewThread, useSecondChatStore } from "@/app/actions";
import { ConfirmDialog } from "@/components/ui";
import { navigate } from "@/app/router";
import { registerCommand } from "@/lib/commands";
import { useProjects } from "@/stores";
import { NewThreadDialog } from "./NewThreadDialog";
import { ProjectSettingsDialog } from "./ProjectDialogs";

/** The project whose settings dialog is open, if any. */
const useProjectSettingsStore = create<{ projectId: string | null }>(() => ({ projectId: null }));

export function openProjectSettings(projectId: string): void {
  useProjectSettingsStore.setState({ projectId });
}

/** "Open project settings" for the rest of the app (the terminal's "Edit scripts…"). */
registerCommand({
  id: "project.settings",
  title: "Project settings…",
  group: "Projects",
  unlisted: true,
  run: (args) => {
    if (args) openProjectSettings(args.projectId);
  },
});

registerCommand({
  id: "project.setup",
  title: "Project setup: orchestrator, team and limits",
  group: "Projects",
  run: (args) => {
    const projectId = args?.projectId ?? currentProjectForNewThread();
    if (projectId) navigate({ name: "project-setup", projectId });
  },
});

/** Asked before a second top-level chat is made in a project that has a Main chat (see `confirmSecondChat`). */
function SecondChatDialog() {
  const ask = useSecondChatStore((s) => s.ask);
  if (!ask) return null;
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => {
        if (!o) ask.answer("cancel");
      }}
      title="This project already has a main chat"
      description={`Work is meant to go through ${ask.projectName}'s Main chat, which hands it to helpers in their own worktrees. A second chat working in the same folder can conflict with it: two agents changing the same files at once.`}
      confirmLabel="Open Main"
      onConfirm={() => ask.answer("open-main")}
      secondary={{ label: "Create anyway", onSelect: () => ask.answer("create") }}
    />
  );
}

/**
 * The sidebar's dialogs that other parts of the app open through commands (`thread.new`,
 * `project.settings`). The frame mounts this once, so they work with the sidebar hidden.
 */
export function AppDialogs() {
  const projectId = useProjectSettingsStore((s) => s.projectId);
  const { projects } = useProjects();
  const project = projectId ? projects.find((p) => p.id === projectId) : undefined;
  return (
    <>
      <NewThreadDialog />
      <SecondChatDialog />
      {project ? <ProjectSettingsDialog project={project} onClose={() => useProjectSettingsStore.setState({ projectId: null })} /> : null}
    </>
  );
}
