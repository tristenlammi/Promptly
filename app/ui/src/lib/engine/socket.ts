import { isAway } from "@/lib/away";
import type { ApiError, EventFrame, EventName, MethodName, ResponseFrame } from "@/protocol";
import { Emitter } from "./emitter";
import {
  CLIENT_CODES,
  EngineError,
  type CallOptions,
  type ConnectionState,
  type EngineClient,
  type EventData,
  type Params,
  type Result,
} from "./types";

export interface SocketEngineOptions {
  /** Default request time limit. */
  timeoutMs?: number;
  /** Backoff: first wait, and the most it grows to. */
  minRetryMs?: number;
  maxRetryMs?: number;
  /** For tests. */
  WebSocketImpl?: typeof WebSocket;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: EngineError) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanup: () => void;
}

/**
 * The engine over one WebSocket. Reconnects by itself with backoff; listeners stay registered
 * across reconnects (the engine sends every event to every connection, so nothing has to be
 * re-subscribed on the wire). Requests made while not connected fail at once with
 * `disconnected`: the stores re-sync after a reconnect instead of replaying.
 */
export class SocketEngine implements EngineClient {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private events = new Emitter();
  private stateListeners = new Set<(s: ConnectionState) => void>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private closedForGood = false;
  private _state: ConnectionState = { status: "closed", reason: "Not connected yet.", attempt: 0 };
  private readonly opts: Required<Omit<SocketEngineOptions, "WebSocketImpl">> & { WebSocketImpl: typeof WebSocket };

  constructor(
    private readonly url: string,
    options: SocketEngineOptions = {},
  ) {
    this.opts = {
      timeoutMs: options.timeoutMs ?? 30_000,
      minRetryMs: options.minRetryMs ?? 500,
      maxRetryMs: options.maxRetryMs ?? 10_000,
      WebSocketImpl: options.WebSocketImpl ?? WebSocket,
    };
  }

  get state(): ConnectionState {
    return this._state;
  }

  onState(handler: (state: ConnectionState) => void): () => void {
    this.stateListeners.add(handler);
    return () => this.stateListeners.delete(handler);
  }

  on<E extends EventName>(event: E, handler: (data: EventData<E>) => void): () => void {
    return this.events.on(event, handler as (data: unknown) => void);
  }

  connect(): void {
    this.closedForGood = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
    this.attempt += 1;
    this.setState({ status: "connecting", attempt: this.attempt });
    let ws: WebSocket;
    try {
      ws = new this.opts.WebSocketImpl(this.url);
    } catch {
      this.scheduleRetry("The engine's address is not valid.");
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.setState({ status: "open" });
    };
    ws.onmessage = (ev) => this.handleFrame(ev.data);
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.failAll(isAway() ? "The connection to your computer was lost." : "The connection to the engine was lost.");
      if (this.closedForGood) {
        this.setState({ status: "closed", reason: "Closed.", attempt: this.attempt });
      } else {
        this.scheduleRetry(isAway() ? "Can't reach your computer." : "Can't reach the engine.");
      }
    };
    ws.onerror = () => {
      // onclose follows and does the work.
    };
  }

  close(): void {
    this.closedForGood = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.ws?.close();
    this.ws = null;
    this.failAll("The connection to the engine was closed.");
    this.setState({ status: "closed", reason: "Closed.", attempt: this.attempt });
  }

  call<M extends MethodName>(method: M, params: Params<M>, options: CallOptions = {}): Promise<Result<M>> {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) {
      return Promise.reject(
        new EngineError({ code: CLIENT_CODES.DISCONNECTED, message: isAway() ? "Not connected to your computer." : "Not connected to the engine." }),
      );
    }
    if (options.signal?.aborted) {
      return Promise.reject(new EngineError({ code: CLIENT_CODES.ABORTED, message: "The request was cancelled." }));
    }
    const id = this.nextId++;
    return new Promise<Result<M>>((resolve, reject) => {
      const onAbort = () => {
        this.settle(id)?.reject(new EngineError({ code: CLIENT_CODES.ABORTED, message: "The request was cancelled." }));
      };
      const timer = setTimeout(() => {
        this.settle(id)?.reject(
          new EngineError({ code: CLIENT_CODES.TIMEOUT, message: `The engine took too long to answer (${method}).` }),
        );
      }, options.timeoutMs ?? this.opts.timeoutMs);
      options.signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
        cleanup: () => options.signal?.removeEventListener("abort", onAbort),
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  private settle(id: number): Pending | undefined {
    const p = this.pending.get(id);
    if (!p) return undefined;
    this.pending.delete(id);
    clearTimeout(p.timer);
    p.cleanup();
    return p;
  }

  private handleFrame(raw: unknown) {
    if (typeof raw !== "string") return;
    let frame: Partial<ResponseFrame & EventFrame>;
    try {
      frame = JSON.parse(raw) as Partial<ResponseFrame & EventFrame>;
    } catch {
      return;
    }
    if (typeof frame.id === "number") {
      const p = this.settle(frame.id);
      if (!p) return;
      if (frame.error) p.reject(new EngineError(frame.error as ApiError));
      else p.resolve(frame.result ?? {});
    } else if (typeof frame.event === "string") {
      this.events.emit(frame.event, frame.data);
    }
  }

  private failAll(message: string) {
    for (const id of [...this.pending.keys()]) {
      this.settle(id)?.reject(new EngineError({ code: CLIENT_CODES.DISCONNECTED, message }));
    }
  }

  private scheduleRetry(reason: string) {
    const wait = Math.min(this.opts.maxRetryMs, this.opts.minRetryMs * 2 ** Math.max(0, this.attempt - 1));
    const jitter = Math.round(wait * 0.2 * Math.random());
    const retryAt = Date.now() + wait + jitter;
    // Before it is told: whoever hears it may close this for good.
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, wait + jitter);
    this.setState({ status: "closed", reason, retryAt, attempt: this.attempt });
  }

  private setState(s: ConnectionState) {
    this._state = s;
    for (const l of this.stateListeners) l(s);
  }
}
