import { useEffect, useRef } from "react";
import { call, on } from "@/lib/engine";
import { useIsOnline } from "@/stores";
import { workspaceKey } from "@/stores/git";
import type { WorkspaceRef } from "@/protocol";

/**
 * Asks the engine for `files.changed` while the panel shows a workspace. Watching is
 * reference-counted in the engine, so every successful `files.watch` is matched by exactly
 * one `files.unwatch`: when the workspace changes, when the panel unmounts, and when the
 * connection drops (the unwatch then fails harmlessly, and the new connection watches again).
 * A watch that was refused is not unwatched; an unmount before the watch was answered
 * unwatches once it has been.
 */
export function useWatch(workspace: WorkspaceRef | null): void {
  const key = workspace ? workspaceKey(workspace) : null;
  const online = useIsOnline();
  const ref = useRef(workspace);
  ref.current = workspace;
  useEffect(() => {
    const ws = ref.current;
    if (!ws || !online) return;
    const started = call("files.watch", { workspace: ws }).then(
      () => true,
      () => false,
    );
    return () => {
      void started.then((ok) => {
        if (!ok) return;
        try {
          call("files.unwatch", { workspace: ws }).catch(() => {});
        } catch {
          // No engine any more: nothing is left to tell.
        }
      });
    };
  }, [key, online]);
}

/** Calls `handler(paths)` for each `files.changed` of this workspace; `[]` means "look at everything". */
export function useFilesChanged(workspace: WorkspaceRef | null, handler: (paths: string[]) => void): void {
  const key = workspace ? workspaceKey(workspace) : null;
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    if (!key) return;
    return on("files.changed", (d) => {
      if (workspaceKey(d.workspace) === key) ref.current(d.paths);
    });
  }, [key]);
}
