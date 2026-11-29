// A stand-in for the program on a paired computer (the Projects "runner"):
// it dials the server's runner socket and speaks protocol 2
// (backend/app/projects/relay.py), with one folder of files held in memory,
// checkpoints that are copies of it, and "commands" that print what the test
// says they print. No disk, no real command. The same behaviour as the
// backend tests' stand-in (backend/tests/projects_fake.py), in less.
//
// It also plays a computer that can (or can't) make Docker sandboxes
// (``hello.engine.docker``, ``sandbox.ensure``'s ``docker``, ``preview.services``)
// and takes any file in pieces (``fs.put_begin`` / ``put_chunk`` / ``put_end`` /
// ``put_abort``), as docs/projects-runner-contract.md says; ``old = true`` makes
// it an older Promptly Desktop that knows none of that.
import crypto from "node:crypto";

import { FakePreview } from "./fakePreview";
import { BASE_URL } from "./stack";

type Files = Record<string, string>;
type Req = { t: string; id: string; op: string; folder?: string; sandbox?: string; args?: Record<string, unknown>; replay?: boolean };
/** A copy of the project one builder works in: its files, and the folder as it was when the copy was made or last brought up to date. */
type Copy = { files: Files; base: Files };
export type Script = {
  out: string[];
  exit: number;
  /** Wait here until cancelled (a command that never ends by itself). */
  hang?: boolean;
  /** Wait here until the test calls ``release()`` (a slow command), then end normally. */
  hold?: boolean;
  writes?: Files;
};

/** One compose service, as ``preview.services`` lists it. */
export type ServiceRow = { service: string; name: string; state: string; health: string; ports: { published: number; target: number; protocol: "tcp" | "udp" }[] };
/** A file on its way into the folder in pieces (``fs.put_*``). */
type Put = { id: string; where: string; files: Files; path: string; temp: string; size: number; sha256: string; got: Buffer[]; received: number; next: number; last: string | null; heard: number };

/** The most one put may carry, the most one piece may, how many may be open in one sandbox, and how long one may be silent. */
export const PUT_MAX_BYTES = 20 * 1024 * 1024;
export const PUT_CHUNK_BYTES = 262_144;
const PUT_MAX_OPEN = 4;
const PUT_IDLE_MS = 60_000;

const sha = (text: string) => crypto.createHash("sha256").update(text).digest("hex");
const tree = (files: Files) => sha(Object.keys(files).sort().map((p) => `${p}\0${files[p]}\0`).join(""));
const bad = (p: string) => p.startsWith("/") || p.startsWith("\\") || p.includes(":") || p.split(/[\\/]/).includes("..");

/** One file, three ways (a small stand-in for a real merge): ``[clean, text]``; text undefined means the file is gone.
 *  Not clean when both sides changed the same lines (or the number of lines). */
function merge3(base: string | undefined, mine: string | undefined, theirs: string | undefined): [boolean, string | undefined] {
  if (mine === base) return [true, theirs];
  if (theirs === base || mine === theirs) return [true, mine];
  if (base === undefined || mine === undefined || theirs === undefined) return [false, theirs];
  const [b, m, t] = [base.split("\n"), mine.split("\n"), theirs.split("\n")];
  if (b.length !== m.length || b.length !== t.length) return [false, theirs];
  const out: string[] = [];
  for (let i = 0; i < b.length; i++) {
    if (m[i] !== b[i] && t[i] !== b[i] && m[i] !== t[i]) return [false, theirs];
    out.push(m[i] !== b[i] ? m[i] : t[i]);
  }
  return [true, out.join("\n")];
}

export class FakeRunner {
  private ws: WebSocket | null = null;
  readonly folderId = "f_" + crypto.randomBytes(10).toString("hex");
  files: Files;
  commands: Record<string, Script> = {};
  readonly asked: Req[] = [];
  private checkpoints: Record<string, Files> = {};
  /** Copies builders work in, by id. Their sandbox is ``sandbox_c_<id>``. */
  copies: Record<string, Copy> = {};
  /** Copies landed in the folder, in the order they landed. */
  readonly landed: string[] = [];
  private outbox: Record<string, unknown[]> = {};
  private cancels: Record<string, () => void> = {};
  private held: (() => void)[] = [];
  private runnerId = "";
  private token = "";
  /** The folder window stays open: ``folder.pick`` is not answered (until it is cancelled). */
  holdPicks = false;
  /** Why the sandbox can't start, in the engine's own words. null: it starts. */
  failEnsure: string | null = null;
  /** The live preview: apps "listening in the sandbox", and what they were asked (lib/fakePreview.ts). */
  readonly preview = new FakePreview();
  /** Folders chosen on this computer besides the one it works in. */
  private extra: { id: string; name: string; path?: string }[] = [];
  /** Where the folder is on this computer, as a newer app says it (``path`` in ``folders``). null: an older app, which says none. */
  folderPath: string | null = null;

  // ---- Docker projects and putting any file (the contract's two 2026-11-26 additions)
  /** An older Promptly Desktop: no ``docker`` in ``hello`` or in ``sandbox.ensure``'s answer, and ``unknown_op`` for ``preview.services`` and the put ops. */
  old = false;
  /** ``hello.engine.docker``: whether this computer says it can make Docker sandboxes. null: it doesn't say. Read when it dials in (``up``). */
  docker: { available: boolean; reason: string } | null = { available: true, reason: "" };
  /** Why a Docker sandbox can't be made here, in plain words ("Sysbox is not installed"). null: it can. */
  dockerUnavailable: string | null = null;
  /** Every ``sandbox.ensure``'s args, in order: a spec asserts the ``docker`` flag was carried. */
  readonly ensures: Record<string, unknown>[] = [];
  /** The kind of sandbox the folder has, as last said by ``sandbox.ensure`` (true: a Docker project), and whether one has started. */
  dockerKind = false;
  private started = false;
  /** The compose services ``preview.services`` lists for a Docker project. null: no compose file in the folder. */
  services: ServiceRow[] | null = [];
  /** What the Docker inside said when there is no compose file (``note``). */
  servicesNote: string | null = null;
  /** Puts that are open, by id; and every file that arrived whole, in order. */
  private puts: Record<string, Put> = {};
  readonly putFiles: { path: string; bytes: number; sha256: string; sandbox: string; pieces: number }[] = [];
  private putPieces: Record<string, number> = {};

  /** A file in the folder as bytes (one that was put in pieces is kept byte for byte). */
  bytes(path: string, files: Files = this.files): Buffer | null {
    return path in files ? Buffer.from(files[path], "latin1") : null;
  }

  private dockerRefusal(): string {
    return `Docker isn't available on this computer's sandbox engine: ${this.dockerUnavailable}. Projects that don't use Docker still work.`;
  }

  /** Puts nothing was heard of for a minute are closed, and their temporary file (that one file) removed. */
  private expirePuts() {
    const now = Date.now();
    for (const put of Object.values(this.puts)) if (now - put.heard > PUT_IDLE_MS) this.dropPut(put);
  }

  private dropPut(put: Put) {
    delete put.files[put.temp];
    delete this.puts[put.id];
  }

  constructor(readonly name: string, readonly folderName: string, files: Files) {
    this.files = { ...files };
  }

  /** Ask to be paired; the caller approves ``code`` as the signed-in owner, then calls ``collect``. */
  async askToPair(machine?: string): Promise<{ id: string; code: string; poll_secret: string }> {
    const r = await fetch(`${BASE_URL}/api/projects/runners/connect/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: this.name, platform: "windows", ...(machine ? { machine } : {}) }),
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
        this.send({
          t: "hello",
          runner: this.runnerId,
          key: this.token,
          v: "e2e",
          proto: 2,
          os: "windows",
          engine: { kind: "own", version: "e2e", wall: {}, ...(this.old || !this.docker ? {} : { docker: this.docker }) },
        }),
      );
      ws.addEventListener("error", () => reject(new Error("the stand-in computer couldn't reach the runner socket")));
      ws.addEventListener("message", (ev) => {
        const m = JSON.parse(String(ev.data)) as Req & { ids?: string[] };
        if (m.t === "welcome") {
          clearTimeout(timer);
          this.nameFolders();
          resolve();
        } else if (m.t === "ping") this.send({ t: "pong" });
        else if (m.t === "cancel") this.cancels[m.id]?.();
        else if (m.t === "resume") for (const id of m.ids ?? []) this.replay(id);
        else if (m.t === "req") void this.answer(m);
      });
    });
  }

  /** Say which folders have been chosen on this computer (the ``folders`` frame). */
  nameFolders() {
    const where = this.folderPath ? { path: this.folderPath } : {};
    this.send({ t: "folders", folders: [{ id: this.folderId, name: this.folderName, git: false, ...where }, ...this.extra.map((f) => ({ ...f, git: false }))] });
  }

  /** Someone chooses another folder in the window on the computer, however late: it is registered and named. */
  chooseLate(name: string, path?: string): string {
    const id = "f_" + crypto.randomBytes(10).toString("hex");
    this.extra.push({ id, name, ...(path ? { path } : {}) });
    this.nameFolders();
    return id;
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

  private readOne(files: Files, spec: Record<string, unknown>, maxChars: number) {
    const path = String(spec.path ?? "");
    if (bad(path)) return { ok: false, error: "That is outside the folder.", code: "outside" };
    const text = files[path];
    if (text === undefined) return { ok: false, error: "No such file.", code: "not_found" };
    const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
    const start = Math.max(1, Number(spec.start_line ?? 1));
    let chosen = lines.slice(start - 1, spec.max_lines ? start - 1 + Number(spec.max_lines) : undefined);
    let used = 0;
    chosen = chosen.filter((l, i) => (used += l.length + 1) <= maxChars || i === 0);
    const end = start + chosen.length - 1;
    return { ok: true, text: chosen.join("\n"), lines: lines.length, start_line: start, end_line: end, truncated: end < lines.length, hash: sha(text) };
  }

  private listing(files: Files, under: string, depth: number) {
    const prefix = under ? under.replace(/\/+$/, "") + "/" : "";
    const seen = new Map<string, { path: string; dir: boolean; size?: number }>();
    for (const path of Object.keys(files).sort()) {
      if (!path.startsWith(prefix)) continue;
      const parts = path.slice(prefix.length).split("/");
      for (let i = 1; i <= Math.min(parts.length, depth); i++) {
        const sub = prefix + parts.slice(0, i).join("/");
        const dir = i < parts.length;
        if (!seen.has(sub)) seen.set(sub, dir ? { path: sub, dir } : { path: sub, dir, size: files[path].length });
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

  private patch(a: Files, b: Files, path: string): string {
    const before = (a[path] ?? "").split("\n").filter(Boolean);
    const after = (b[path] ?? "").split("\n").filter(Boolean);
    return [`--- before/${path}`, `+++ after/${path}`, "@@", ...before.filter((l) => !after.includes(l)).map((l) => `-${l}`), ...after.filter((l) => !before.includes(l)).map((l) => `+${l}`)].join("\n");
  }

  private async run(id: string, command: string, files: Files): Promise<{ how: "done" | "cancelled"; said: string; script: Script | null }> {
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
    Object.assign(files, script.writes ?? {});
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
    if (op === "folder.pick") {
      if (!this.holdPicks) return ok({ id: this.folderId, name: this.folderName, git: false, ...(this.folderPath ? { path: this.folderPath } : {}) });
      // The window stays open on the computer until someone chooses (``chooseLate``) or the page stops waiting.
      this.cancels[id] = () => {
        delete this.cancels[id];
        no("No folder was chosen.", "cancelled");
      };
      return;
    }
    if (m.folder !== this.folderId) return no("No such folder on this computer.", "no_folder");
    if (op === "sandbox.ensure") {
      this.ensures.push({ ...args });
      if (this.old) return this.failEnsure ? no(this.failEnsure, "engine") : ok({ sandbox: "sandbox_e2e", status: "ready" });
      if (!(args.docker === undefined || args.docker === null || typeof args.docker === "boolean")) return no("That isn't something this computer can be asked.", "refused");
      const kind = args.docker === true;
      // The other kind than last time: the sandbox is made again, and what was open in the old one is gone.
      if (kind !== this.dockerKind) {
        for (const put of Object.values(this.puts)) if (put.where === "own") this.dropPut(put);
        this.started = false;
      }
      this.dockerKind = kind;
      if (this.failEnsure) return no(this.failEnsure, "engine");
      // Never a plain sandbox given quietly instead: the project stays written down as a Docker project.
      if (kind && this.dockerUnavailable) return no(this.dockerRefusal(), "docker_unavailable");
      this.started = true;
      return ok({ sandbox: "sandbox_e2e", status: "ready", docker: { ready: kind, version: kind ? "27.3.1" : "" } });
    }
    // The compose services of a Docker project and the ports they publish. Not kept: answered once.
    if (op === "preview.services") {
      const say = (frame: Record<string, unknown>) => this.send({ t: "res", id, ...frame });
      if (this.old) return say({ ok: false, error: "This computer doesn't know how to do that.", code: "unknown_op" });
      if ((m.sandbox ?? "").startsWith("sandbox_c_")) return say({ ok: false, error: "A copy has no preview.", code: "no_sandbox" });
      const dir = args.dir === undefined || args.dir === null ? "" : String(args.dir);
      if (bad(dir)) return say({ ok: false, error: "That is outside the folder.", code: "outside" });
      if (dir.length > 200 || !/^[A-Za-z0-9._\-/]*$/.test(dir) || dir.split("/").some((part) => part.startsWith("-"))) return say({ ok: false, error: "That folder's name can't be used here.", code: "refused" });
      if (!this.dockerKind || !this.started) return say({ ok: true, data: { docker: false, compose: false, services: [] } });
      if (this.services === null) return say({ ok: true, data: { docker: true, compose: false, services: [], ...(this.servicesNote ? { note: this.servicesNote.slice(0, 300) } : {}) } });
      return say({ ok: true, data: { docker: true, compose: true, services: [...this.services].sort((a, b) => a.service.localeCompare(b.service)).slice(0, 100) } });
    }
    // A Docker project where Docker can't be had: every op that needs its sandbox says so, until it is made a plain project.
    const needsSandbox = op.startsWith("fs.") || op === "proc.run" || op === "check.run" || op === "copy.create";
    if (!this.old && this.dockerKind && this.dockerUnavailable && needsSandbox) {
      const refusal = { t: "res", id, ok: false, error: this.dockerRefusal(), code: "docker_unavailable" };
      return op === "fs.put_chunk" ? this.send(refusal) : this.emit(id, refusal);
    }
    if (op.startsWith("preview.")) {
      // Opening and closing are kept like any other op; a preview's traffic is answered once and not kept.
      const say = (frame: Record<string, unknown>) => (op === "preview.open" || op === "preview.close" ? this.emit(id, frame) : this.send(frame));
      return this.preview.handle(op, args, m.sandbox, this.files, (data) => say({ t: "res", id, ok: true, data }), (error, code) => say({ t: "res", id, ok: false, error, code }));
    }
    // Copies and landing (the contract's "Additions (2026-11-26, copies and landing)"): host ops.
    if (op === "copy.create") {
      const cp = this.checkpoints[String(args.from)];
      if (!cp) return no("That saved point isn't on this computer any more.", "no_checkpoint");
      const cid = "cpy_" + crypto.randomBytes(10).toString("hex");
      this.copies[cid] = { files: { ...cp }, base: { ...cp } };
      return ok({ copy: cid, sandbox: "sandbox_c_" + cid, base: String(args.from), tree: tree(cp) });
    }
    if (op.startsWith("copy.")) {
      const cid = String(args.copy);
      const mine = this.copies[cid];
      if (!mine) return no("That copy isn't on this computer any more.", "no_copy");
      if (op === "copy.drop") {
        delete this.copies[cid];
        return ok({ dropped: true });
      }
      if (op === "copy.diff") {
        if (!args.path) return ok({ files: this.diff(mine.base, mine.files), truncated: false });
        return ok({ path, change: !(path in mine.base) ? "added" : !(path in mine.files) ? "deleted" : mine.base[path] === mine.files[path] ? "same" : "modified", patch: this.patch(mine.base, mine.files, path), truncated: false });
      }
      if (op === "copy.rebase") {
        const onto = this.checkpoints[String(args.onto)];
        if (!onto) return no("That saved point isn't on this computer any more.", "no_checkpoint");
        const before = tree(mine.files);
        const out: Files = {};
        const conflicts: { path: string; patch: string }[] = [];
        for (const p of [...new Set([...Object.keys(mine.base), ...Object.keys(mine.files), ...Object.keys(onto)])].sort()) {
          const [clean, text] = merge3(mine.base[p], mine.files[p], onto[p]);
          if (!clean) conflicts.push({ path: p, patch: this.patch(mine.base, mine.files, p) });
          if (text !== undefined) out[p] = text;
        }
        mine.files = out;
        mine.base = { ...onto };
        return ok({ tree: tree(out), base: String(args.onto), changed: tree(out) !== before, conflicts });
      }
      if (op === "copy.land") {
        if (tree(this.files) !== args.onto_tree) return no("The folder changed while this was being landed. Nothing was written.", "changed");
        if (args.tree && tree(mine.files) !== args.tree) return no("The copy changed after its check ran. Nothing was written.", "changed");
        const n = this.diff(this.files, mine.files).length;
        this.files = { ...mine.files };
        const cp = "cp_" + crypto.randomBytes(12).toString("hex");
        this.checkpoints[cp] = { ...this.files };
        this.landed.push(cid);
        return ok({ tree: tree(this.files), checkpoint: cp, files: n });
      }
      // A head's copy, for its own team (the contract's nested copies): a saved point of a copy, and landing into a copy.
      if (op === "copy.save") {
        const cp = "cp_" + crypto.randomBytes(12).toString("hex");
        this.checkpoints[cp] = { ...mine.files };
        return ok({ id: cp, tree: tree(mine.files) });
      }
      if (op === "copy.land_in") {
        const into = this.copies[String(args.into)];
        if (!into) return no("That copy isn't on this computer any more.", "no_copy");
        if (tree(into.files) !== args.onto_tree) return no("The copy it lands in changed while this was being landed. Nothing was written.", "changed");
        if (args.tree && tree(mine.files) !== args.tree) return no("The copy changed after its check ran. Nothing was written.", "changed");
        const n = this.diff(into.files, mine.files).length;
        into.files = { ...mine.files };
        const cp = "cp_" + crypto.randomBytes(12).toString("hex");
        this.checkpoints[cp] = { ...into.files };
        return ok({ tree: tree(into.files), checkpoint: cp, files: n });
      }
      return no("This computer doesn't know how to do that.", "unknown_op");
    }
    // An agent op names the sandbox it runs in: the folder's own, or a copy's.
    let files = this.files;
    if ((m.sandbox ?? "").startsWith("sandbox_c_") && !op.startsWith("view.") && !op.startsWith("cp.")) {
      const mine = this.copies[String(m.sandbox).slice("sandbox_c_".length)];
      if (!mine) return no("That copy's sandbox is gone.", "sandbox_gone");
      files = mine.files;
    }
    // Putting any file in the folder, in pieces (the contract's "Additions (2026-11-26, putting any file in the project)").
    if (op.startsWith("fs.put_")) {
      // A piece is not kept in the outbox: it is answered once, and the same piece twice is taken once.
      const piece = op === "fs.put_chunk";
      const yes = (data: unknown) => (piece ? this.send({ t: "res", id, ok: true, data }) : ok(data));
      const nope = (error: string, code: string) => (piece ? this.send({ t: "res", id, ok: false, error, code }) : no(error, code));
      if (this.old) return nope("This computer doesn't know how to do that.", "unknown_op");
      const where = (m.sandbox ?? "").startsWith("sandbox_c_") ? String(m.sandbox) : "own";
      this.expirePuts();
      if (op === "fs.put_begin") {
        const size = args.size;
        if (typeof size !== "number" || !Number.isInteger(size) || size < 0) return nope("The file's size is missing.", "refused");
        if (size > PUT_MAX_BYTES) return nope("That file is over 20 MB, which is the most that can be put in the project.", "too_large");
        if (typeof args.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(args.sha256)) return nope("The file's checksum is missing.", "refused");
        if (!path || bad(path)) return nope("That is outside the folder.", "outside");
        if (path === ".git" || path.startsWith(".git/")) return nope("The project's .git folder can't be changed from here.", "protected");
        if (Object.keys(files).some((p) => p.startsWith(path + "/"))) return nope("That is a folder, not a file.", "not_found");
        const open = Object.values(this.puts).filter((p) => p.where === where);
        if (open.length >= PUT_MAX_OPEN || open.some((p) => p.path === path)) return nope("Too many files are being put in this sandbox at once. Try again in a moment.", "busy");
        const pid = "put_" + crypto.randomBytes(12).toString("hex");
        const temp = `${path}.promptly-put-${crypto.randomBytes(4).toString("hex")}.part`;
        files[temp] = "";
        this.puts[pid] = { id: pid, where, files, path, temp, size, sha256: args.sha256, got: [], received: 0, next: 1, last: null, heard: Date.now() };
        this.putPieces[pid] = 0;
        return yes({ put: pid, chunk_bytes: PUT_CHUNK_BYTES });
      }
      const put = this.puts[String(args.put ?? "")];
      if (op === "fs.put_abort") {
        if (put) this.dropPut(put);
        return yes({ aborted: !!put });
      }
      if (!put || put.where !== where) return nope("That file isn't being put any more. Start it again.", "no_put");
      put.heard = Date.now();
      if (op === "fs.put_chunk") {
        const data = args.data;
        if (typeof args.seq !== "number" || !Number.isInteger(args.seq) || typeof data !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 !== 0) {
          return nope("That piece couldn't be read.", "refused");
        }
        const buf = Buffer.from(data, "base64");
        if (buf.length > PUT_CHUNK_BYTES) return nope("That piece is over 256 KB.", "too_large");
        // The piece just taken, sent again byte for byte (its answer was lost): the same answer, nothing written twice.
        if (args.seq === put.next - 1 && put.last === data) return yes({ received: put.received, next_seq: put.next });
        if (args.seq !== put.next) return nope(`Piece ${put.next} was expected next.`, "out_of_order");
        if (put.received + buf.length > put.size) {
          this.dropPut(put);
          return nope("More arrived than the file's size. Nothing was put.", "wrong_size");
        }
        put.got.push(buf);
        put.received += buf.length;
        put.next += 1;
        put.last = data;
        this.putPieces[put.id] += 1;
        files[put.temp] = Buffer.concat(put.got).toString("latin1");
        return yes({ received: put.received, next_seq: put.next });
      }
      if (op === "fs.put_end") {
        const whole = Buffer.concat(put.got);
        const hash = crypto.createHash("sha256").update(whole).digest("hex");
        this.dropPut(put);
        if (whole.length !== put.size) return nope("Less arrived than the file's size. Nothing was put.", "wrong_size");
        if (hash !== put.sha256) return nope("What arrived isn't the file that was sent. Nothing was put.", "bad_hash");
        if (Object.keys(files).some((p) => p.startsWith(put.path + "/"))) return nope("That is a folder, not a file.", "not_found");
        const created = !(put.path in files);
        files[put.path] = whole.toString("latin1");
        this.putFiles.push({ path: put.path, bytes: whole.length, sha256: hash, sandbox: where, pieces: this.putPieces[put.id] ?? 0 });
        return yes({ bytes: whole.length, hash, created });
      }
      return nope("This computer doesn't know how to do that.", "unknown_op");
    }
    if (op === "fs.list_tree" || op === "view.tree") return bad(path) ? no("That is outside the folder.", "outside") : ok(this.listing(files, path, Number(args.depth ?? 3)));
    if (op === "fs.read" || op === "view.file") {
      const { ok: fine, ...rest } = this.readOne(files, args, Number(args.max_chars ?? 60_000));
      return fine ? ok(rest) : no(String(rest.error), String(rest.code));
    }
    if (op === "fs.read_many") {
      return ok({ files: ((args.files as Record<string, unknown>[]) ?? []).map((f) => ({ path: String(f.path), ...this.readOne(files, f, Number(args.max_chars ?? 60_000)) })) });
    }
    if (op === "fs.search") {
      const q = String(args.query ?? "").toLowerCase();
      const matches = Object.entries(files).flatMap(([p, text]) =>
        text.split("\n").flatMap((line, i) => (line.toLowerCase().includes(q) ? [{ path: p, line: i + 1, text: line, before: [], after: [] }] : [])),
      );
      return ok({ matches, truncated: false, files_searched: Object.keys(files).length });
    }
    if (op === "fs.write" || op === "fs.edit") {
      if (!path || bad(path)) return no("That is outside the folder.", "outside");
      if (path === ".git" || path.startsWith(".git/")) return no("The project's .git folder can't be changed from here.", "protected");
      if (args.if_hash && path in files && sha(files[path]) !== args.if_hash) return no("The file has changed since it was read. Read it again first.", "changed");
      if (op === "fs.write") {
        const created = !(path in files);
        files[path] = String(args.text ?? "");
        return ok({ bytes: files[path].length, hash: sha(files[path]), created });
      }
      if (!(path in files)) return no("No such file.", "not_found");
      const n = files[path].split(String(args.old)).length - 1;
      if (n === 0) return no("The text to replace was not found in the file.", "no_match");
      if (n > 1 && !args.all) return no(`The text to replace appears ${n} times.`, "many_matches");
      files[path] = files[path].split(String(args.old)).join(String(args.new ?? ""));
      return ok({ replaced: n, hash: sha(files[path]) });
    }
    if (op === "proc.run" || op === "check.run") {
      const { how, said, script } = await this.run(id, String(args.command ?? ""), files);
      if (how === "cancelled") return no("Stopped.", "cancelled");
      const base = { exit: script ? script.exit : 127, timed_out: false, duration_ms: 5 };
      return op === "proc.run" ? ok({ ...base, head: said, tail: "", dropped_chars: 0 }) : ok({ ...base, tail: said, tree: tree(files) });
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
      return ok({ path, change: !(path in a) ? "added" : !(path in b) ? "deleted" : "modified", patch: this.patch(a, b, path), truncated: false });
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
