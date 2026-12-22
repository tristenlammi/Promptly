import type { ChangeKind, FileDiff, FileEntry, GitBranch, GitDiffBase, GitFile, GitPullRequest, GitStatus, WorkspaceRef } from "@/protocol";
import { shortSha } from "./ids";
import { diffMaps, fileDiff, fileSize, sameFile, type VFile } from "./patch";

export type FileMap = Map<string, VFile>;

const IGNORED_PREFIXES = ["node_modules/", "target/", "dist/"];

export function isIgnored(path: string): boolean {
  return IGNORED_PREFIXES.some((p) => path === p.slice(0, -1) || path.startsWith(p));
}

/**
 * One folder an agent or the person works in: a virtual file tree and a tiny git model.
 * `head` is the last commit, `index` what is staged, `working` what is on disk.
 */
export class Workspace {
  root: string;
  isRepo: boolean;
  head: FileMap;
  index: FileMap;
  working: FileMap;
  branch: string | null;
  headSha: string | null;
  branches: GitBranch[];
  defaultBranch: string | null;
  hasRemote: boolean;
  upstream: string | null;
  ahead = 0;
  behind = 0;
  pullRequest: GitPullRequest | null = null;
  /** A pre-commit hook that refuses every commit, with what it prints. */
  failingHook: string | null = null;
  /** What git is in the middle of ("merge", "rebase", ...), as GitStatus::busy. */
  busy: string | null = null;
  /** The first line of the last commit's message, as `GitStatus.last_commit_subject`. */
  lastSubject: string | null = null;
  /** Files with merge conflicts. */
  conflicted = new Set<string>();
  /** Most recently touched files first, for an empty search. Bounded. */
  recent: string[] = [];

  constructor(opts: {
    root: string;
    isRepo: boolean;
    files: Record<string, VFile>;
    head?: Record<string, VFile>;
    index?: Record<string, VFile>;
    branch?: string;
    branches?: GitBranch[];
    hasRemote?: boolean;
    upstream?: string | null;
    ahead?: number;
    behind?: number;
  }) {
    this.root = opts.root;
    this.isRepo = opts.isRepo;
    this.working = new Map(Object.entries(opts.files));
    this.head = opts.isRepo ? new Map(Object.entries(opts.head ?? opts.files)) : new Map();
    this.index = opts.isRepo ? new Map(Object.entries(opts.index ?? opts.head ?? opts.files)) : new Map();
    this.branch = opts.isRepo ? (opts.branch ?? "main") : null;
    this.headSha = opts.isRepo ? shortSha() : null;
    this.lastSubject = opts.isRepo ? "Tidy the project layout" : null;
    this.branches = opts.isRepo ? (opts.branches ?? [{ name: this.branch ?? "main", current: true, remote: false }]) : [];
    this.defaultBranch = opts.isRepo ? "main" : null;
    this.hasRemote = opts.hasRemote ?? false;
    this.upstream = opts.upstream ?? null;
    this.ahead = opts.ahead ?? 0;
    this.behind = opts.behind ?? 0;
  }

  /** A worktree of this repository: the same commit and files, on its own branch. */
  worktree(root: string, branch: string): Workspace {
    const w = new Workspace({ root, isRepo: this.isRepo, files: {} });
    w.head = new Map(this.head);
    w.index = new Map(this.head);
    w.working = new Map(this.head);
    w.branch = branch;
    w.lastSubject = this.lastSubject;
    w.headSha = this.headSha;
    w.hasRemote = this.hasRemote;
    w.defaultBranch = this.defaultBranch;
    w.branches = [
      { name: branch, current: true, remote: false },
      ...this.branches.filter((b) => b.name !== branch).map((b) => ({ ...b, current: false })),
    ];
    if (!this.branches.some((b) => b.name === branch)) {
      this.branches.push({ name: branch, current: false, remote: false, worktree_path: root });
    }
    return w;
  }

  touch(path: string): void {
    this.recent = [path, ...this.recent.filter((p) => p !== path)].slice(0, 50);
  }

  read(path: string): VFile | undefined {
    return this.working.get(path);
  }

  write(path: string, file: VFile | undefined): void {
    if (file) this.working.set(path, file);
    else this.working.delete(path);
    this.touch(path);
  }

  snapshot(): FileMap {
    return new Map(this.working);
  }

  hasDir(path: string): boolean {
    if (path === "") return true;
    const prefix = path + "/";
    for (const p of this.working.keys()) if (p.startsWith(prefix)) return true;
    return false;
  }

  /** One level of a folder: folders first, then by name. */
  list(dir: string): FileEntry[] {
    const prefix = dir === "" ? "" : dir + "/";
    const dirs = new Map<string, FileEntry>();
    const files: FileEntry[] = [];
    for (const [p, f] of this.working) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash === -1) {
        files.push({ name: rest, path: p, is_dir: false, size: fileSize(f), ignored: isIgnored(p) });
      } else {
        const name = rest.slice(0, slash);
        const dp = prefix + name;
        if (!dirs.has(name)) dirs.set(name, { name, path: dp, is_dir: true, size: null, ignored: isIgnored(dp) });
      }
    }
    const byName = (a: FileEntry, b: FileEntry) => a.name.localeCompare(b.name);
    return [...[...dirs.values()].sort(byName), ...files.sort(byName)];
  }

  /** Every folder path that holds a file, for searches that include folders. */
  dirs(): string[] {
    const set = new Set<string>();
    for (const p of this.working.keys()) {
      const parts = p.split("/");
      for (let i = 1; i < parts.length; i++) set.add(parts.slice(0, i).join("/"));
    }
    return [...set].sort();
  }

  status(ref: WorkspaceRef): GitStatus {
    if (!this.isRepo) {
      return { workspace: ref, is_repo: false, branch: null, head: null, upstream: null, ahead: 0, behind: 0, has_remote: false, files: [], busy: null, last_commit_subject: null };
    }
    const paths = new Set([...this.head.keys(), ...this.index.keys(), ...this.working.keys()]);
    const files: GitFile[] = [];
    for (const p of [...paths].sort()) {
      if (isIgnored(p)) continue;
      const h = this.head.get(p);
      const i = this.index.get(p);
      const w = this.working.get(p);
      const staged = change(h, i);
      const untracked = !i && !!w;
      const unstaged = change(i, w);
      const conflicted = this.conflicted.has(p);
      if (!staged && !unstaged && !conflicted) continue;
      const total = fileDiff(p, h, w, { withPatch: false });
      files.push({
        path: p,
        old_path: null,
        staged,
        unstaged,
        untracked,
        conflicted,
        added: total?.added ?? 0,
        removed: total?.removed ?? 0,
      });
    }
    return {
      workspace: ref,
      is_repo: true,
      branch: this.branch,
      head: this.headSha,
      upstream: this.upstream,
      ahead: this.ahead,
      behind: this.behind,
      has_remote: this.hasRemote,
      files,
      busy: this.busy,
      last_commit_subject: this.lastSubject,
    };
  }

  diff(base: GitDiffBase, path: string | null | undefined, summaryOnly: boolean): FileDiff[] {
    const opts = { path: path ?? null, withPatch: !summaryOnly, skip: isIgnored };
    switch (base.kind) {
      case "staged":
        return diffMaps(this.head, this.index, opts);
      case "unstaged":
        return diffMaps(this.index, this.working, opts);
      case "head":
      case "branch":
        return diffMaps(this.head, this.working, opts);
    }
  }

  /** Puts these paths' working state into the index (all when empty). */
  stage(paths: string[]): void {
    for (const p of this.pathsOrAll(paths)) {
      setOrDelete(this.index, p, this.working.get(p));
      // Staging a conflicted file marks it resolved, as git add does.
      this.conflicted.delete(p);
    }
  }

  unstage(paths: string[]): void {
    for (const p of this.pathsOrAll(paths)) setOrDelete(this.index, p, this.head.get(p));
  }

  discard(paths: string[]): void {
    for (const p of paths) {
      setOrDelete(this.working, p, this.index.get(p));
      this.touch(p);
    }
  }

  /** Commits the index. Returns the new commit's id, or null when there was nothing to commit. */
  commit(all: boolean, message = ""): string | null {
    if (all) this.index = new Map([...this.working].filter(([p]) => !isIgnored(p)));
    if (diffMaps(this.head, this.index, { withPatch: false }).length === 0) return null;
    this.head = new Map(this.index);
    this.headSha = shortSha();
    this.lastSubject = message.split(/\r?\n/)[0]?.trim() || this.lastSubject;
    this.busy = null;
    this.ahead += 1;
    return this.headSha;
  }

  init(): void {
    this.isRepo = true;
    const tracked = [...this.working].filter(([p]) => !isIgnored(p));
    this.head = new Map(tracked);
    this.index = new Map(tracked);
    this.branch = "main";
    this.defaultBranch = "main";
    this.headSha = shortSha();
    this.branches = [{ name: "main", current: true, remote: false }];
  }

  checkout(branch: string): void {
    this.branch = branch;
    this.branches = this.branches.map((b) => ({ ...b, current: b.name === branch }));
    this.upstream = this.branches.find((b) => b.name === branch)?.upstream ?? null;
    this.ahead = 0;
    this.behind = 0;
  }

  private pathsOrAll(paths: string[]): string[] {
    if (paths.length > 0) return paths;
    return [...new Set([...this.head.keys(), ...this.index.keys(), ...this.working.keys()])].filter((p) => !isIgnored(p));
  }
}

function change(before: VFile | undefined, after: VFile | undefined): ChangeKind | null {
  if (sameFile(before, after)) return null;
  if (!before) return "added";
  if (!after) return "deleted";
  return "modified";
}

function setOrDelete(map: FileMap, path: string, file: VFile | undefined): void {
  if (file) map.set(path, file);
  else map.delete(path);
}
