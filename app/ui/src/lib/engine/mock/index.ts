import type { EventName, MethodName } from "@/protocol";
import {
  CLIENT_CODES,
  EngineError,
  type CallOptions,
  type ConnectionState,
  type EngineClient,
  type EventData,
  type Params,
  type Result,
} from "../types";
import { Agent } from "./agent";
import { createHandlers, type HandlerContext, type Handlers } from "./handlers";
import { now } from "./ids";
import { createState, RUNNING_THREAD_ID } from "./seed";
import { loadStoredSettings, storeSettings } from "./settings";
import type { MockState } from "./state";

export { DEMO_THREAD_ID, HELD_THREAD_ID, LONG_THREAD_ID, LONG_THREAD_TURNS, PROJECT_IDS, RUNNING_THREAD_ID, SHOWCASE_THREAD_ID } from "./seed";

export interface MockEngineOptions {
  /** "instant" plays turns with no delays (tests). Default: `?speed=instant` in the URL, else "normal". */
  speed?: "normal" | "instant";
  /** Keep settings in localStorage (`pp.mock.settings`) across reloads. Default false. */
  persistSettings?: boolean;
  /** Start with the seeded projects and threads. Default true, false with `?mock=empty`. */
  seed?: boolean;
}

function urlParam(name: string): string | null {
  try {
    return new URLSearchParams(globalThis.location?.search ?? "").get(name);
  } catch {
    return null;
  }
}

/**
 * The whole engine protocol, in the browser, with believable seeded data and a scripted agent.
 * Responses and events travel through one ordered queue, as they would on a socket.
 */
export class MockEngine implements EngineClient {
  /** The mock's data, for tests that want to look inside. */
  readonly data: MockState;
  readonly instant: boolean;
  private readonly handlers: Handlers;
  private readonly agent: Agent;
  private connection: ConnectionState = { status: "connecting", attempt: 1 };
  private readonly listeners = new Map<EventName, Set<(data: unknown) => void>>();
  private readonly stateListeners = new Set<(state: ConnectionState) => void>();
  private queue: { at: number; run: () => void }[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastAt = 0;
  private everOpened = false;
  private closedForGood = false;

  constructor(options: MockEngineOptions = {}) {
    this.instant = (options.speed ?? (urlParam("speed") === "instant" ? "instant" : "normal")) === "instant";
    const seed = options.seed ?? urlParam("mock") !== "empty";
    this.data = createState(seed);
    if (options.persistSettings) {
      const stored = loadStoredSettings();
      if (stored) this.data.settings = stored;
    }
    const ctx: HandlerContext = {
      state: this.data,
      instant: this.instant,
      emit: (event, data) => this.emit(event, data),
      sleep: (ms, signal) => this.sleep(ms, signal),
      agent: undefined as unknown as Agent,
      saveSettings: () => {
        if (options.persistSettings) storeSettings(this.data.settings);
      },
    };
    this.agent = new Agent(ctx);
    ctx.agent = this.agent;
    this.handlers = createHandlers(ctx);
  }

  get state(): ConnectionState {
    return this.connection;
  }

  /** The names of every method the mock answers (for the completeness test). */
  get methodNames(): string[] {
    return Object.keys(this.handlers);
  }

  call<M extends MethodName>(method: M, params: Params<M>, options: CallOptions = {}): Promise<Result<M>> {
    return new Promise<Result<M>>((resolve, reject) => {
      if (this.connection.status !== "open") {
        reject(new EngineError({ code: CLIENT_CODES.DISCONNECTED, message: "Not connected to the engine." }));
        return;
      }
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        options.signal?.removeEventListener("abort", onAbort);
        fn();
      };
      const timeout = setTimeout(
        () => finish(() => reject(new EngineError({ code: CLIENT_CODES.TIMEOUT, message: "The engine took too long to answer." }))),
        options.timeoutMs ?? 30_000,
      );
      const onAbort = () => finish(() => reject(new EngineError({ code: CLIENT_CODES.ABORTED, message: "The request was cancelled." })));
      if (options.signal?.aborted) return onAbort();
      options.signal?.addEventListener("abort", onAbort, { once: true });

      const deliver = (fn: () => void) => this.enqueue(this.latency(), () => finish(fn));
      const handler = this.handlers[method] as (p: Params<M>) => Result<M> | Promise<Result<M>>;
      if (!handler) {
        deliver(() => reject(new EngineError({ code: "unknown_method", message: `The engine does not know "${method}".` })));
        return;
      }
      try {
        const out = handler(structuredClone(params));
        if (out instanceof Promise) {
          out.then(
            (r) => {
              const copy = structuredClone(r);
              deliver(() => resolve(copy));
            },
            (e: unknown) => deliver(() => reject(toEngineError(e))),
          );
        } else {
          const copy = structuredClone(out);
          deliver(() => resolve(copy));
        }
      } catch (e) {
        deliver(() => reject(toEngineError(e)));
      }
    });
  }

  on<E extends EventName>(event: E, handler: (data: EventData<E>) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const h = handler as (data: unknown) => void;
    set.add(h);
    return () => {
      set.delete(h);
    };
  }

  onState(handler: (state: ConnectionState) => void): () => void {
    this.stateListeners.add(handler);
    return () => {
      this.stateListeners.delete(handler);
    };
  }

  connect(): void {
    this.closedForGood = false;
    if (this.connection.status === "open") return;
    this.setState({ status: "connecting", attempt: this.connection.attempt + 1 });
    setTimeout(() => {
      if (this.closedForGood || this.connection.status === "open") return;
      this.setState({ status: "open" });
      if (!this.everOpened) {
        this.everOpened = true;
        this.startSeededTurn();
      }
    }, this.instant ? 0 : 150);
  }

  close(): void {
    this.closedForGood = true;
    this.setState({ status: "closed", reason: "The connection was closed.", attempt: 0 });
  }

  /** Pretends the engine went away: the state goes to closed with a retry time; events are lost. */
  simulateDisconnect(): void {
    this.setState({ status: "closed", reason: "The engine stopped answering.", retryAt: now() + 2_000, attempt: 1 });
  }

  /** Pretends the engine came back. */
  simulateReconnect(): void {
    this.setState({ status: "connecting", attempt: 2 });
    setTimeout(() => this.setState({ status: "open" }), this.instant ? 0 : 300);
  }

  private setState(state: ConnectionState): void {
    this.connection = state;
    for (const h of [...this.stateListeners]) h(state);
  }

  private startSeededTurn(): void {
    const rec = this.data.threads.get(RUNNING_THREAD_ID);
    if (!rec || rec.running) return;
    this.agent.start(rec, [{ type: "text", text: "Now build it: pagination with 50 rows a page, and keep the page in the URL." }]);
  }

  private emit<E extends EventName>(event: E, data: EventData<E>): void {
    if (this.connection.status !== "open") return;
    // As the engine: it stops a chat's agent before it deletes the chat, and then says no more of it.
    // A turn that was running here still comes to its end, and would put the chat back in the lists.
    if (event.startsWith("thread.") && event !== "thread.deleted") {
      const of = data as { id?: string; thread_id?: string };
      if (!this.data.threads.has(event === "thread.updated" ? of.id! : of.thread_id!)) return;
    }
    const copy = structuredClone(data);
    this.enqueue(0, () => {
      if (this.connection.status !== "open") return;
      for (const h of [...(this.listeners.get(event) ?? [])]) {
        try {
          h(copy);
        } catch (e) {
          console.error(`A handler of ${event} threw`, e);
        }
      }
    });
  }

  private latency(): number {
    return this.instant ? 0 : 20 + Math.random() * 40;
  }

  /** One ordered queue for responses and events: nothing overtakes what was sent before it. */
  private enqueue(delay: number, run: () => void): void {
    const at = Math.max(this.lastAt, Date.now() + delay);
    this.lastAt = at;
    this.queue.push({ at, run });
    this.schedule();
  }

  private schedule(): void {
    if (this.timer !== null) return;
    const first = this.queue[0];
    if (!first) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const t = Date.now();
      while (this.queue.length > 0 && (this.queue[0]?.at ?? Infinity) <= t) this.queue.shift()?.run();
      this.schedule();
    }, Math.max(0, first.at - Date.now()));
  }

  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const timer = setTimeout(
        () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
        this.instant ? 0 : ms,
      );
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
}

function toEngineError(e: unknown): EngineError {
  if (e instanceof EngineError) return e;
  const message = e instanceof Error ? e.message : String(e);
  return new EngineError({ code: "internal", message: `Something went wrong inside the mock engine: ${message}` });
}
