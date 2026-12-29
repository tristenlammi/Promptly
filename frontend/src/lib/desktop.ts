/**
 * Promptly inside an installed desktop app (Promptly for Windows, `app/shell/`).
 *
 * Inside that app this page runs in a web view that refuses the web
 * notification permission, so `Notification` and web push do nothing there.
 * The app offers the page a handful of harmless calls instead (its "bridge":
 * `app/shell/src-tauri/src/promptly/bridge.rs`): its version, a toast, an unread number,
 * a link opened in the normal browser. This is the page's side of them.
 *
 * Everything here is safe in an ordinary browser: nothing throws, and every
 * call answers "not the desktop app" (null / false) when the bridge isn't
 * there or doesn't answer like Promptly's.
 */

export interface DesktopInfo {
  app: "promptly-desktop";
  version: string;
  os: string;
  /** Goes up when the app learns new calls. 2: a toast can carry where to go. */
  bridge: number;
  /** Projects is turned on in the app, which has the switch to it itself. */
  projects: boolean;
  /** The app has the vault itself and can lay it over this page (bridge 3). */
  vault: boolean;
}

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

function bridge(): Invoke | null {
  try {
    if (typeof window === "undefined") return null;
    const t = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: unknown } }).__TAURI_INTERNALS__;
    if (!t || typeof t.invoke !== "function") return null;
    return (cmd, args) => (t.invoke as Invoke).call(t, cmd, args);
  } catch {
    return null;
  }
}

/** Never rejects: a call that fails or isn't there gives null. */
async function call(cmd: string, args?: Record<string, unknown>): Promise<{ value: unknown } | null> {
  const invoke = bridge();
  if (!invoke) return null;
  try {
    return { value: await invoke(cmd, args) };
  } catch {
    return null;
  }
}

let asked: Promise<DesktopInfo | null> | null = null;
let known: DesktopInfo | null | undefined;

/** The desktop app this page is running in, or null in a browser. Asked once. */
export function desktopInfo(): Promise<DesktopInfo | null> {
  if (!asked) {
    asked = call("desktop_info").then((r) => {
      const v = r?.value as Partial<DesktopInfo> | null | undefined;
      known = v && v.app === "promptly-desktop" && typeof v.bridge === "number" ? { app: "promptly-desktop", version: String(v.version ?? ""), os: String(v.os ?? ""), bridge: v.bridge, projects: v.projects === true, vault: v.bridge >= 3 && v.vault === true } : null;
      return known;
    });
  }
  return asked;
}

/** What `desktopInfo` found, if it has answered yet (undefined: not yet). */
export function desktopInfoNow(): DesktopInfo | null | undefined {
  return known;
}

/** Tests only: forget what was found. */
export function resetDesktopForTests(): void {
  asked = null;
  known = undefined;
}

/**
 * Where a notification leads, as a path inside this Promptly and nothing
 * else: "/rooms/r/1?x=1". An address on another site, a `//host` path, a
 * `javascript:` link or anything odd gives null (the toast then just brings
 * the window forward). The app checks again on its side.
 */
export function inAppPath(url: unknown, origin: string = typeof window !== "undefined" ? window.location.origin : ""): string | null {
  if (typeof url !== "string" || !url || url.length > 512) return null;
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    if (c < 0x20 || c === 0x7f || c === 0x5c) return null;
  }
  try {
    const base = new URL(origin);
    const to = new URL(url, base);
    if (to.origin !== base.origin || (to.protocol !== "https:" && to.protocol !== "http:")) return null;
    const path = to.pathname + to.search + to.hash;
    return path.startsWith("/") && !path.startsWith("//") && path.length <= 512 ? path : null;
  } catch {
    return null;
  }
}

/** Show a toast through the app. False in a browser, or if it couldn't be shown. */
export async function desktopNotify(note: { title: string; body?: string; url?: string | null; silent?: boolean }): Promise<boolean> {
  const info = await desktopInfo();
  if (!info || !note.title.trim()) return false;
  const args: Record<string, unknown> = { title: note.title, body: note.body ?? "" };
  const path = info.bridge >= 2 ? inAppPath(note.url) : null;
  if (path) args.path = path;
  if (note.silent) args.silent = true;
  return (await call("desktop_notify", args)) !== null;
}

/** The unread number on the taskbar button and the tray icon (0 clears it). */
export async function desktopBadge(count: number): Promise<boolean> {
  if (!(await desktopInfo())) return false;
  const n = Math.max(0, Math.min(Math.floor(Number(count) || 0), 100000));
  return (await call("desktop_badge", { count: n })) !== null;
}

/** What this page wears, for the row the app draws above it, and whether the dock shows names,
 *  so that the app's own dock does as this one. An older app has no such call. */
let look: { dark?: boolean; colours?: object; names?: boolean } = {};
export async function desktopLook(part: typeof look): Promise<boolean> {
  look = { ...look, ...part };
  if (!(await desktopInfo())) return false;
  return (await call("desktop_look", { look })) !== null;
}

/** Room for this page's own menus around the app's vault, in CSS pixels. */
export interface VaultRoom {
  left: number;
  top: number;
  bottom: number;
  /** This page is dark now: the vault then is too. */
  dark: boolean;
}

/** Tells the app where its vault lies over this page (`null`: not now). The first call, even
 *  with null, also says this Promptly has a place for it, so /passwords comes here. */
export async function desktopVault(room: VaultRoom | null, at?: string): Promise<boolean> {
  if (!(await desktopInfo())?.vault) return false;
  const px = window.devicePixelRatio || 1;
  const args = room ? { room: { left: room.left * px, top: room.top * px, bottom: room.bottom * px, dark: room.dark }, at: at || null } : { room: null, at: null };
  return (await call("desktop_vault", args)) !== null;
}

/** Whoever was signed in here no longer is: the app locks its vault. */
export async function desktopVaultLeft(): Promise<void> {
  if ((await desktopInfo())?.vault) await call("desktop_vault", { room: null, at: null, left: true });
}

/** Opens the app's own settings, at the browser's or at Projects' (bridge 4). False where there
 *  is no such call: a browser, or an older app. */
export async function desktopSettings(place: "browser" | "projects"): Promise<boolean> {
  if (((await desktopInfo())?.bridge ?? 0) < 4) return false;
  return (await call("desktop_settings", { place })) !== null;
}

const DEVICE_KEY = "promptly.desktop.device";
const DEVICE_ID = /^[0-9a-f]{32}$/;
let memoryDevice: string | null = null;

/** This install's own id for its row in the device list (made up here, kept
 *  in the app's own browser profile). Not a secret: only its owner's
 *  sign-in can use it. */
export function desktopDeviceId(): string {
  try {
    const saved = window.localStorage.getItem(DEVICE_KEY);
    if (saved && DEVICE_ID.test(saved)) return saved;
  } catch {
    /* no storage: one for this page */
  }
  if (!memoryDevice) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    memoryDevice = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  try {
    window.localStorage.setItem(DEVICE_KEY, memoryDevice);
  } catch {
    /* fine */
  }
  return memoryDevice;
}

/** The app's side of "a toast was clicked": it calls this with the toast's
 *  path so the page can go there without a reload. */
const OPEN_HOOK = "__promptlyDesktopOpen";

/** Let the app send the page somewhere when a toast is clicked. Returns the undo. */
export function onDesktopOpen(go: (path: string) => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const w = window as unknown as Record<string, unknown>;
  const hook = (path: unknown): boolean => {
    const safe = inAppPath(path);
    if (!safe) return false;
    try {
      go(safe);
      return true;
    } catch {
      return false;
    }
  };
  w[OPEN_HOOK] = hook;
  return () => {
    if (w[OPEN_HOOK] === hook) delete w[OPEN_HOOK];
  };
}
