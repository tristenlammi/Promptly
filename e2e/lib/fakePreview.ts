// The live preview's ops for the stand-in computer (fakeRunner.ts). Nothing
// is real here either: a "folder of pages" is the runner's files in memory,
// and an "app on a port" is a function a test gives. The shapes are the
// contract's ("Additions: the live preview"); the backend tests' stand-in
// (backend/tests/projects_preview_fake.py) does the same in Python.
import crypto from "node:crypto";

type Files = Record<string, string>;
type Ok = (data: unknown) => void;
type No = (error: string, code: string) => void;

export type Ask = { method: string; path: string; headers: [string, string][]; body: Buffer };
export type AppAnswer = { status?: number; headers?: [string, string][]; body?: string | Buffer };
/** An app listening on a port in the sandbox: a request in, an answer out. */
export type App = (ask: Ask) => AppAnswer;

const PIECE = 256 * 1024;
const NEVER = ["host", "hostname", "url", "uri", "address", "addr", "ip", "target", "scheme", "origin", "socket", "container"];
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  txt: "text/plain; charset=utf-8",
};

type Stream = { queue: Buffer[]; endless: boolean; socket: boolean; inbox: Buffer };
type Open = { id: string; mode: "port" | "static"; port: number | null; static_dir: string | null; command: string | null };

/** A WebSocket frame as a server sends it (not masked). */
function serverFrame(opcode: number, payload: Buffer): Buffer {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, n]) : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | opcode, 127]), Buffer.from(BigUint64Array.of(BigInt(n)).buffer).reverse()]);
  return Buffer.concat([head, payload]);
}

/** Whole frames from a client (always masked), and what is left over. */
function clientFrames(buf: Buffer): { frames: { opcode: number; payload: Buffer }[]; rest: Buffer } {
  const frames: { opcode: number; payload: Buffer }[] = [];
  let at = 0;
  for (;;) {
    if (buf.length - at < 2) break;
    const opcode = buf[at] & 0x0f;
    if (!(buf[at + 1] & 0x80)) throw new Error("a client's frame must be masked");
    let n = buf[at + 1] & 0x7f;
    let head = 2;
    if (n === 126) {
      if (buf.length - at < 4) break;
      n = buf.readUInt16BE(at + 2);
      head = 4;
    } else if (n === 127) {
      if (buf.length - at < 10) break;
      n = Number(buf.readBigUInt64BE(at + 2));
      head = 10;
    }
    if (buf.length - at < head + 4 + n) break;
    const key = buf.subarray(at + head, at + head + 4);
    const payload = Buffer.from(buf.subarray(at + head + 4, at + head + 4 + n));
    for (let i = 0; i < payload.length; i++) payload[i] ^= key[i % 4];
    frames.push({ opcode, payload });
    at += head + 4 + n;
  }
  return { frames, rest: Buffer.from(buf.subarray(at)) };
}

export class FakePreview {
  /** What "is listening in the sandbox", by port. */
  apps: Record<number, App> = {};
  /** A dev server a preview can start: command -> the port it comes up on and the app. */
  commands: Record<string, { port: number; app: App }> = {};
  /** What an app's socket says first (its live reload saying hello). */
  socketHello = "connected";
  /** What is open now (one per folder; this stand-in has one folder). */
  open: Open | null = null;
  /** Every request an app or the folder of pages was asked. */
  readonly asked: Ask[] = [];
  /** The arguments of every ``preview.open``. */
  readonly opened: Record<string, unknown>[] = [];
  readonly stopped: string[] = [];
  private streams = new Map<string, Stream>();
  private n = 0;

  private name(prefix: string) {
    return `${prefix}${++this.n}_0000e2e0`;
  }

  /** Make an open socket of the app say something (a dev server telling the page to reload). */
  say(text: string) {
    for (const s of this.streams.values()) if (s.socket) s.queue.push(serverFrame(1, Buffer.from(text)));
  }

  private describe(o: Open) {
    const base = { preview: o.id, mode: o.mode, running: o.command ? o.port !== null && o.port in this.apps : null, exit: null, log: o.command ? `ready on http://localhost:${o.port}\n` : "" };
    return o.mode === "port" ? { ...base, port: o.port, listening: o.port !== null && o.port in this.apps } : { ...base, static_dir: o.static_dir, listening: true };
  }

  private close(): boolean {
    const was = this.open;
    this.open = null;
    this.streams.clear();
    if (!was) return false;
    if (was.command && was.port !== null) {
      delete this.apps[was.port];
      this.stopped.push(was.command);
    }
    return true;
  }

  private fromFolder(o: Open, ask: Ask, files: Files): AppAnswer {
    const plain: [string, string][] = [["content-type", "text/plain; charset=utf-8"], ["cache-control", "no-store"]];
    if (ask.method !== "GET" && ask.method !== "HEAD") return { status: 405, headers: plain, body: "This preview is a folder of pages: it can only be read." };
    const path = decodeURIComponent(ask.path.split("?")[0]);
    let rel = path.replace(/^\/+/, "");
    if (rel === "" || rel.endsWith("/")) rel += "index.html";
    const whole = o.static_dir ? `${o.static_dir}/${rel}` : rel;
    const parts = whole.split("/");
    if (parts.some((p) => p === "" || p === "." || p === ".." || p.startsWith(".")) || whole.includes("\\") || whole.includes(":")) return { status: 404, headers: plain, body: "Nothing to show at that address." };
    if (!(whole in files)) {
      if (!path.endsWith("/") && Object.keys(files).some((f) => f.startsWith(whole + "/"))) return { status: 301, headers: [["location", path + "/"], ["cache-control", "no-store"]], body: "" };
      return { status: 404, headers: plain, body: "Nothing to show at that address." };
    }
    const data = Buffer.from(files[whole]);
    const kind = TYPES[whole.split(".").pop()!.toLowerCase()] ?? "application/octet-stream";
    return { status: 200, headers: [["content-type", kind], ["content-length", String(data.length)], ["cache-control", "no-store"]], body: ask.method === "HEAD" ? "" : data };
  }

  private give(answer: AppAnswer, ok: Ok) {
    const body = Buffer.isBuffer(answer.body) ? answer.body : Buffer.from(answer.body ?? "");
    const head = { status: answer.status ?? 200, headers: answer.headers ?? [["Content-Type", "text/html; charset=utf-8"]], body: body.subarray(0, PIECE).toString("base64") };
    if (body.length <= PIECE) return ok({ ...head, done: true });
    const queue: Buffer[] = [];
    for (let at = PIECE; at < body.length; at += PIECE) queue.push(body.subarray(at, at + PIECE));
    const sid = this.name("s");
    this.streams.set(sid, { queue, endless: false, socket: false, inbox: Buffer.alloc(0) });
    ok({ ...head, done: false, stream: sid });
  }

  /** One preview op. ``files`` is the folder as it is now. */
  async handle(op: string, args: Record<string, unknown>, sandbox: string | undefined, files: Files, ok: Ok, no: No): Promise<void> {
    if (Object.keys(args).some((k) => NEVER.includes(k.toLowerCase()))) return no("A preview only ever reaches the app inside the project's own sandbox. It can't be pointed anywhere else.", "refused");
    if ((sandbox ?? "").startsWith("sandbox_c_")) return no("That sandbox doesn't belong to that folder.", "no_sandbox");
    if (op === "preview.status") return ok({ preview: this.open ? this.describe(this.open) : null, ports: Object.keys(this.apps).map(Number).sort((a, b) => a - b) });
    if (op === "preview.close") return ok({ closed: this.close() });
    if (op === "preview.open") {
      const port = args.port as number | undefined;
      const command = args.command as string | undefined;
      const dir = args.static_dir as string | undefined;
      if (port !== undefined && !(Number.isInteger(port) && port >= 1024 && port <= 65535)) return no("A preview can only be of a port from 1024 to 65535 inside the project's own sandbox.", "refused");
      if (dir === undefined && port === undefined && command === undefined) return no("Say what to show: a port, a command that starts the app, or a folder of pages.", "refused");
      this.close();
      this.opened.push({ ...args });
      const o: Open = { id: this.name("pv"), mode: "port", port: port ?? null, static_dir: null, command: null };
      if (dir !== undefined) {
        const parts = dir.split("/").filter(Boolean);
        if (parts.includes("..") || dir.startsWith("/") || dir.includes("\\") || dir.includes(":")) return no("That is outside the folder.", "outside");
        if (parts.some((p) => p.startsWith("."))) return no("That folder can't be shown as a preview.", "refused");
        o.mode = "static";
        o.static_dir = parts.join("/");
        o.port = null;
      } else if (command !== undefined) {
        const known = this.commands[command];
        if (!known) return no("The command ended straight away (exit 127) instead of staying up. It said: sh: 1: command not found", "preview_failed");
        this.apps[known.port] = known.app;
        o.port = known.port;
        o.command = command;
      }
      this.open = o;
      return ok(this.describe(o));
    }
    const o = this.open;
    if (!o || args.preview !== o.id) return no("No preview is open in that sandbox.", "no_preview");
    const sid = String(args.stream ?? "");
    if (op === "preview.drop") {
      if (!this.streams.delete(sid)) return no("That response is not open any more.", "no_stream");
      return ok({ dropped: true });
    }
    if (op === "preview.read") {
      const s = this.streams.get(sid);
      if (!s) return no("That response is not open any more.", "no_stream");
      const until = Date.now() + Math.min(Number(args.wait_ms ?? 15_000), 25_000);
      while (s.queue.length === 0 && s.endless && Date.now() < until && this.streams.get(sid) === s) await new Promise((r) => setTimeout(r, 25));
      const piece = s.queue.shift() ?? Buffer.alloc(0);
      const done = s.queue.length === 0 && !s.endless;
      if (done) this.streams.delete(sid);
      return ok({ body: piece.toString("base64"), done });
    }
    if (op === "preview.write") {
      const s = this.streams.get(sid);
      if (!s || !s.socket) return no("That response is not open any more.", "no_stream");
      const got = clientFrames(Buffer.concat([s.inbox, Buffer.from(String(args.body ?? ""), "base64")]));
      s.inbox = got.rest;
      for (const f of got.frames) {
        // A text message is said back in capitals; a close is answered with a close.
        if (f.opcode === 1) s.queue.push(serverFrame(1, Buffer.from(f.payload.toString().toUpperCase())));
        else if (f.opcode === 8) {
          s.queue.push(serverFrame(8, f.payload.subarray(0, 2)));
          s.endless = false;
        }
      }
      if (args.end === true) this.streams.delete(sid);
      return ok({ done: args.end === true });
    }
    if (op !== "preview.fetch") return no("This computer doesn't know how to do that.", "unknown_op");
    const path = String(args.path ?? "");
    const method = String(args.method ?? "GET");
    // eslint-disable-next-line no-control-regex
    if (!path.startsWith("/") || path.startsWith("//") || /[^\x21-\x7e]/.test(path) || method === "CONNECT" || method === "TRACE") {
      return no("A preview request names a path inside the app, starting with one /. It can't name another place.", "refused");
    }
    const ask: Ask = { method, path, headers: ((args.headers as [string, string][]) ?? []).map(([k, v]) => [String(k), String(v)]), body: Buffer.from(String(args.body ?? ""), "base64") };
    this.asked.push(ask);
    if (o.mode === "static") return this.give(this.fromFolder(o, ask, files), ok);
    const app = o.port !== null ? this.apps[o.port] : undefined;
    if (!app) return no(`Nothing is answering on port ${o.port} in the sandbox.`, "not_listening");
    if (args.upgrade === true) {
      const key = ask.headers.find(([k]) => k.toLowerCase() === "sec-websocket-key")?.[1] ?? "";
      const accept = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
      const wanted = ask.headers.find(([k]) => k.toLowerCase() === "sec-websocket-protocol")?.[1];
      const head: [string, string][] = [["Upgrade", "websocket"], ["Connection", "Upgrade"], ["Sec-WebSocket-Accept", accept]];
      if (wanted) head.push(["Sec-WebSocket-Protocol", wanted.split(",")[0].trim()]);
      const id = this.name("s");
      this.streams.set(id, { queue: [serverFrame(1, Buffer.from(this.socketHello))], endless: true, socket: true, inbox: Buffer.alloc(0) });
      return ok({ status: 101, headers: head, body: "", done: false, stream: id, upgraded: true });
    }
    return this.give(app(ask), ok);
  }
}
