import { create } from "zustand";
import type { ConnectionState } from "@/lib/engine/types";

/** The engine connection as the UI sees it. Fed by `sync.ts`. */
export interface ConnectionStore {
  state: ConnectionState;
  /** It has been open at least once (so "closed" means lost, not "not yet"). */
  everOpened: boolean;
  /** The stores are fetching again after a reconnect. */
  resyncing: boolean;
}

export const useConnectionStore = create<ConnectionStore>(() => ({
  state: { status: "connecting", attempt: 0 },
  everOpened: false,
  resyncing: false,
}));

/** The connection state, as a hook. */
export const useConnection = () => useConnectionStore((s) => s.state);
export const useIsOnline = () => useConnectionStore((s) => s.state.status === "open");
