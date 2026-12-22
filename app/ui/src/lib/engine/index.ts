import { useSyncExternalStore } from "react";
import type { EventName, MethodName } from "@/protocol";
import { SocketEngine } from "./socket";
import type { CallOptions, ConnectionState, EngineClient, EventData, Params, Result } from "./types";
import { resolveEngineUrl, wantsMock } from "./url";

export * from "./types";
export { SocketEngine } from "./socket";
export { resolveEngineUrl, inDesktopShell, wantsMock } from "./url";

let current: EngineClient | null = null;

/** The engine client the app uses. Throws before {@link setEngine} has been called. */
export function getEngine(): EngineClient {
  if (!current) throw new Error("The engine client has not been set up (setEngine).");
  return current;
}

/** Sets the engine client: once at boot, or per test. */
export function setEngine(client: EngineClient | null): void {
  current = client;
}

/** Shorthand for `getEngine().call(...)`. */
export function call<M extends MethodName>(method: M, params: Params<M>, options?: CallOptions): Promise<Result<M>> {
  return getEngine().call(method, params, options);
}

/** Shorthand for `getEngine().on(...)`. */
export function on<E extends EventName>(event: E, handler: (data: EventData<E>) => void): () => void {
  return getEngine().on(event, handler);
}

/**
 * Makes the client this page should use: the mock (`npm run dev:mock`, or `?mock`), else the
 * socket at {@link resolveEngineUrl}. The mock is loaded lazily so it never ships otherwise.
 */
export async function createEngine(): Promise<EngineClient> {
  if (wantsMock()) {
    const { MockEngine } = await import("./mock");
    return new MockEngine({ persistSettings: true });
  }
  const url = resolveEngineUrl();
  if (!url) return new UnconfiguredEngine();
  return new SocketEngine(url);
}

/** Used when nothing says where the engine is: always closed, with a sentence saying why. */
class UnconfiguredEngine implements EngineClient {
  readonly state: ConnectionState = {
    status: "closed",
    reason: "No engine address. Start the app from the desktop shell, add ?engine=ws://… to the address, or run npm run dev:mock.",
    attempt: 0,
  };
  call(): Promise<never> {
    return Promise.reject(new Error(this.state.status === "closed" ? this.state.reason : ""));
  }
  on() {
    return () => {};
  }
  onState() {
    return () => {};
  }
  connect() {}
  close() {}
}

/** The connection state, as a hook. */
export function useConnectionState(): ConnectionState {
  return useSyncExternalStore(
    (cb) => getEngine().onState(cb),
    () => getEngine().state,
  );
}
