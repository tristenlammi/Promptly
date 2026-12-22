import type { WorkspaceRef } from "@/protocol";

/**
 * The arguments of the commands other parts of the app run with something to act on. One
 * place, so `runCommand("files.openFile", {...})` is checked where it is called and the
 * feature that registers the command gets the same type.
 *
 * A command not listed here takes no arguments.
 */
export interface CommandArgsMap {
  /** Opens the Files panel on a file, at a line if given. `path` is relative to the
   *  workspace, with forward slashes. Without arguments the palette asks which file. */
  "files.openFile": { workspace: WorkspaceRef; path: string; line?: number };
  /** Opens the Changes panel on one turn of a thread. */
  "changes.showTurn": { threadId: string; turnId: string };
  /** Runs a line in a new terminal tab (the drawer opens). Without a workspace: the one in
   *  view. Without arguments the palette asks for the line. */
  "terminal.run": { workspace?: WorkspaceRef | null; command: string; title?: string };
  /** Opens a project's settings (defaults, setup command, scripts). */
  "project.settings": { projectId: string };
  /** Opens the New thread dialog (message box focused: Enter makes it with the defaults), on
   *  a project if given, else the one in view. */
  "thread.new": { projectId?: string | null } | undefined;
}

export type CommandId = keyof CommandArgsMap;
export type ArgsOf<K extends string> = K extends CommandId ? CommandArgsMap[K] : undefined;
