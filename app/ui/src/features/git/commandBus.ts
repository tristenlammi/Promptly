import { useEffect, useRef } from "react";
import { showRightTab } from "@/app/layout";

/** What the palette can ask of the Git panel. */
export type GitCommand = "commit" | "commitAll" | "push" | "pull" | "fetch" | "branch" | "pullRequest";

const handlers = new Map<GitCommand, () => void>();
let pending: GitCommand | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Opens the Git tab and runs the command in the part of the panel that owns it. When the
 * tab was not showing, the command waits (a moment) for that part to mount.
 */
export function runGitCommand(cmd: GitCommand): void {
  showRightTab("git", { toggle: false });
  const handler = handlers.get(cmd);
  if (handler) {
    handler();
    return;
  }
  pending = cmd;
  clearTimeout(pendingTimer);
  pendingTimer = setTimeout(() => {
    if (pending === cmd) pending = null;
  }, 3000);
}

/** The part of the panel that owns `cmd` says what to do while it is mounted. */
export function useGitCommand(cmd: GitCommand, run: () => void): void {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    const handler = () => latest.current();
    handlers.set(cmd, handler);
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (pending === cmd) {
      pending = null;
      timer = setTimeout(handler, 0);
    }
    return () => {
      clearTimeout(timer);
      if (handlers.get(cmd) === handler) handlers.delete(cmd);
    };
  }, [cmd]);
}
