import { Archive, ArchiveRestore, Check, CircleDot, MessageSquarePlus, Copy, ExternalLink, Folder, FolderOpen, GitFork, Pencil, Pin, PinOff, Plus, Settings2, SquareStack, Trash2, Users } from "lucide-react";
import { navigate } from "@/app/router";
import type { MenuEntry } from "@/components/ui";
import { isAway } from "@/lib/away";
import type { Project, Thread } from "@/protocol";
import type { SidebarActions } from "./context";
import { forkThread } from "@/features/fork";
import { moveToTab, archiveProject, pinProject, useThreadsStore } from "@/stores";
import { archive, copyText, freshMain, openWorkspace, updateThread } from "./ops";

/** Whether an agent is in the middle of something here. A question it left open does not count: the list marks that too. */
const busy = (t: Thread) => ["running", "needs_you"].includes(useThreadsStore.getState().byId[t.id]?.status ?? t.status);

/** Entries that only do something at the computer: left out on another device. */
const here = (...entries: MenuEntry[]): MenuEntry[] => (isAway() ? [] : entries);

/** The actions on a thread: the same list in its context menu and its "more" button. */
export function threadMenu(t: Thread, a: SidebarActions): MenuEntry[] {
  const ws = { kind: "thread", thread_id: t.id } as const;
  return [
    { label: "Rename", icon: <Pencil />, chord: "f2", onSelect: () => a.setRenamingId(t.id) },
    t.unread
      ? { label: "Mark as read", icon: <CircleDot />, onSelect: () => void updateThread(t.id, { unread: false }, "Couldn't mark it as read") }
      : { label: "Mark as unread", icon: <CircleDot />, onSelect: () => void updateThread(t.id, { unread: true }, "Couldn't mark it as unread") },
    t.archived
      ? { label: "Unarchive", icon: <ArchiveRestore />, onSelect: () => void updateThread(t.id, { archived: false }, "Couldn't unarchive the thread") }
      : { label: "Archive", icon: <Archive />, onSelect: () => void updateThread(t.id, { archived: true }, "Couldn't archive the thread") },
    { label: "Fork", icon: <GitFork />, onSelect: () => void forkThread(t.id) },
    {},
    { label: "Copy workspace path", icon: <Copy />, onSelect: () => void copyText(t.workspace.path, "path") },
    ...here(
      { label: "Open workspace in the file manager", icon: <FolderOpen />, onSelect: () => void openWorkspace(ws, "file_manager") },
      { label: "Open workspace in the editor", icon: <ExternalLink />, onSelect: () => void openWorkspace(ws, "editor") },
    ),
    {},
    { label: "Delete…", icon: <Trash2 />, danger: true, onSelect: () => a.deleteThread(t) },
  ];
}

/** The actions on a project. Its row is its Main chat too: `main` (when known) can be marked read or unread from here. */
export function projectMenu(p: Project, a: SidebarActions, main: Thread | null = null): MenuEntry[] {
  const ws = { kind: "project", project_id: p.id } as const;
  const read: MenuEntry[] = main
    ? [
        main.unread
          ? { label: "Mark as read", icon: <CircleDot />, onSelect: () => void updateThread(main.id, { unread: false }, "Couldn't mark it as read") }
          : { label: "Mark as unread", icon: <CircleDot />, onSelect: () => void updateThread(main.id, { unread: true }, "Couldn't mark it as unread") },
        { label: "Start a fresh main chat", icon: <MessageSquarePlus />, disabled: busy(main), onSelect: () => void freshMain(p, main) },
      ]
    : [];
  const { tabs, tabOf, pinned, archived } = a.organising;
  const tab = tabOf[p.id];
  const chosen = (on: boolean) => <Check className={on ? "" : "invisible"} />;
  const place: MenuEntry[] = [
    p.id in pinned
      ? { label: "Unpin", icon: <PinOff />, onSelect: () => void pinProject(p.id, false) }
      : { label: "Pin to the top", icon: <Pin />, onSelect: () => void pinProject(p.id, true) },
    {
      label: "Move to tab",
      icon: <SquareStack />,
      items: [
        ...tabs.map((t) => ({ label: t.name, icon: chosen(tab === t.id), onSelect: () => void moveToTab([p.id], t.id) })),
        ...(tabs.length > 0 ? [{ label: "No tab", icon: chosen(!tab), onSelect: () => void moveToTab([p.id], null) }, {}] : []),
        { label: "New tab…", icon: <Plus />, onSelect: () => a.newTab(p) },
      ],
    },
    p.id in archived
      ? { label: "Bring back from the archive", icon: <ArchiveRestore />, onSelect: () => void archiveProject(p.id, false) }
      : { label: "Archive project", icon: <Archive />, onSelect: () => archive(p) },
  ];
  return [
    { label: "New thread…", icon: <Plus />, onSelect: () => a.newThread(p.id) },
    ...read,
    {},
    ...place,
    ...here(
      {},
      { label: "Rename", icon: <Pencil />, onSelect: () => a.setRenamingId(p.id) },
      { label: "Orchestrator, team and limits…", icon: <Users />, onSelect: () => navigate({ name: "project-setup", projectId: p.id }) },
      { label: "Project settings…", icon: <Settings2 />, onSelect: () => a.projectSettings(p) },
    ),
    {},
    { label: "Copy folder path", icon: <Copy />, onSelect: () => void copyText(p.path, "path") },
    ...here(
      { label: "Open folder in the file manager", icon: <FolderOpen />, disabled: !p.exists, onSelect: () => void openWorkspace(ws, "file_manager") },
      { label: "Open folder in the editor", icon: <Folder />, disabled: !p.exists, onSelect: () => void openWorkspace(ws, "editor") },
      {},
      { label: "Remove from the app…", icon: <Trash2 />, danger: true, onSelect: () => a.removeProject(p) },
    ),
  ];
}
