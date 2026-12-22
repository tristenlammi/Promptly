import { useEffect } from "react";
import { create } from "zustand";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Project } from "@/protocol";
import type { LoadStatus } from "./types";

export interface ProjectsStore {
  /** In the engine's order. */
  projects: Project[];
  status: LoadStatus;
  error: string | null;
}

export const useProjectsStore = create<ProjectsStore>(() => ({ projects: [], status: "idle", error: null }));

export async function loadProjects(): Promise<void> {
  if (useProjectsStore.getState().status === "idle") useProjectsStore.setState({ status: "loading" });
  try {
    const { projects } = await call("projects.list", {});
    useProjectsStore.setState({ projects, status: "ready", error: null });
  } catch (e) {
    useProjectsStore.setState({ status: "error", error: errorMessage(e) });
  }
}

/** Every project (loads them the first time). The list follows `projects.changed`. */
export function useProjects(): ProjectsStore {
  const status = useProjectsStore((s) => s.status);
  useEffect(() => {
    if (status === "idle") void loadProjects();
  }, [status]);
  return useProjectsStore();
}

export function useProject(id: string | null | undefined): Project | undefined {
  return useProjectsStore((s) => (id ? s.projects.find((p) => p.id === id) : undefined));
}
