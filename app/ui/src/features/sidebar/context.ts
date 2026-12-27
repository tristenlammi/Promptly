import { createContext, useContext } from "react";
import type { Project, Thread } from "@/protocol";
import type { Organising } from "@/stores";

/** What the rows need from the sidebar that owns them: state to draw, and what to do. */
export interface SidebarActions {
  /** Time for "5m ago", refreshed every half minute. */
  now: number;
  currentThreadId: string | null;
  currentProjectId: string | null;
  /** The thread id or project id being renamed in place, if any. */
  renamingId: string | null;
  setRenamingId: (id: string | null) => void;
  toggleProject: (projectId: string, expanded: boolean) => void;
  newThread: (projectId: string) => void;
  deleteThread: (t: Thread) => void;
  removeProject: (p: Project) => void;
  projectSettings: (p: Project) => void;
  /** The tabs, and which projects are pinned and archived. */
  organising: Organising;
  /** Set for the rows of another computer's projects: which one. They are worked on in its own
   *  page, and what the menus do is done there. */
  there: string | null;
  /** Asks for a new tab's name, to put this project in it. */
  newTab: (p: Project) => void;
}

export const SidebarContext = createContext<SidebarActions | null>(null);

export function useSidebar(): SidebarActions {
  const v = useContext(SidebarContext);
  if (!v) throw new Error("Sidebar rows must be inside the Sidebar.");
  return v;
}
