import { File, FileCode, FileJson, FileText, Folder, FolderOpen, Image as ImageIcon, Lock, Settings } from "lucide-react";
import type { ReactNode } from "react";

const CODE = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "rs", "py", "go", "java", "kt", "c", "h", "cpp", "hpp", "cs", "rb", "php",
  "swift", "sh", "bash", "ps1", "css", "scss", "html", "vue", "svelte", "sql", "lua", "zig",
]);
const TEXT = new Set(["md", "mdx", "txt", "rst", "log"]);
const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp", "avif"]);
const CONFIG = new Set(["toml", "yaml", "yml", "ini", "env", "lock", "gitignore", "editorconfig"]);

/** A simple icon for a file or folder, by name. Kept to a few shapes on purpose. */
export function entryIcon(name: string, isDir: boolean, open = false): ReactNode {
  if (isDir) return open ? <FolderOpen /> : <Folder />;
  const lower = name.toLowerCase();
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : lower;
  if (lower === "package-lock.json" || lower === "cargo.lock") return <Lock />;
  if (ext === "json" || ext === "jsonc") return <FileJson />;
  if (CODE.has(ext)) return <FileCode />;
  if (TEXT.has(ext)) return <FileText />;
  if (IMAGE.has(ext)) return <ImageIcon />;
  if (CONFIG.has(ext) || lower.startsWith(".")) return <Settings />;
  return <File />;
}
