import { useMemo } from "react";
import { useGitStatus } from "@/stores";
import type { GitFile, WorkspaceRef } from "@/protocol";
import { ancestorsOf } from "../paths";

export type GitMark = "modified" | "added" | "untracked" | "deleted" | "conflicted";

export interface GitMarks {
  files: Map<string, GitMark>;
  /** Folders with a marked file somewhere inside. */
  dirs: Set<string>;
}

const NONE: GitMarks = { files: new Map(), dirs: new Set() };

function markOf(f: GitFile): GitMark {
  if (f.conflicted) return "conflicted";
  if (f.untracked) return "untracked";
  const kind = f.unstaged ?? f.staged;
  if (kind === "added") return "added";
  if (kind === "deleted") return "deleted";
  return "modified";
}

/** The git state of each file, when the git store has it for this workspace (nothing otherwise). */
export function useGitMarks(workspace: WorkspaceRef): GitMarks {
  const entry = useGitStatus(workspace);
  const files = entry?.git?.files;
  return useMemo(() => {
    if (!files || files.length === 0) return NONE;
    const marks: GitMarks = { files: new Map(), dirs: new Set() };
    for (const f of files) {
      marks.files.set(f.path, markOf(f));
      for (const a of ancestorsOf(f.path)) marks.dirs.add(a);
    }
    return marks;
  }, [files]);
}

export const MARK_STYLE: Record<GitMark, { text: string; letter: string; label: string }> = {
  modified: { text: "text-warning-text", letter: "M", label: "modified" },
  added: { text: "text-success-text", letter: "A", label: "added" },
  untracked: { text: "text-success-text", letter: "U", label: "untracked" },
  deleted: { text: "text-danger-text", letter: "D", label: "deleted" },
  conflicted: { text: "text-danger-text", letter: "!", label: "in conflict" },
};
