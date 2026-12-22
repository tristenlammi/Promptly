import { structuredPatch } from "diff";
import type { ChangeKind, FileDiff } from "@/protocol";

/** One file in the mock's virtual folders. Never mutated: a change replaces it. */
export type VFile =
  | { kind: "text"; text: string }
  | { kind: "image"; base64: string; mime: string }
  | { kind: "binary"; size: number };

export function sameFile(a: VFile | undefined, b: VFile | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "text" && b.kind === "text") return a.text === b.text;
  if (a.kind === "image" && b.kind === "image") return a.base64 === b.base64;
  if (a.kind === "binary" && b.kind === "binary") return a.size === b.size;
  return false;
}

export function fileSize(f: VFile): number {
  if (f.kind === "text") return new TextEncoder().encode(f.text).length;
  if (f.kind === "image") return Math.floor((f.base64.length * 3) / 4);
  return f.size;
}

/** A git-style unified diff of one file, and its line counts. */
export function unifiedDiff(
  oldPath: string,
  newPath: string,
  before: string | null,
  after: string | null,
): { patch: string; added: number; removed: number } {
  const p = structuredPatch(oldPath, newPath, before ?? "", after ?? "", undefined, undefined, { context: 3 });
  const head = [`diff --git a/${oldPath} b/${newPath}`];
  if (before === null) head.push("new file mode 100644");
  if (after === null) head.push("deleted file mode 100644");
  if (oldPath !== newPath) head.push(`rename from ${oldPath}`, `rename to ${newPath}`);
  head.push(before === null ? "--- /dev/null" : `--- a/${oldPath}`);
  head.push(after === null ? "+++ /dev/null" : `+++ b/${newPath}`);
  let added = 0;
  let removed = 0;
  const body: string[] = [];
  for (const h of p.hunks) {
    body.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`);
    for (const line of h.lines) {
      if (line.startsWith("+")) added++;
      else if (line.startsWith("-")) removed++;
      body.push(line);
    }
  }
  if (body.length === 0) return { patch: "", added: 0, removed: 0 };
  return { patch: [...head, ...body].join("\n") + "\n", added, removed };
}

/** The change from `before` to `after` of one file, or `null` when nothing changed. */
export function fileDiff(
  path: string,
  before: VFile | undefined,
  after: VFile | undefined,
  options: { oldPath?: string; withPatch?: boolean } = {},
): FileDiff | null {
  const oldPath = options.oldPath ?? path;
  if (oldPath === path && sameFile(before, after)) return null;
  if (!before && !after) return null;
  const change: ChangeKind = !before ? "added" : !after ? "deleted" : oldPath !== path ? "renamed" : "modified";
  const binary = (before !== undefined && before.kind !== "text") || (after !== undefined && after.kind !== "text");
  const diff: FileDiff = { path, change, added: 0, removed: 0, binary, patch: null };
  if (oldPath !== path) diff.old_path = oldPath;
  if (binary) return diff;
  const b = before && before.kind === "text" ? before.text : null;
  const a = after && after.kind === "text" ? after.text : null;
  const u = unifiedDiff(oldPath, path, b, a);
  diff.added = u.added;
  diff.removed = u.removed;
  diff.patch = options.withPatch === false ? null : u.patch;
  return diff;
}

/** Every change between two file maps, sorted by path. */
export function diffMaps(
  before: ReadonlyMap<string, VFile>,
  after: ReadonlyMap<string, VFile>,
  options: { path?: string | null; withPatch?: boolean; skip?: (path: string) => boolean } = {},
): FileDiff[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  const out: FileDiff[] = [];
  for (const p of [...paths].sort()) {
    if (options.path && p !== options.path) continue;
    if (options.skip?.(p)) continue;
    const d = fileDiff(p, before.get(p), after.get(p), { withPatch: options.withPatch ?? true });
    if (d) out.push(d);
  }
  return out;
}
