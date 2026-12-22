import type { FileEntry, GrepMatch, MethodName } from "@/protocol";
import { fuzzyScore } from "../fuzzy";
import { workspaceChanged } from "../notify";
import { fileSize } from "../patch";
import { isIgnored } from "../workspace";
import { checkPath, fail, workspaceOf, type HandlerContext, type HandlerGroup } from "./common";

type FileMethods = Extract<MethodName, `files.${string}`>;

/** What `files.read` sends at most, like the engine. */
const MAX_TEXT = 2 * 1024 * 1024;

/** The engine's `text_mime`: by extension, else none. */
function textMime(path: string): string | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "md" || ext === "markdown") return "text/markdown";
  if (ext === "json") return "application/json";
  if (ext === "html" || ext === "htm") return "text/html";
  if (ext === "css") return "text/css";
  if (["js", "mjs", "cjs"].includes(ext)) return "text/javascript";
  if (["ts", "tsx", "rs", "py", "go", "java", "c", "h", "cpp", "toml", "yaml", "yml", "sh", "txt", "lock", "xml"].includes(ext)) return "text/plain";
  return null;
}

export function fileHandlers(ctx: HandlerContext): HandlerGroup<FileMethods> {
  return {
    "files.list": (p) => {
      const ws = workspaceOf(ctx, p.workspace);
      const dir = checkPath(p.path);
      if (!ws.hasDir(dir)) fail("not_found", `There is no folder called ${dir}.`);
      return { entries: ws.list(dir) };
    },
    "files.read": (p) => {
      const ws = workspaceOf(ctx, p.workspace);
      const path = checkPath(p.path);
      const f = ws.read(path) ?? fail("not_found", `There is no file called ${path}.`);
      ws.touch(path);
      const size = fileSize(f);
      if (f.kind === "image") return { path, text: null, data_base64: f.base64, mime: f.mime, size, binary: true, truncated: false };
      if (f.kind === "binary") return { path, text: null, data_base64: null, mime: null, size, binary: true, truncated: false };
      // A vector picture is also text, so it can be edited as text (as the engine sends it).
      if (path.toLowerCase().endsWith(".svg")) {
        const data = btoa(String.fromCharCode(...new TextEncoder().encode(f.text)));
        return { path, text: f.text, data_base64: data, mime: "image/svg+xml", size, binary: false, truncated: false };
      }
      const truncated = f.text.length > MAX_TEXT;
      return { path, text: truncated ? f.text.slice(0, MAX_TEXT) : f.text, data_base64: null, mime: textMime(path), size, binary: false, truncated };
    },
    "files.write": (p) => {
      const ws = workspaceOf(ctx, p.workspace);
      const path = checkPath(p.path);
      if (!path || (ws.hasDir(path) && !ws.read(path))) fail("invalid", "That is a folder, not a file.");
      ws.write(path, { kind: "text", text: p.text });
      workspaceChanged(ctx, ws, [path]);
      return {};
    },
    "files.search": (p) => {
      const ws = workspaceOf(ctx, p.workspace);
      const limit = Math.max(1, Math.min(p.limit ?? 50, 500));
      const files = [...ws.working.keys()].filter((x) => !isIgnored(x));
      const candidates = p.include_dirs ? [...ws.dirs().filter((d) => !isIgnored(d)), ...files] : files;
      const entry = (path: string): FileEntry => {
        const f = ws.read(path);
        return { name: path.split("/").pop() ?? path, path, is_dir: !f, size: f ? fileSize(f) : null, ignored: false };
      };
      if (!p.query.trim()) {
        const recent = ws.recent.filter((x) => ws.read(x) && !isIgnored(x));
        const rest = files.filter((x) => !recent.includes(x));
        return { entries: [...recent, ...rest].slice(0, limit).map(entry) };
      }
      const scored = candidates
        .map((path) => ({ path, score: fuzzyScore(p.query, path) }))
        .filter((x): x is { path: string; score: number } => x.score !== null)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
      return { entries: scored.map((x) => entry(x.path)) };
    },
    "files.grep": (p) => {
      const ws = workspaceOf(ctx, p.workspace);
      if (!p.query) fail("invalid", "Type something to search for.");
      const limit = Math.max(1, Math.min(p.limit ?? 200, 2000));
      let test: (line: string) => boolean;
      if (p.regex) {
        let re: RegExp;
        try {
          re = new RegExp(p.query, p.case_sensitive ? "" : "i");
        } catch {
          fail("invalid", "That is not a valid regular expression.");
        }
        test = (line) => re.test(line);
      } else {
        const q = p.case_sensitive ? p.query : p.query.toLowerCase();
        test = (line) => (p.case_sensitive ? line : line.toLowerCase()).includes(q);
      }
      const matches: GrepMatch[] = [];
      let truncated = false;
      for (const [path, f] of [...ws.working].sort(([a], [b]) => a.localeCompare(b))) {
        // The engine skips files larger than 2 MB.
        if (f.kind !== "text" || isIgnored(path) || f.text.length > MAX_TEXT) continue;
        const lines = f.text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i] ?? "";
          if (!test(line)) continue;
          if (matches.length >= limit) {
            truncated = true;
            break;
          }
          matches.push({ path, line: i + 1, text: line });
        }
        if (truncated) break;
      }
      return { matches, truncated };
    },
    "files.open": (p) => {
      const ws = workspaceOf(ctx, p.workspace);
      const path = checkPath(p.path);
      if (path && !ws.read(path) && !ws.hasDir(path)) fail("not_found", `There is no file called ${path}.`);
      if (!["editor", "file_manager", "default"].includes(p.with)) fail("invalid", `"${p.with}" is not a way to open a file. Use editor, file_manager or default.`);
      if (p.with === "editor" && !p.editor?.trim()) fail("invalid", "No editor is chosen yet. Pick one in Settings.");
      return {};
    },
    "files.watch": (p) => {
      workspaceOf(ctx, p.workspace);
      return {};
    },
    "files.unwatch": () => ({}),
  };
}
