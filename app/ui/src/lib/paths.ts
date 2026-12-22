/**
 * The path of `abs` relative to `root` with forward slashes, or null when it is not inside it
 * (or climbs out with ".."). Takes either slash; case-blind for Windows drive paths.
 */
export function relativeInside(root: string, abs: string): string | null {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const r = norm(root);
  const a = norm(abs);
  const windows = /^[a-z]:\//i.test(r);
  const rc = windows ? r.toLowerCase() : r;
  const ac = windows ? a.toLowerCase() : a;
  if (!rc || !ac.startsWith(`${rc}/`)) return null;
  const rel = a.slice(r.length + 1);
  if (!rel || rel.split("/").includes("..")) return null;
  return rel;
}

/**
 * A path as the agent wrote it, made relative to the workspace: forward slashes, no "./".
 * Null for an absolute path outside the workspace.
 */
export function workspaceRelative(path: string, root: string | null | undefined): string | null {
  const p = path.replace(/\\/g, "/").replace(/^\.\//, "");
  const absolute = p.startsWith("/") || /^[a-z]:\//i.test(p);
  if (!absolute) return p;
  return root ? relativeInside(root, p) : null;
}
