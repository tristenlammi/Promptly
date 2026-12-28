import { useEffect } from "react";
import { create } from "zustand";
import { isAway } from "@/lib/away";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Plugin, PluginOffer } from "@/protocol";
import type { LoadStatus } from "./types";

/** The connectors every agent gets, and those the app can set up. */
export interface PluginsStore {
  plugins: Plugin[];
  offers: PluginOffer[];
  status: LoadStatus;
  error: string | null;
}

export const usePluginsStore = create<PluginsStore>(() => ({ plugins: [], offers: [], status: "idle", error: null }));

/** Reads them. Never throws: the error is kept in the store. */
export async function loadPlugins(): Promise<void> {
  if (usePluginsStore.getState().status === "idle") usePluginsStore.setState({ status: "loading" });
  try {
    usePluginsStore.setState({ ...(await call("plugins.list", {})), status: "ready", error: null });
  } catch (e) {
    usePluginsStore.setState({ status: "error", error: errorMessage(e) });
  }
}

/** After the connection came back: only if they were asked for before. */
export async function reloadPlugins(): Promise<void> {
  if (usePluginsStore.getState().status !== "idle") await loadPlugins();
}

/** The plugins, read the first time they are asked for and kept up by `plugins.changed`. */
export function usePlugins(): PluginsStore {
  const all = usePluginsStore();
  useEffect(() => {
    if (all.status === "idle" && !isAway()) void loadPlugins();
  }, [all.status]);
  return all;
}

/** Whether a project's agents have it: `projects` are the exceptions to `everywhere`. */
export const inProject = (p: Plugin, projectId: string): boolean => p.everywhere !== p.projects.includes(projectId);

/** `projects` after one of them is turned on or off. */
export const withProject = (p: Plugin, projectId: string, on: boolean): string[] => {
  const rest = p.projects.filter((x) => x !== projectId);
  return on === p.everywhere ? rest : [...rest, projectId];
};
