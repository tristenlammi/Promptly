import { create } from "zustand";
import { currentProjectForNewThread, useSecondChatStore } from "@/app/actions";
import { ConfirmDialog } from "@/components/ui";
import { navigate } from "@/app/router";
import { registerCommand } from "@/lib/commands";
import { isAway } from "@/lib/away";
import { useRegisterCommands } from "@/lib/commands";
import { useShortcut } from "@/lib/keys";
import { useProjects } from "@/stores";
import { startAddProject, useAddingStore } from "./adding";
import { NewThreadDialog } from "./NewThreadDialog";
import { AddProjectDialog, ProjectSettingsDialog } from "./ProjectDialogs";
import { SIDEBAR_ACTIONS } from "./shortcuts";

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
 * The dialogs that more than one part of the app opens (`thread.new`, `project.settings`,
 * "Add project"). The frame mounts this once, so they work with the sidebar hidden.
 */
export function AppDialogs() {
  const projectId = useProjectSettingsStore((s) => s.projectId);
  const { projects } = useProjects();
  const adding = useAddingStore((s) => s.open);
  useShortcut(SIDEBAR_ACTIONS.addProject, () => (isAway() ? false : void startAddProject()));
  useRegisterCommands(isAway() ? [] : [{ id: "sidebar.addProject", title: "Add a project…", group: "Projects", keywords: ["folder", "open"], run: () => void startAddProject() }], []);
  const project = projectId ? projects.find((p) => p.id === projectId) : undefined;
  return (
    <>
      <NewThreadDialog />
      <SecondChatDialog />
      {adding ? <AddProjectDialog onClose={() => useAddingStore.setState({ open: false })} /> : null}
      {project ? <ProjectSettingsDialog project={project} onClose={() => useProjectSettingsStore.setState({ projectId: null })} /> : null}
    </>
  );
}
