/**
 * What the desktop shell gives the page: copied from `app/shell/pp-shell.d.ts` (keep the two
 * the same). Both objects are set before any of the page's scripts run, and only in the
 * desktop app on the app's own origin. In a plain browser tab neither exists.
 *
 * Every method returns a Promise. A refused call rejects with a plain sentence (a string)
 * that can be shown to the person as it is.
 */

export interface PpEngineAddress {
  /** `ws://127.0.0.1:<port>/ws?token=<token>`. The token is secret: never log or show it. */
  readonly url: string;
}

export interface PpShellInfo {
  /** The app's version, e.g. "0.1.0". */
  version: string;
  platform: "windows" | "linux" | "macos";
}

/** The app's browser: a window of its own, with its own sign-ins, apart from the app's page. */
export interface PpBrowser {
  /** Goes to an `http`/`https` address (opening the window if need be) and resolves with what
   *  the page holds, as text for an agent. Rejects with a sentence when it cannot. */
  open(url: string): Promise<string>;
  /** Does one thing in the page: "snapshot", "click", "type", "back" or "screenshot" (which
   *  resolves with a `data:image` address). Password fields are never typed into. */
  drive(op: string, args?: { target?: string; text?: string; submit?: boolean }): Promise<string>;
  state(): Promise<{ open: boolean; url: string | null; title: string | null }>;
  /** Brings the window forward. False when there is none. */
  show(): Promise<boolean>;
}

/** Where the Promptly side of the window stands: the person's own Promptly server, shown over
 *  this page below its top strip. */
export interface PpPromptlyState {
  /** The Promptly side is the one showing. */
  showing: boolean;
  /** `none`: no server chosen. Only at `ready` is the server's page to be seen; otherwise this
   *  page says why not. */
  status: "none" | "opening" | "ready" | "unreachable";
  /** The server's address, without `https://`. */
  server: string | null;
  /** While the side is on the sign-in provider's site: whose site that is. */
  signing_in_at: string | null;
  unread: number;
  /** This computer's models in the person's account there. Missing in a shell built before it
   *  was added. */
  lend?: PpLend;
}

/** Where lending this computer's models to the person's Promptly account stands. */
export interface PpLend {
  /** `asking`: the server's page waits for the person's yes and shows the same code. `away`:
   *  the server does not answer, and is tried again by itself. */
  state: "off" | "asking" | "connecting" | "on" | "away";
  code?: string;
  username: string | null;
  /** Why it ended, when it was not ended here. */
  ended: string | null;
  /** The agents on this computer, and whether each one's models are lent. */
  agents: { id: string; name: string; on: boolean; ready: boolean }[];
  /** Opening this computer's projects from the person's other devices. Missing in a shell
   *  built before it was added. */
  projects?: PpProjectsAway;
}

/** Times are in seconds since 1970. */
export interface PpProjectsAway {
  on: boolean;
  devices: { id: string; name: string; allowed: number; used: number }[];
  /** A device that waits for the person's yes. It shows the same code. */
  asking: { id: string; name: string; code: string } | null;
}

/** The Promptly side. Each change is told with the `pp-shell:promptly` event. */
export interface PpPromptly {
  state(): Promise<PpPromptlyState>;
  show(on: boolean): Promise<void>;
  /** Checks a typed address, remembers it and opens it. Rejects with a sentence. */
  connect(address: string): Promise<void>;
  /** Leaves the server and throws away its sign-in on this computer. */
  disconnect(): Promise<void>;
  /** The server's start page. */
  home(): Promise<void>;
  /** Loads the page again; tries a server that was out of reach again. */
  reload(): Promise<void>;
  /** Asks the server to let this computer's models into the person's account, and shows the
   *  page where they say yes. Rejects with a sentence. */
  lend?(): Promise<void>;
  lendEnd?(): Promise<void>;
  /** Lends one agent's models, or stops lending them. */
  lendAgent?(agent: string, on: boolean): Promise<void>;
  /** Lets this computer's projects be opened from the person's Promptly, or not. */
  projects?(on: boolean): Promise<void>;
  /** The answer to the device that is `asking`. */
  answerDevice?(id: string, yes: boolean): Promise<void>;
  removeDevice?(id: string): Promise<void>;
}

/** Where new versions of the app stand. Each change is told with the `pp-shell:update` event. */
export interface PpUpdateState {
  /** `off`: this copy cannot be updated. `by_hand`: there is a newer one that has to be
   *  installed from the server's install page. `refused`: what the server has is not signed by
   *  the app's maker. */
  stage: "off" | "no_server" | "idle" | "looking" | "current" | "absent" | "unreachable" | "by_hand" | "getting" | "ready" | "refused";
  /** The newer version, with `by_hand`, `getting`, `ready` and `refused`. */
  version?: string;
  /** Looks for new versions by itself and installs them when the app starts. */
  auto: boolean;
}

export interface PpUpdate {
  state(): Promise<PpUpdateState>;
  /** Looks now. Resolves when it has looked, and fetched what it found. */
  look(): Promise<void>;
  /** `ready`: quits, installs and opens the app again. `by_hand`: opens the install page in
   *  the browser. Rejects with a sentence. */
  install(): Promise<void>;
  setAuto(on: boolean): Promise<void>;
}

/** THROWAWAY TEST: one tab of the browser side. */
export interface PpWebTab {
  id: number;
  url: string;
  title: string;
  icon: string | null;
  loading: boolean;
  back: boolean;
  forward: boolean;
}

export interface PpWebState {
  showing: boolean;
  /** The Passwords panel is open beside the page. */
  panel: boolean;
  tabs: PpWebTab[];
  active: number | null;
  /** The Passwords extension is loaded. */
  extension: boolean;
  note: string | null;
}

export interface PpBookmark {
  id: string;
  title: string;
  url?: string;
  children?: PpBookmark[];
}

export interface PpShell {
  /** The browser side (see `web.rs`). */
  web?(op: string, args?: { id?: number; text?: string; insets?: { top: number; right: number; bottom: number; left: number } }): Promise<unknown>;
  /** The system's folder dialog. The chosen folder's absolute path, or `null` when cancelled.
   *  Rejects if a folder dialog is already open. */
  pickFolder(): Promise<string | null>;
  /** The system's file dialog. The chosen file's absolute path, or `null` when cancelled.
   *  Missing in a shell built before it was added. */
  pickFile?(): Promise<string | null>;
  /** A system notification (title cut to 80 characters, body to 300). Clicking it brings the
   *  window forward; with `threadId` the page also gets `pp-shell:open-thread`. At most 6 in
   *  30 seconds; more reject. */
  notify(title: string, body: string, threadId?: string | null): Promise<void>;
  /** Opens an `http`/`https` link in the system browser. At most 8 in 10 seconds. */
  openExternal(url: string): Promise<void>;
  /** The unread count: tray tooltip, taskbar dot (Windows), launcher count (Linux). `0` clears it. */
  setBadge(count: number): Promise<void>;
  info(): Promise<PpShellInfo>;
  /** Open the app when the person signs in to the computer. */
  setOpenAtLogin(on: boolean): Promise<void>;
  getOpenAtLogin(): Promise<boolean>;
  /** Stops the engine (every agent and terminal) and quits the app. */
  quit(): Promise<void>;
  /** Writes an error of the page in the app's log. Missing in a shell built before it was added. */
  report?(what: string): Promise<void>;
  /** The app's browser window, for the web. Missing in a shell built before it was added. */
  browser?: PpBrowser;
  /** The Promptly side of the window. Missing in a shell built before it was added. */
  promptly?: PpPromptly;
  /** New versions of the app. Missing in a shell built before it was added. */
  update?: PpUpdate;
}

/** The `detail` of the `pp-shell:open-thread` event. */
export interface PpOpenThreadDetail {
  threadId: string;
}

declare global {
  interface Window {
    readonly __PP_ENGINE__?: PpEngineAddress;
    readonly __PP_SHELL__?: PpShell;
  }
  interface WindowEventMap {
    "pp-shell:promptly": CustomEvent<PpPromptlyState>;
    "pp-shell:update": CustomEvent<PpUpdateState>;
    "pp-shell:web": CustomEvent<PpWebState>;
    "pp-shell:web-key": CustomEvent<string>;
    "pp-shell:open-thread": CustomEvent<PpOpenThreadDetail>;
  }
}

/** The desktop shell, or null in a plain browser tab. */
export function getShell(): PpShell | null {
  return (typeof window !== "undefined" && window.__PP_SHELL__) || null;
}

/** A refusal from the shell (a plain sentence) or anything else, as a sentence to show. */
export function shellError(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return "The desktop app refused.";
}
