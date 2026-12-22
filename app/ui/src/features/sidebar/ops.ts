import { toast } from "@/components/ui";
import { navigate } from "@/app/router";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { copyText as copy } from "@/lib/clipboard";
import { getShell, shellError } from "@/lib/shell";
import type { Project, Thread, WorkspaceRef, WorktreeLeft } from "@/protocol";
import { archiveProject, forgetProject, getOrganising, moveToTab, removeThread, upsertThread, useProjectsStore, useSettingsStore, useThreadsStore } from "@/stores";

/** The desktop shell's folder dialog, when this page runs inside the desktop app. */
function shellPickFolder(): (() => Promise<string | null>) | null {
  const shell = getShell();
  return shell ? () => shell.pickFolder() : null;
}

/** True inside the desktop app, where the system's folder dialog exists. */
export function hasFolderDialog(): boolean {
  return shellPickFolder() !== null;
}

/** Opens the system folder dialog. `null` when cancelled or when it could not open. */
export async function pickFolder(): Promise<string | null> {
  const pick = shellPickFolder();
  if (!pick) return null;
  try {
    return await pick();
  } catch (e) {
    // The shell rejects with a plain sentence.
    toast.error("Couldn't open the folder dialog", { description: shellError(e) });
    return null;
  }
}

/** Where a project opens: its setup until that has been gone through once, then the project. */
export function openProject(project: Project): void {
  navigate(project.setup.done ? { name: "project", projectId: project.id } : { name: "project-setup", projectId: project.id });
}

/** The tab the sidebar shows, if it shows one. */
function currentTab(): string | null {
  const ui = useSettingsStore.getState().settings?.ui as { sidebar?: { tab?: unknown } } | null | undefined;
  const tab = ui?.sidebar?.tab;
  return getOrganising().tabs.find((t) => t.id === tab)?.id ?? null;
}

/**
 * Archives a project: it leaves the list, and keeps its chats, its tab and its pin for when it
 * comes back. Not while something in it runs or waits, which would go on out of sight.
 */
export function archive(project: Project): void {
  const live = Object.values(useThreadsStore.getState().byId).filter((t) => t.project_id === project.id && !t.archived);
  const busy = live.some((t) => t.status === "running");
  if (busy || live.some((t) => t.status === "needs_you")) {
    toast.error(`${project.name} can't be archived yet`, { description: busy ? "An agent is still working in it. Stop it, or let it finish, first." : "Something in it is waiting for you. Answer it or stop it first." });
    return;
  }
  void archiveProject(project.id, true);
  toast(`Archived ${project.name}`, { description: "It is at the bottom of the list, under Archived.", action: { label: "Undo", onClick: () => void archiveProject(project.id, false) } });
}

/** A project "added" this much before the call that returned it was there already. */
const ALREADY_THERE_MS = 60_000;

/**
 * Adds a folder as a project and opens it. A folder that is a project already is not set up a
 * second time: its Main chat opens, with a word saying so. Throws the engine's sentence on failure.
 */
export async function addProject(path: string): Promise<Project> {
  const known = new Set(useProjectsStore.getState().projects.map((p) => p.id));
  const asked = Date.now();
  const project = await call("projects.add", { path: path.trim(), name: null });
  const existed = known.has(project.id) || project.created_at < asked - ALREADY_THERE_MS;
  if (!existed) {
    // Added while one tab is showing, it belongs there.
    const tab = currentTab();
    if (tab) await moveToTab([project.id], tab);
    openProject(project);
    return project;
  }
  // Main if it is known here; else the project, which goes on to Main (or to its setup, if that was never gone through).
  const mainId = project.setup.main_thread;
  const main = mainId ? useThreadsStore.getState().byId[mainId] : undefined;
  navigate(main ? { name: "thread", threadId: main.id } : { name: "project", projectId: project.id });
  if (getOrganising().archived[project.id]) {
    void archiveProject(project.id, false);
    toast("That folder was an archived project. It is back in the list.");
  } else toast(project.setup.done ? "That folder is already a project. Opened its Main chat." : "That folder is already a project.");
  return project;
}

export async function updateThread(
  threadId: string,
  patch: { title?: string; archived?: boolean; unread?: boolean },
  failure: string,
): Promise<boolean> {
  try {
    upsertThread(await call("threads.update", { thread_id: threadId, ...patch }));
    return true;
  } catch (e) {
    toast.error(failure, { description: errorMessage(e) });
    return false;
  }
}

export async function renameProject(projectId: string, name: string): Promise<boolean> {
  try {
    await call("projects.update", { project_id: projectId, name });
    return true;
  } catch (e) {
    toast.error("Couldn't rename the project", { description: errorMessage(e) });
    return false;
  }
}

export async function deleteThread(thread: Thread, removeWorktree: boolean, force: boolean): Promise<void> {
  await call("threads.delete", { thread_id: thread.id, remove_worktree: removeWorktree, force });
  removeThread(thread.id);
}

/**
 * Forgets a project and its threads here. The folder is never touched. Worktree folders of its
 * threads stay on disk unless `removeWorktrees` asks for them to go (each only if it holds no
 * uncommitted work). Returns the worktrees still on disk, with why when removal was asked for.
 * The project itself is gone after this call, so what is left cannot be removed by a second call.
 */
export async function removeProject(projectId: string, removeWorktrees = false): Promise<WorktreeLeft[]> {
  const result = await call("projects.remove", removeWorktrees ? { project_id: projectId, remove_worktrees: true } : { project_id: projectId });
  for (const t of Object.values(useThreadsStore.getState().byId)) {
    if (t.project_id === projectId) removeThread(t.id);
  }
  forgetProject(projectId);
  return result.worktrees_left ?? [];
}

/** Copies a path or the like and says what was copied. */
export function copyText(text: string, what: string): Promise<boolean> {
  return copy(text, `Copied the ${what}`);
}

export async function openWorkspace(workspace: WorkspaceRef, how: "file_manager" | "editor"): Promise<void> {
  try {
    const editor = useSettingsStore.getState().settings?.editor ?? null;
    await call("files.open", { workspace, path: "", with: how, editor });
  } catch (e) {
    toast.error(how === "editor" ? "Couldn't open the editor" : "Couldn't open the folder", { description: errorMessage(e) });
  }
}

/**
 * Puts a project's Main chat aside and opens a new one: for when the conversation has grown
 * long or gone stale. The old one is archived under a name that says until when it ran;
 * the map, the decisions and the preferences belong to the project, so the new one has them.
 */
export async function freshMain(project: Project, main: Thread): Promise<void> {
  try {
    const until = new Date().toLocaleDateString(undefined, { day: "numeric", month: "short" });
    upsertThread(await call("threads.update", { thread_id: main.id, title: `Main, until ${until}`, archived: true }));
    const next = await call("projects.main", { project_id: project.id });
    upsertThread(next);
    navigate({ name: "thread", threadId: next.id });
    toast("Started a fresh main chat. The old one is under Archived.");
  } catch (e) {
    toast.error("Couldn't start a fresh main chat", { description: errorMessage(e) });
  }
}
