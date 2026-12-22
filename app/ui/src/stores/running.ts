import { useEffect } from "react";
import { create } from "zustand";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { RunningServer } from "@/protocol";
import type { LoadStatus } from "./types";

/** Listing takes about a second on Windows: never ask more often than this. */
export const RUNNING_POLL_MS = 8_000;

export interface RunningStore {
  /** The servers the app's agents started that are still answering. */
  servers: RunningServer[];
  status: LoadStatus;
  /** When the list was last asked for (0: never). */
  askedAt: number;
}

export const useRunningStore = create<RunningStore>(() => ({ servers: [], status: "idle", askedAt: 0 }));

let request: Promise<void> | null = null;
/** Goes up whenever an answer on its way is no longer the truth (a stop, or the stores emptied). */
let generation = 0;

// The stores are emptied between tests: an answer still on its way belongs to the engine before.
useRunningStore.subscribe((s, prev) => {
  if (s.status === "idle" && prev.status !== "idle") {
    generation++;
    request = null;
  }
});

/** Asks the engine what is running now. One request at a time. */
export function refreshRunning(): Promise<void> {
  if (request) return request;
  const mine = generation;
  useRunningStore.setState((s) => ({ askedAt: Date.now(), status: s.status === "idle" ? "loading" : s.status }));
  const p: Promise<void> = (async () => {
    try {
      const { servers } = await call("running.list", {});
      if (mine === generation) useRunningStore.setState({ servers, status: "ready" });
    } catch {
      // Not worth a message: the list stays as it was and the next look asks again.
      if (mine === generation) useRunningStore.setState((s) => ({ status: s.status === "ready" ? "ready" : "error" }));
    }
  })();
  request = p;
  void p.then(() => {
    if (request === p) request = null;
  });
  return p;
}

/**
 * Stops a server. It leaves the list at once; if the engine refuses, it comes back and this
 * throws what the engine said, in its words.
 */
export async function stopRunning(pid: number, port?: number): Promise<void> {
  const before = useRunningStore.getState().servers;
  // A folder's files that the app serves itself have no program of their own (pid 0): the port names them.
  const files = pid === 0;
  const it = (s: RunningServer) => s.pid === pid && (!files || s.port === port);
  // An answer on its way would put the server back.
  generation++;
  request = null;
  useRunningStore.setState({ servers: before.filter((s) => !it(s)) });
  try {
    await call("running.stop", files ? { pid, port } : { pid });
  } catch (e) {
    const gone = useRunningStore.getState().servers;
    const back = before.find(it);
    if (back && !gone.some(it)) useRunningStore.setState({ servers: before.filter((s) => it(s) || gone.some((g) => g.pid === s.pid && g.port === s.port)) });
    void refreshRunning();
    throw new Error(errorMessage(e), { cause: e });
  }
  void refreshRunning();
}

// ----- looking again while something shows the list -----

let consumers = 0;
let timer: ReturnType<typeof setInterval> | null = null;

const visible = () => typeof document === "undefined" || document.visibilityState === "visible";

/** Asks again unless it was asked for a moment ago. */
function refreshIfStale() {
  if (!visible()) return;
  if (Date.now() - useRunningStore.getState().askedAt < RUNNING_POLL_MS) return;
  void refreshRunning();
}

function watch() {
  consumers++;
  if (consumers === 1) {
    timer = setInterval(refreshIfStale, RUNNING_POLL_MS);
    document.addEventListener("visibilitychange", refreshIfStale);
  }
  // The first to show it asks; one that joins a moment later uses what is there.
  if (useRunningStore.getState().status === "idle") {
    if (visible()) void refreshRunning();
  } else refreshIfStale();
  return () => {
    consumers--;
    if (consumers > 0) return;
    if (timer) clearInterval(timer);
    timer = null;
    document.removeEventListener("visibilitychange", refreshIfStale);
  };
}

/**
 * What the app's agents left running. Loads when first shown, and looks again every 8 seconds
 * while something that shows it is mounted and the window is in view.
 */
export function useRunning(): { servers: RunningServer[]; status: LoadStatus; refresh: () => Promise<void>; stop: (pid: number, port?: number) => Promise<void> } {
  useEffect(() => watch(), []);
  const servers = useRunningStore((s) => s.servers);
  const status = useRunningStore((s) => s.status);
  return { servers, status, refresh: refreshRunning, stop: stopRunning };
}
