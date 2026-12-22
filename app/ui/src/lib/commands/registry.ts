import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { WorkspaceRef } from "@/protocol";
import { setShortcutFallback } from "@/lib/keys/registry";
import type { ArgsOf, CommandArgsMap, CommandId } from "./args";

/**
 * Commands: everything the palette can do, and the one way one part of the app asks another
 * to do something ("open this file at this line", "show this turn's changes"). A feature
 * registers its own while it is mounted ({@link useRegisterCommands}) or for the life of the
 * app ({@link registerCommand}); anyone runs one with {@link runCommand}.
 */
export interface Command<A = unknown> {
  /** Unique: "area.verb", e.g. "git.commit". */
  id: string;
  title: string;
  /** Heading it is listed under ("Thread", "View", "Git", "Go to"). */
  group?: string;
  /** Extra words the palette matches. */
  keywords?: string[];
  /** An action id from lib/keys: its chord is shown, and pressing it runs this command when no
   *  component handles the action itself. */
  shortcut?: string;
  icon?: ReactNode;
  /** Hidden (and not runnable) when this says false. */
  when?: () => boolean;
  /** Runnable, but not listed in the palette: for commands that only make sense with arguments. */
  unlisted?: boolean;
  /** Shown but not runnable while this gives a reason (a sentence the palette shows). */
  disabledReason?: () => string | null;
  /** What the command asks for when run with no arguments (from the palette): the palette
   *  asks in a second step and runs it with what {@link CommandArgument.toArgs} makes. */
  argument?: CommandArgument<A>;
  /** `args` is undefined when run plainly (a chord, the palette without an argument). */
  run: (args?: A) => void | Promise<void>;
}

/** A command's argument, asked for by the palette. */
export interface CommandArgument<A> {
  /** "file": the palette lists the workspace's files to pick from. "text": a line of text. */
  kind: "file" | "text";
  /** The question, as the box's placeholder: "Command to run". */
  prompt: string;
  /** Builds the arguments from the answer (the file's path, or the text). Null when the
   *  answer is not enough (the palette stays open). */
  toArgs: (answer: string, ctx: { workspace: WorkspaceRef | null }) => A | null;
}

/** A command as registered: the argument type is the registry's business, not the list's. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyCommand = Command<any>;

const commands = new Map<string, AnyCommand>();
let snapshot: AnyCommand[] = [];
const listeners = new Set<() => void>();

function changed() {
  snapshot = [...commands.values()];
  for (const l of listeners) l();
}

/** Adds (or replaces) a command. Returns the function that removes it. A command listed in
 *  `CommandArgsMap` gets its arguments' type from there. */
export function registerCommand<K extends CommandId>(cmd: Command<CommandArgsMap[K]> & { id: K }): () => void;
export function registerCommand(cmd: AnyCommand): () => void;
export function registerCommand(cmd: AnyCommand): () => void {
  commands.set(cmd.id, cmd);
  changed();
  return () => {
    if (commands.get(cmd.id) === cmd) {
      commands.delete(cmd.id);
      changed();
    }
  };
}

const visible = (c: AnyCommand) => !c.when || c.when();

const listed = (c: AnyCommand) => visible(c) && !c.unlisted;

/** What the palette lists: visible and not `unlisted`. */
export function getCommands(): AnyCommand[] {
  return snapshot.filter(listed);
}

/** The command with this id, if registered and not hidden. */
export function getCommand(id: string): AnyCommand | undefined {
  const c = commands.get(id);
  return c && visible(c) ? c : undefined;
}

/** Why the command can't run now, or null when it can (or does not exist). */
export function commandDisabledReason(id: string): string | null {
  return getCommand(id)?.disabledReason?.() ?? null;
}

/**
 * Runs a command. True when it ran; false when it is not registered, hidden, or disabled.
 * Commands listed in `CommandArgsMap` take their arguments typed.
 */
export function runCommand<K extends CommandId>(id: K, ...args: undefined extends ArgsOf<K> ? [ArgsOf<K>?] : [ArgsOf<K>]): boolean;
export function runCommand(id: string): boolean;
export function runCommand(id: string, args?: unknown): boolean {
  const c = getCommand(id);
  if (!c || c.disabledReason?.()) return false;
  void c.run(args);
  return true;
}

/** True while a command with this id is registered and not hidden (re-renders on change). */
export function useCommandAvailable(id: string): boolean {
  const all = useSyncExternalStore(subscribe, () => snapshot);
  return all.some((c) => c.id === id && visible(c));
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** Every command the palette lists now (re-renders when the list changes). */
export function useCommands(): AnyCommand[] {
  const all = useSyncExternalStore(subscribe, () => snapshot);
  return all.filter(listed);
}

/**
 * Registers commands while the component is mounted. `cmds` may change every render; they
 * are re-registered when `deps` change (like useEffect).
 */
export function useRegisterCommands(cmds: AnyCommand[], deps: unknown[]): void {
  const ref = useRef(cmds);
  ref.current = cmds;
  useEffect(() => {
    const offs = ref.current.map((c) => registerCommand(c));
    return () => offs.forEach((off) => off());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

setShortcutFallback((actionId) => {
  for (const c of commands.values()) {
    if (c.shortcut === actionId && visible(c) && !c.disabledReason?.()) {
      void c.run();
      return true;
    }
  }
  return false;
});
