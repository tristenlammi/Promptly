import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "@/components/ui";
import { isEngineError } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { GitStatus, WorkspaceRef } from "@/protocol";

/** Push, pull, fetch, commit hooks and pull requests may take up to two minutes. */
export const LONG_CALL = { timeoutMs: 150_000 } as const;

export type Outcome<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

export interface GitCtx {
  workspace: WorkspaceRef;
  git: GitStatus;
  /** The action in progress ("push", "stage", ...), or null. Only one runs at a time. */
  running: string | null;
  /** Runs one action: marks it running, blocks the others, never throws. */
  run: <T>(key: string, fn: () => Promise<T>) => Promise<Outcome<T>>;
  /** Like `run`, and toasts a failure with `title`. Resolves to the value, or undefined. */
  runToast: <T>(key: string, title: string, fn: () => Promise<T>) => Promise<T | undefined>;
}

const Ctx = createContext<GitCtx | null>(null);

export function GitProvider({ workspace, git, children }: { workspace: WorkspaceRef; git: GitStatus; children: ReactNode }) {
  const [running, setRunning] = useState<string | null>(null);
  const lock = useRef(false);

  const run = useCallback(async <T,>(key: string, fn: () => Promise<T>): Promise<Outcome<T>> => {
    if (lock.current) return { ok: false, code: "busy", message: "Another git action is still running." };
    lock.current = true;
    setRunning(key);
    try {
      return { ok: true, value: await fn() };
    } catch (e) {
      return { ok: false, code: isEngineError(e) ? e.code : "error", message: errorMessage(e) };
    } finally {
      lock.current = false;
      setRunning(null);
    }
  }, []);

  const runToast = useCallback(
    async <T,>(key: string, title: string, fn: () => Promise<T>): Promise<T | undefined> => {
      const out = await run(key, fn);
      if (out.ok) return out.value;
      if (out.code !== "busy") toast.error(title, { description: out.message });
      return undefined;
    },
    [run],
  );

  const value = useMemo(() => ({ workspace, git, running, run, runToast }), [workspace, git, running, run, runToast]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useGit(): GitCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useGit outside the Git panel");
  return v;
}
