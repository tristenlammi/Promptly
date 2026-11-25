// A stand-in for the program on a paired computer (the Projects "runner"):
// it dials the server's runner socket and speaks protocol 2
// (backend/app/projects/relay.py), with one folder of files held in memory,
// checkpoints that are copies of it, and "commands" that print what the test
// says they print. No disk, no real command. The same behaviour as the
// backend tests' stand-in (backend/tests/projects_fake.py), in less.
import crypto from "node:crypto";

import { BASE_URL } from "./stack";

type Files = Record<string, string>;
type Req = { t: string; id: string; op: string; folder?: string; args?: Record<string, unknown>; replay?: boolean };
export type Script = {
  out: string[];
  exit: number;
  /** Wait here until cancelled (a command that never ends by itself). */
  hang?: boolean;
  /** Wait here until the test calls ``release()`` (a slow command), then end normally. */
  hold?: boolean;
  writes?: Files;
};

const sha = (text: string) => crypto.createHash("sha256").update(text).digest("hex");
const tree = (files: Files) => sha(Object.keys(files).sort().map((p) => `${p}\0${files[p]}\0`).join(""));
const bad = (p: string) => p.startsWith("/") || p.startsWith("\\") || p.includes(":") || p.split(/[\\/]/).includes("..");

export class FakeRunner {
  private ws: WebSocket | null = null;
  readonly folderId = "f_" + crypto.randomBytes(10).toString("hex");
  files: Files;
  commands: Record<string, Script> = {};
  readonly asked: Req[] = [];
  private checkpoints: Record<string, Files> = {};
  private outbox: Record<string, unknown[]> = {};
  private cancels: Record<string, () => void> = {};
  private held: (() => void)[] = [];
  private runnerId = "";
  private token = "";

  constructor(readonly name: string, readonly folderName: string, files: Files) {
    this.files = { ...files };
  }

  /** Ask to be paired; the caller approves ``code`` as the signed-in owner, then calls ``collect``. */
  async askToPair(): Promise<{ id: string; code: string; poll_secret: string }> {
    const r = await fetch(`${BASE_URL}/api/projects/runners/connect/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: this.name, platform: "windows" }),
    });
    if (!r.ok) throw new Error(`the stand-in computer couldn't ask to be paired (${r.status})`);
    return await r.json();
  }

  async collect(started: { id: string; poll_secret: string }): Promise<string> {
    const r = await fetch(`${BASE_URL}/api/projects/runners/connect/poll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: started.id, poll_secret: started.poll_secret }),
    });
    const got = await r.json();
    if (got.status !== "approved") throw new Error(`pairing wasn't approved: ${JSON.stringify(got.status)}`);
    this.runnerId = got.runner_id;
    this.token = got.token;
    return this.runnerId;
  }

  private send(msg: unknown) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /** Dial in, say hello, and (once welcomed) name the one folder. */
  async up(): Promise<void> {
    const ws = new WebSocket(BASE_URL.replace(/^http/, "ws") + "/api/projects/runner/ws");
    this.ws = ws;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the stand-in computer was never welcomed")), 15_000);
      ws.addEventListener("open", () =>
        this.send({ t: "hello", runner: this.runnerId, key: this.token, v: "e2e", proto: 2, os: "windows", engine: { kind: "own", version: "e2e", wall: {} } }),
      );
      ws.addEventListener("error", () => reject(new Error("the stand-in computer couldn't reach the runner socket")));
      ws.addEventListener("message", (ev) => {
        const m = JSON.parse(String(ev.data)) as Req & { ids?: string[] };
        if (m.t === "welcome") {
          clearTimeout(timer);
          this.send({ t: "folders", folders: [{ id: this.folderId, name: this.folderName, git: false }] });
          resolve();
        } else if (m.t === "ping") this.send({ t: "pong" });
        else if (m.t === "cancel") this.cancels[m.id]?.();
        else if (m.t === "resume") for (const id of m.ids ?? []) this.replay(id);
        else if (m.t === "req") void this.answer(m);
      });
    });
  }

  /** Let every held command carry on to its end. */
  release() {
    for (const go of this.held.splice(0)) go();
  }

  /** The computer goes away (lid shut). */
  down() {
    this.ws?.close();
    this.ws = null;
  }

  private replay(id: string) {
    const kept = this.outbox[id];
    if (kept) for (const frame of kept) this.send(frame);
    else this.send({ t: "res", id, ok: false, error: "This computer has no record of that.", code: "unknown" });
  }

  private emit(id: string, frame: Record<string, unknown>) {
    (this.outbox[id] ??= []).push(frame);
    this.send(frame);
  }

  private readOne(spec: Record<string, unknown>, maxChars: number) {
    const path = String(spec.path ?? "");
    if (bad(path)) return { ok: false, error: "That is outside the folder.", code: "outside" };
    const text = this.files[path];
    if (text === undefined) return { ok: false, error: "No such file.", code: "not_found" };
    const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
    const start = Math.max(1, Number(spec.start_line ?? 1));
    let chosen = lines.slice(start - 1, spec.max_lines ? start - 1 + Number(spec.max_lines) : undefined);
    let used = 0;
    chosen = chosen.filter((l, i) => (used += l.length + 1) <= maxChars || i === 0);
    const end = start + chosen.length - 1;
    return { ok: true, text: chosen.join("\n"), lines: lines.length, start_line: start, end_line: end, truncated: end < lines.length, hash: sha(text) };
  }

  private listing(under: string, depth: number) {
    const prefix = under ? under.replace(/\/+$/, "") + "/" : "";
    const seen = new Map<string, { path: string; dir: boolean; size?: number }>();
    for (const path of Object.keys(this.files).sort()) {
      if (!path.startsWith(prefix)) continue;
      const parts = path.slice(prefix.length).split("/");
      for (let i = 1; i <= Math.min(parts.length, depth); i++) {
        const sub = prefix + parts.slice(0, i).join("/");
        const dir = i < parts.length;
        if (!seen.has(sub)) seen.set(sub, dir ? { path: sub, dir } : { path: sub, dir, size: this.files[path].length });
      }
    }
    return { entries: [...seen.values()].sort((a, b) => a.path.localeCompare(b.path)), truncated: false };
  }

  private diff(a: Files, b: Files) {
    const out: { path: string; change: string; added: number; removed: number }[] = [];
    for (const path of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      if (a[path] === b[path]) continue;
      const before = (a[path] ?? "").split("\n").filter(Boolean);
      const after = (b[path] ?? "").split("\n").filter(Boolean);
      out.push({
        path,
        change: !(path in a) ? "added" : !(path in b) ? "deleted" : "modified",
        added: after.filter((l) => !before.includes(l)).length,
        removed: before.filter((l) => !after.includes(l)).length,
      });
    }
    return out;
  }

  private async run(id: string, command: string): Promise<{ how: "done" | "cancelled"; said: string; script: Script | null }> {
    const script = this.commands[command] ?? null;
    if (!script) return { how: "done", said: "command not found", script };
    let said = "";
    let seq = 0;
    for (const chunk of script.out) {
      said += chunk;
      this.emit(id, { t: "out", id, seq: ++seq, s: "o", d: chunk });
      await new Promise((r) => setTimeout(r, 150));
    }
    if (script.hold) {
      const how = await new Promise<"done" | "cancelled">((resolve) => {
        this.held.push(() => resolve("done"));
        this.cancels[id] = () => resolve("cancelled");
      });
      delete this.cancels[id];
      if (how === "cancelled") return { how, said, script };
    }
    if (script.hang) {
      await new Promise<void>((resolve) => (this.cancels[id] = resolve));
      delete this.cancels[id];
      return { how: "cancelled", said, script };
    }
    Object.assign(this.files, script.writes ?? {});
    return { how: "done", said, script };
  }

  private async answer(m: Req) {
    const { id, op } = m;
    const args = m.args ?? {};
    this.asked.push(m);
    if (this.outbox[id]) return this.replay(id);
    if (m.replay) return this.send({ t: "res", id, ok: false, error: "This computer has no record of that.", code: "unknown" });
    const ok = (data: unknown) => this.emit(id, { t: "res", id, ok: true, data });
    const no = (error: string, code: string) => this.emit(id, { t: "res", id, ok: false, error, code });
    const path = String(args.path ?? "");
    if (op === "folder.pick") return ok({ id: this.folderId, name: this.folderName, git: false });
    if (m.folder !== this.folderId) return no("No such folder on this computer.", "no_folder");
    if (op === "sandbox.ensure") return ok({ sandbox: "sandbox_e2e", status: "ready" });
    if (op === "fs.list_tree" || op === "view.tree") return bad(path) ? no("That is outside the folder.", "outside") : ok(this.listing(path, Number(args.depth ?? 3)));
    if (op === "fs.read" || op === "view.file") {
      const { ok: fine, ...rest } = this.readOne(args, Number(args.max_chars ?? 60_000));
      return fine ? ok(rest) : no(String(rest.error), String(rest.code));
    }
    if (op === "fs.read_many") {
      return ok({ files: ((args.files as Record<string, unknown>[]) ?? []).map((f) => ({ path: String(f.path), ...this.readOne(f, Number(args.max_chars ?? 60_000)) })) });
    }
    if (op === "fs.search") {
      const q = String(args.query ?? "").toLowerCase();
      const matches = Object.entries(this.files).flatMap(([p, text]) =>
        text.split("\n").flatMap((line, i) => (line.toLowerCase().includes(q) ? [{ path: p, line: i + 1, text: line, before: [], after: [] }] : [])),
      );
      return ok({ matches, truncated: false, files_searched: Object.keys(this.files).length });
    }
    if (op === "fs.write" || op === "fs.edit") {
      if (!path || bad(path)) return no("That is outside the folder.", "outside");
      if (path === ".git" || path.startsWith(".git/")) return no("The project's .git folder can't be changed from here.", "protected");
      if (args.if_hash && path in this.files && sha(this.files[path]) !== args.if_hash) return no("The file has changed since it was read. Read it again first.", "changed");
      if (op === "fs.write") {
        const created = !(path in this.files);
        this.files[path] = String(args.text ?? "");
        return ok({ bytes: this.files[path].length, hash: sha(this.files[path]), created });
      }
      if (!(path in this.files)) return no("No such file.", "not_found");
      const n = this.files[path].split(String(args.old)).length - 1;
      if (n === 0) return no("The text to replace was not found in the file.", "no_match");
      if (n > 1 && !args.all) return no(`The text to replace appears ${n} times.`, "many_matches");
      this.files[path] = this.files[path].split(String(args.old)).join(String(args.new ?? ""));
      return ok({ replaced: n, hash: sha(this.files[path]) });
    }
    if (op === "proc.run" || op === "check.run") {
      const { how, said, script } = await this.run(id, String(args.command ?? ""));
      if (how === "cancelled") return no("Stopped.", "cancelled");
      const base = { exit: script ? script.exit : 127, timed_out: false, duration_ms: 5 };
      return op === "proc.run" ? ok({ ...base, head: said, tail: "", dropped_chars: 0 }) : ok({ ...base, tail: said, tree: tree(this.files) });
    }
    if (op === "cp.take") {
      const cid = "cp_" + crypto.randomBytes(12).toString("hex");
      this.checkpoints[cid] = { ...this.files };
      return ok({ id: cid, tree: tree(this.files) });
    }
    if (op === "cp.diff") {
      const a = this.checkpoints[String(args.from)];
      const b = args.to ? this.checkpoints[String(args.to)] : this.files;
      if (!a || !b) return no("That saved point isn't on this computer any more.", "no_checkpoint");
      if (!args.path) return ok({ files: this.diff(a, b), truncated: false });
      const before = (a[path] ?? "").split("\n").filter(Boolean);
      const after = (b[path] ?? "").split("\n").filter(Boolean);
      const patch = [`--- before/${path}`, `+++ after/${path}`, "@@", ...before.filter((l) => !after.includes(l)).map((l) => `-${l}`), ...after.filter((l) => !before.includes(l)).map((l) => `+${l}`)].join("\n");
      return ok({ path, change: !(path in a) ? "added" : !(path in b) ? "deleted" : "modified", patch, truncated: false });
    }
    if (op === "cp.restore") {
      const cp = this.checkpoints[String(args.id)];
      if (!cp) return no("That saved point isn't on this computer any more.", "no_checkpoint");
      const n = this.diff(this.files, cp).length;
      this.files = { ...cp };
      return ok({ restored: n, tree: tree(this.files), not_restored: [] });
    }
    return no("This computer doesn't know how to do that.", "unknown_op");
  }
}
