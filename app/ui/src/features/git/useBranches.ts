import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "@/lib/engine";
import type { GitBranchesResult, GitStatus, WorkspaceRef } from "@/protocol";
import { useConnectionStore, workspaceKey } from "@/stores";

/** The repository's branches, reloaded when the branch or HEAD moves and after a reconnect. */
export function useBranches(workspace: WorkspaceRef, git: GitStatus) {
  const [data, setData] = useState<GitBranchesResult | null>(null);
  const connection = useConnectionStore((s) => s.state.status);
  const ws = useRef(workspace);
  ws.current = workspace;
  const key = workspaceKey(workspace);

  const reload = useCallback(async () => {
    try {
      setData(await call("git.branches", { workspace: ws.current }));
    } catch {
      // The picker shows what it had; the header already says if git is unusable.
    }
  }, []);

  useEffect(() => {
    void reload();
    // `key` stands for the workspace.
  }, [reload, key, git.branch, git.head, connection]);

  return { data, reload };
}
