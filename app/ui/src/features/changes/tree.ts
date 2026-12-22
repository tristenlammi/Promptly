import type { FileDiff } from "@/protocol";

/** One line of the file list: a folder (tree view only) or a file. */
export type ListEntry =
  | { type: "dir"; path: string; name: string; depth: number; added: number; removed: number; count: number }
  | { type: "file"; path: string; name: string; dir: string; depth: number; file: FileDiff };

/** Files whose path holds every word of the filter (any order, any case). */
export function filterFiles(files: FileDiff[], filter: string): FileDiff[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return files;
  return files.filter((f) => {
    const hay = `${f.old_path ?? ""} ${f.path}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The flat list: files sorted by path, each with its folder beside it. */
export function flatEntries(files: FileDiff[]): ListEntry[] {
  return [...files]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((f) => ({ type: "file", path: f.path, name: nameOf(f.path), dir: dirOf(f.path), depth: 0, file: f }));
}

interface Node {
  name: string;
  path: string;
  dirs: Map<string, Node>;
  files: FileDiff[];
}

/**
 * The tree: folders first then files, each level sorted by name; a folder with one folder and
 * no files inside is joined with it ("src/lib"). Collapsed folders hide what is under them.
 */
export function treeEntries(files: FileDiff[], collapsed: ReadonlySet<string>): ListEntry[] {
  const root: Node = { name: "", path: "", dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split("/");
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const name = parts[i]!;
      let next = node.dirs.get(name);
      if (!next) {
        next = { name, path: parts.slice(0, i + 1).join("/"), dirs: new Map(), files: [] };
        node.dirs.set(name, next);
      }
      node = next;
    }
    node.files.push(f);
  }
  const out: ListEntry[] = [];
  const totals = (n: Node): { added: number; removed: number; count: number } => {
    let added = 0;
    let removed = 0;
    let count = 0;
    for (const f of n.files) {
      added += f.added;
      removed += f.removed;
      count++;
    }
    for (const d of n.dirs.values()) {
      const t = totals(d);
      added += t.added;
      removed += t.removed;
      count += t.count;
    }
    return { added, removed, count };
  };
  const walk = (n: Node, depth: number) => {
    for (const d of [...n.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      let node = d;
      let name = d.name;
      while (node.files.length === 0 && node.dirs.size === 1) {
        const only = [...node.dirs.values()][0]!;
        name = `${name}/${only.name}`;
        node = only;
      }
      out.push({ type: "dir", path: node.path, name, depth, ...totals(node) });
      if (!collapsed.has(node.path)) walk(node, depth + 1);
    }
    for (const f of [...n.files].sort((a, b) => a.path.localeCompare(b.path)))
      out.push({ type: "file", path: f.path, name: nameOf(f.path), dir: dirOf(f.path), depth, file: f });
  };
  walk(root, 0);
  return out;
}

/** The files in the order the list shows them (what the diff follows). */
export function orderedFiles(entries: ListEntry[]): FileDiff[] {
  return entries.flatMap((e) => (e.type === "file" ? [e.file] : []));
}
