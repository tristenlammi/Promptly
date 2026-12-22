import { useCallback, useEffect, useRef, useState } from "react";
import { call, isEngineError } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { useIsOnline } from "@/stores";
import type { FilesReadResult, WorkspaceRef } from "@/protocol";
import { useFilesChanged } from "../live";

export type DocState =
  | { status: "loading" }
  | { status: "ready"; file: FilesReadResult }
  | { status: "error"; message: string; gone: boolean };

export interface FileDoc {
  doc: DocState;
  /** The file was shown and has since disappeared from disk; the last content is still held. */
  goneFromDisk: boolean;
  reload: () => void;
  /** After a save: show this text at once, before the engine's `files.changed` confirms it. */
  setText: (text: string) => void;
}

/**
 * One file as the engine has it: read when opened, read again when `files.changed` names it
 * (or says "many"), and when the connection returns. A re-read keeps showing the old content
 * until the new arrives, so nothing flashes.
 */
export function useFileDoc(workspace: WorkspaceRef, path: string): FileDoc {
  const [doc, setDoc] = useState<DocState>({ status: "loading" });
  const [goneFromDisk, setGone] = useState(false);
  const seq = useRef(0);
  const online = useIsOnline();
  const wsRef = useRef(workspace);
  wsRef.current = workspace;

  const reload = useCallback(() => {
    const n = ++seq.current;
    call("files.read", { workspace: wsRef.current, path }).then(
      (file) => {
        if (seq.current !== n) return;
        setDoc({ status: "ready", file });
        setGone(false);
      },
      (e: unknown) => {
        if (seq.current !== n) return;
        const gone = isEngineError(e) && e.code === "not_found";
        setDoc((prev) => {
          if (prev.status === "ready") return prev;
          return { status: "error", message: errorMessage(e), gone };
        });
        setGone(gone);
      },
    );
  }, [path]);

  useEffect(() => {
    if (online) reload();
  }, [online, reload]);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useFilesChanged(workspace, (paths) => {
    if (paths.length > 0 && !paths.includes(path)) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(reload, 80);
  });
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const setText = useCallback((text: string) => {
    setDoc((prev) => (prev.status === "ready" ? { status: "ready", file: { ...prev.file, text } } : prev));
  }, []);

  return { doc, goneFromDisk, reload, setText };
}
