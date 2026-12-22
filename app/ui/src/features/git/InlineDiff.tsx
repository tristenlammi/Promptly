import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DiffView, IconButton, SkeletonText } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { WorkspaceRef } from "@/protocol";
import { useConnectionStore, workspaceKey } from "@/stores";
import type { Group } from "./lib";

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; patch: string | null; binary: boolean };

/**
 * One file's diff, under its row. `sig` changes when git's numbers for the file change, so
 * the diff follows `git.changed` without flashing.
 */
export function InlineDiff({
  workspace,
  path,
  group,
  sig,
  onClose,
}: {
  workspace: WorkspaceRef;
  path: string;
  group: Group;
  sig: string;
  onClose: () => void;
}) {
  const [state, setState] = useState<State>({ status: "loading" });
  const connection = useConnectionStore((s) => s.state.status);
  const ws = useRef(workspace);
  ws.current = workspace;
  const key = workspaceKey(workspace);

  useEffect(() => {
    let cancelled = false;
    call("git.diff", { workspace: ws.current, against: { kind: group === "staged" ? "staged" : "unstaged" }, path, summary_only: false })
      .then((r) => {
        if (cancelled) return;
        const f = r.files.find((x) => x.path === path) ?? r.files[0];
        setState({ status: "ready", patch: f?.patch ?? null, binary: !!f?.binary });
      })
      .catch((e) => {
        if (!cancelled) setState({ status: "error", message: errorMessage(e) });
      });
    return () => {
      cancelled = true;
    };
    // `key` stands for the workspace.
  }, [key, path, group, sig, connection]);

  return (
    <div className="border-y border-border-subtle bg-subtle" aria-label={`Diff of ${path}`} role="group">
      <div className="flex items-center justify-between px-2 pt-1 text-2xs text-fg-subtle">
        <span>{group === "staged" ? "Staged changes" : "Changes not staged"}</span>
        <IconButton size="xs" label="Close diff" icon={<X />} onClick={onClose} />
      </div>
      <div className="p-1">
        {state.status === "loading" ? <SkeletonText lines={3} className="p-2" /> : null}
        {state.status === "error" ? <p role="alert" className="p-2 text-xs text-danger-text">{state.message}</p> : null}
        {state.status === "ready" && state.patch ? <DiffView patch={state.patch} path={path} maxHeight="22rem" /> : null}
        {state.status === "ready" && !state.patch ? (
          <p className="p-2 text-xs text-fg-subtle">
            {state.binary ? "This is a binary file, so there is no text to compare." : "Nothing to show, or the change is too large to display here."}
          </p>
        ) : null}
      </div>
    </div>
  );
}
