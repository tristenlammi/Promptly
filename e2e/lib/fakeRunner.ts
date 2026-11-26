// A stand-in for the program on a paired computer (the Projects "runner"):
// it dials the server's runner socket and speaks protocol 2
// (backend/app/projects/relay.py), with one folder of files held in memory,
// checkpoints that are copies of it, and "commands" that print what the test
// says they print. No disk, no real command. The same behaviour as the
// backend tests' stand-in (backend/tests/projects_fake.py), in less.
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
  /** Folders chosen on this computer besides the one it works in (names only). */
  private extra: { id: string; name: string }[] = [];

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
        this.send({ t: "hello", runner: this.runnerId, key: this.token, v: "e2e", proto: 2, os: "windows", engine: { kind: "own", version: "e2e", wall: {} } }),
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
    this.send({ t: "folders", folders: [{ id: this.folderId, name: this.folderName, git: false }, ...this.extra.map((f) => ({ ...f, git: false }))] });
  }

  /** Someone chooses another folder in the window on the computer, however late: it is registered and named. */
  chooseLate(name: string): string {
    const id = "f_" + crypto.randomBytes(10).toString("hex");
    this.extra.push({ id, name });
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
      if (!this.holdPicks) return ok({ id: this.folderId, name: this.folderName, git: false });
      // The window stays open on the computer until someone chooses (``chooseLate``) or the page stops waiting.
      this.cancels[id] = () => {
        delete this.cancels[id];
        no("No folder was chosen.", "cancelled");
      };
      return;
    }
    if (m.folder !== this.folderId) return no("No such folder on this computer.", "no_folder");
    if (op === "sandbox.ensure") return this.failEnsure ? no(this.failEnsure, "engine") : ok({ sandbox: "sandbox_e2e", status: "ready" });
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
      return no("This computer doesn't know how to do that.", "unknown_op");
    }
    // An agent op names the sandbox it runs in: the folder's own, or a copy's.
    let files = this.files;
    if ((m.sandbox ?? "").startsWith("sandbox_c_") && !op.startsWith("view.") && !op.startsWith("cp.")) {
      const mine = this.copies[String(m.sandbox).slice("sandbox_c_".length)];
      if (!mine) return no("That copy's sandbox is gone.", "sandbox_gone");
      files = mine.files;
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
