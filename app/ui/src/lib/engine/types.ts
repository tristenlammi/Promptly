import type { ApiError, EventName, Events, MethodName, Methods } from "@/protocol";

export type Params<M extends MethodName> = Methods[M]["params"];
export type Result<M extends MethodName> = Methods[M]["result"];
export type EventData<E extends EventName> = Events[E];

/**
 * Where the connection to the engine stands.
 * - `connecting`: the first attempt, or a retry, is under way.
 * - `open`: requests go through and events arrive.
 * - `closed`: not connected; `retryAt` says when the next attempt is (absent when it gave up
 *   or was closed on purpose).
 */
export type ConnectionState =
  | { status: "connecting"; attempt: number }
  | { status: "open" }
  | { status: "closed"; reason: string; retryAt?: number; attempt: number };

export interface CallOptions {
  /** Milliseconds before the call is rejected with code `timeout`. Default 30 s. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * The one way the UI talks to the engine. Two implementations: the WebSocket one
 * (`SocketEngine`) and the in-browser mock (`MockEngine`).
 */
export interface EngineClient {
  /** Sends a request. Resolves with the result, or rejects with an {@link EngineError}. */
  call<M extends MethodName>(method: M, params: Params<M>, options?: CallOptions): Promise<Result<M>>;
  /** Listens to one event. Returns the function that stops listening. Survives reconnects. */
  on<E extends EventName>(event: E, handler: (data: EventData<E>) => void): () => void;
  /** The connection state now. */
  readonly state: ConnectionState;
  /** Called on every change of the connection state. Returns the function that stops it. */
  onState(handler: (state: ConnectionState) => void): () => void;
  /** Connects (or reconnects at once, skipping the wait). */
  connect(): void;
  /** Closes for good: no more retries. */
  close(): void;
}

/** Codes the client itself uses, besides the engine's own (`not_found`, `invalid`, ...). */
export const CLIENT_CODES = {
  TIMEOUT: "timeout",
  DISCONNECTED: "disconnected",
  ABORTED: "aborted",
} as const;

/** A refused request: the engine's {@link ApiError}, as a throwable. */
export class EngineError extends Error implements ApiError {
  readonly code: string;
  readonly detail?: ApiError["detail"];
  constructor(error: ApiError) {
    super(error.message);
    this.name = "EngineError";
    this.code = error.code;
    if (error.detail !== undefined) this.detail = error.detail;
  }
  toJSON(): ApiError {
    return { code: this.code, message: this.message, ...(this.detail !== undefined ? { detail: this.detail } : {}) };
  }
}

export function isEngineError(e: unknown): e is EngineError {
  return e instanceof EngineError;
}

/** A sentence to show for anything thrown by a call. */
export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  return "Something went wrong.";
}
