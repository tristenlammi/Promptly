/** Small formatters shared by every feature. */

const rtf = typeof Intl !== "undefined" ? new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }) : null;

/** "now", "5m", "3h", "2d", "Mar 4": short, for lists. */
export function shortAgo(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "5 minutes ago": for tooltips and details. */
export function longAgo(ms: number, now = Date.now()): string {
  const s = Math.round((ms - now) / 1000);
  const abs = Math.abs(s);
  if (!rtf) return new Date(ms).toLocaleString();
  if (abs < 60) return rtf.format(s, "second");
  if (abs < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(s / 3600), "hour");
  return rtf.format(Math.round(s / 86400), "day");
}

/** When a limit resets: "resets now", "resets in 12 min", "resets in 3 h", "resets Tue, Mar 4". */
export function resetsIn(at: number | null | undefined, now = Date.now()): string {
  if (!at) return "";
  const mins = Math.round((at - now) / 60_000);
  if (mins <= 0) return "resets now";
  if (mins < 60) return `resets in ${mins} min`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `resets in ${hours} h`;
  return `resets ${new Date(at).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}`;
}

/** "1.2s", "340ms", "2m 05s". */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${String(s).padStart(2, "0")}s`;
}

/** "950", "12.3k", "1.2M". */
export function compactNumber(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** "$0.42". */
export function usd(n: number): string {
  return n < 0.01 && n > 0 ? "<$0.01" : `$${n.toFixed(2)}`;
}

/** "12 KB". */
export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Shows a path under the home folder as "~/...". Works with either slash. */
export function tildePath(path: string, home: string | null | undefined): string {
  if (!home) return path;
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const p = norm(path);
  const h = norm(home);
  if (p === h) return "~";
  if (p.toLowerCase().startsWith(`${h.toLowerCase()}/`)) return `~${p.slice(h.length)}`;
  return path;
}

/** The last part of a path. */
export function basename(path: string): string {
  const parts = path.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || path;
}

/** "file" or "files". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * A path as it reads inside `root`: `src/ui/hud.ts` for a file under the folder, the path
 * unchanged for one elsewhere. A helper works in a copy of the project kept under the app's
 * own data folder; shown whole, its paths read as if the work were happening somewhere else.
 */
export function withinFolder(path: string, root: string | null | undefined): string {
  if (!root) return path;
  // Agents write Windows paths every which way: `C:\a\b`, `C:/a/b`, `/C:/a/b`.
  const plain = (s: string) => s.replace(/\\/g, "/").replace(/^\/(?=[A-Za-z]:)/, "");
  const p = plain(path);
  const r = plain(root).replace(/\/+$/, "");
  if (!r) return path;
  if (p.toLowerCase() === r.toLowerCase()) return ".";
  return p.toLowerCase().startsWith(`${r.toLowerCase()}/`) ? p.slice(r.length + 1) : path;
}
