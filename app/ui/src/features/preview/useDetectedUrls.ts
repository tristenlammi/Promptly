import { useEffect, useState } from "react";
import { call, on } from "@/lib/engine";
import type { WorkspaceRef } from "@/protocol";
import { useThreadSummary } from "@/stores";
import { MAX_DETECTED, SCAN_TAIL, detectLocalUrls } from "./detect";

/** Terminals whose output is remembered for scanning at once. */
const MAX_TAILS = 20;
/** Do not ask the engine for the terminal list more often than this. */
const RELIST_EVERY_MS = 2000;

/**
 * Local addresses that dev servers started in this thread's terminals have printed (the
 * thread's own workspace and its project's folder), newest first. Looks at what the
 * terminals already printed when it starts, then at their live output. Only the tail of
 * each terminal's output is kept, and only loopback addresses are reported.
 */
export function useDetectedUrls(threadId: string | null): string[] {
  const projectId = useThreadSummary(threadId)?.project_id ?? null;
  const [urls, setUrls] = useState<string[]>([]);

  useEffect(() => {
    if (!threadId) return;
    let cancelled = false;
    const workspaces: WorkspaceRef[] = [{ kind: "thread", thread_id: threadId }];
    if (projectId) workspaces.push({ kind: "project", project_id: projectId });

    const mine = new Set<string>();
    const tails = new Map<string, string>();
    let lastList = 0;
    let listing: Promise<void> | null = null;

    const add = (found: string[]) => {
      if (cancelled || found.length === 0) return;
      setUrls((prev) => {
        const next = [...found.slice().reverse(), ...prev.filter((u) => !found.includes(u))].slice(0, MAX_DETECTED);
        return next.length === prev.length && next.every((u, i) => u === prev[i]) ? prev : next;
      });
    };

    const refreshTerminals = (): Promise<void> => {
      if (listing) return listing;
      lastList = Date.now();
      listing = Promise.all(workspaces.map((workspace) => call("terminal.list", { workspace }).catch(() => null)))
        .then((results) => {
          for (const r of results) for (const t of r?.terminals ?? []) mine.add(t.id);
        })
        .finally(() => {
          listing = null;
        });
      return listing;
    };

    void refreshTerminals().then(async () => {
      for (const id of [...mine]) {
        try {
          const { scrollback } = await call("terminal.attach", { terminal_id: id });
          if (cancelled) return;
          const tail = scrollback.slice(-SCAN_TAIL);
          tails.set(id, tail);
          add(detectLocalUrls(tail));
        } catch {
          // The terminal went away: nothing to scan.
        }
      }
    });

    const off = on("terminal.output", (d) => {
      const tail = ((tails.get(d.terminal_id) ?? "") + d.data).slice(-SCAN_TAIL);
      tails.delete(d.terminal_id);
      tails.set(d.terminal_id, tail);
      if (tails.size > MAX_TAILS) {
        const oldest = tails.keys().next().value;
        if (oldest !== undefined) tails.delete(oldest);
      }
      const scan = () => {
        if (mine.has(d.terminal_id)) add(detectLocalUrls(tails.get(d.terminal_id) ?? ""));
      };
      if (mine.has(d.terminal_id)) scan();
      else if (Date.now() - lastList >= RELIST_EVERY_MS) void refreshTerminals().then(scan);
    });

    return () => {
      cancelled = true;
      off();
    };
  }, [threadId, projectId]);

  return urls;
}
