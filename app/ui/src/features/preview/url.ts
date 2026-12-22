/*
 * Which addresses the Preview panel will load. A page loaded in the app's window is inside
 * the app, so only the person's own machine is allowed: http on `localhost` or `127.0.0.1`.
 */

export type UrlCheck = { ok: true; url: string } | { ok: false; reason: string };

export const ALLOWED_HOSTS = ["localhost", "127.0.0.1"] as const;

const REFUSED =
  "Only addresses on this computer can be shown here: http://localhost or http://127.0.0.1, with the port of your dev server.";

/** "5173", ":5173", "localhost:5173/x" and "127.0.0.1" are completed to a full address. */
function complete(raw: string): string {
  if (/^:?\d{2,5}(\/.*)?$/.test(raw)) return `http://localhost:${raw.replace(/^:/, "")}`;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?([/?#].*)?$/i.test(raw)) return `http://${raw}`;
  return raw;
}

/** The app's own origin (in a development build the UI is itself served from localhost). */
function ownOrigin(): string | null {
  return typeof window !== "undefined" ? window.location.origin : null;
}

/**
 * True when `u` is the app itself: its origin, or the same port under the other loopback name.
 * Framed with `allow-scripts allow-same-origin`, the app's own origin could lift the sandbox.
 */
function isAppItself(u: URL, appOrigin: string | null): boolean {
  if (!appOrigin) return false;
  let app: URL;
  try {
    app = new URL(appOrigin);
  } catch {
    return false;
  }
  if (u.origin === app.origin) return true;
  const loop = (h: string) => (ALLOWED_HOSTS as readonly string[]).includes(h);
  const port = (x: URL) => x.port || (x.protocol === "https:" ? "443" : "80");
  return app.protocol === "http:" && loop(app.hostname) && loop(u.hostname) && port(app) === port(u);
}

/**
 * Checks what the person typed. On success `url` is the normalised address; otherwise `reason`
 * is a sentence for the person. `appOrigin` is the app's own (default: this page's), which is
 * never framed.
 */
export function checkPreviewUrl(input: string, appOrigin: string | null = ownOrigin()): UrlCheck {
  const raw = input.trim();
  if (!raw) return { ok: false, reason: "Type the address of your running app, for example http://localhost:5173." };
  let u: URL;
  try {
    u = new URL(complete(raw));
  } catch {
    return { ok: false, reason: "That is not an address. Try something like http://localhost:5173." };
  }
  if (u.protocol !== "http:") return { ok: false, reason: REFUSED };
  if (u.username || u.password) return { ok: false, reason: "An address with a user name or password in it can't be shown here." };
  if (!(ALLOWED_HOSTS as readonly string[]).includes(u.hostname)) return { ok: false, reason: REFUSED };
  if (u.port === "0") return { ok: false, reason: "That port can't be used." };
  if (isAppItself(u, appOrigin))
    return { ok: false, reason: "That is the address of this app itself, so it can't be shown inside it. Use your dev server's port." };
  return { ok: true, url: u.href };
}

/** Whether the address may be framed. */
export function isPreviewable(url: string): boolean {
  return checkPreviewUrl(url).ok;
}

/** An address that can at least be opened in the system browser (http or https). */
export function isWebUrl(input: string): boolean {
  try {
    const u = new URL(input.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * What the person typed, as an address on the web: "example.com/x" and "https://example.com".
 * `null` for anything else, an address on this computer included (that is the preview's).
 */
export function webAddress(input: string): string | null {
  const raw = input.trim();
  if (!raw || /\s/.test(raw)) return null;
  const full = /^https?:\/\//i.test(raw) ? raw : /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#].*)?$/i.test(raw) ? `https://${raw}` : null;
  if (!full) return null;
  let u: URL;
  try {
    u = new URL(full);
  } catch {
    return null;
  }
  if (u.username || u.password) return null;
  if ((ALLOWED_HOSTS as readonly string[]).includes(u.hostname)) return null;
  return u.href;
}

/** Ports that dev servers commonly use, offered as shortcuts. */
export const COMMON_PORTS = [3000, 5173, 8080, 4321, 8000] as const;

export function localUrl(port: number): string {
  return `http://localhost:${port}/`;
}

/** What to show for an address: no scheme, no trailing slash for a bare origin. */
export function shortUrl(url: string): string {
  return url.replace(/^http:\/\//, "").replace(/\/$/, "");
}
