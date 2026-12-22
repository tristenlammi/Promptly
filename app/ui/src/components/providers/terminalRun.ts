import { useMemo } from "react";
import { useCurrentProjectId } from "@/app/context";
import { runCommand, useCommandAvailable, type CommandArgsMap } from "@/lib/commands";
import type { WorkspaceRef } from "@/protocol";
import { lastUsedProject, useOrganising, useProjects } from "@/stores";

/** The command the terminal feature registers: runs a line in the app's terminal. */
export const TERMINAL_RUN = "terminal.run";

/** True while the terminal's `terminal.run` command is registered. */
export function useTerminalRunAvailable(): boolean {
  return useCommandAvailable(TERMINAL_RUN);
}

/**
 * The folder to run in: the project in view, else the project used last (settings and the
 * welcome screen are not inside a project). Null when there is no project at all.
 */
export function useRunWorkspace(): WorkspaceRef | null {
  const current = useCurrentProjectId();
  const { projects } = useProjects();
  const { archived } = useOrganising();
  return useMemo<WorkspaceRef | null>(() => {
    if (current) return { kind: "project", project_id: current };
    const last = lastUsedProject(projects, archived);
    return last ? { kind: "project", project_id: last.id } : null;
  }, [current, projects, archived]);
}

/** Runs `command` in the terminal drawer. False when the terminal can't (the caller falls back to copying). */
export function runInTerminal(args: CommandArgsMap["terminal.run"]): boolean {
  return runCommand("terminal.run", args);
}
