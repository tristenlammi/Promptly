// What the desktop shell gives the page, for the UI to copy (no npm dependency needed).
//
// Both objects are set before any of the page's scripts run, and only in the desktop app on
// the app's own origin. In a plain browser tab (development) neither exists: check for
// `window.__PP_SHELL__` before using it, and get the engine's address some other way.
//
// Every method returns a Promise. A refused call rejects with a plain sentence (a string)
// that can be shown to the person as it is.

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
   *  resolves with a `data:image` address; with a target, of that one thing). Password fields are never typed into. */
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
  /** The sides that are in a window of their own (`apart.rs`). */
  apart?: ("promptly" | "browser" | "projects")[];
  /** How large each side is shown, in percent (`sizes.rs`). */
  sizes?: { promptly: number; projects: number; browser: number };
  /** The scale of the screen this page is on, without the page's own size. */
  scale?: number | null;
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
  /** Missing in a shell built before it was added. */
  booking?: PpBooking;
}

/** Booking appointments on this computer, for the person's Promptly account. */
export interface PpBooking {
  /** This app can do it at all. */
  can: boolean;
  on: boolean;
  /** It may sign in with what is saved in Passwords. */
  logins: boolean;
  /** Something is being booked now. */
  working: boolean;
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
  /** Booking appointments. "on" and "logins" (`{ on }`) are its switches, "show" brings its window
   *  forward, "forget" deletes its cookies. Rejects with a sentence. */
  booking?(op: "on" | "logins" | "show" | "forget", args?: { on: boolean }): Promise<void>;
  /** Lets this computer's projects be opened from the person's Promptly, or not. */
  projects?(on: boolean): Promise<void>;
  /** The answer to the device that is `asking`. */
  answerDevice?(id: string, yes: boolean): Promise<void>;
  removeDevice?(id: string): Promise<void>;
  /** The other computers' projects. "begin" (once, as the page starts: ends what it had open)
   *  answers with {@link PpPlaces}, told again with `pp-shell:there` when they change; "say", "look", "close" and "answer" are for a connection by
   *  its `id`; "may_let_back" and "let_back": that `computer`, which let this one in,
   *  opens this one's projects in turn. */
  there?(op: string, args?: Record<string, unknown>): Promise<unknown>;
  /** Connects to one. `ask`: the person wants in, so it may ask there about this computer. */
  openThere?(computer: string, ask: boolean, on: (said: PpSaid) => void): Promise<number>;
}

/** The projects of the person's other computers. Times are ISO dates. */
export interface PpPlaces {
  /** What this computer is called. */
  here: string;
  /** False: the server can't be reached, so nothing is known of any. */
  up: boolean;
  /** `known`: opened from this computer before. */
  computers: { id: string; name: string; page: string; known: boolean }[];
  /** `seen` null: it is on, but does not let its projects be opened. */
  asleep: { id: string; name: string; seen: string | null; known: boolean }[];
}

/** What comes of a connection to one of them; `closed` last, with why. */
export type PpSaid =
  | { asking: string }
  | { open: { met: boolean } }
  | { text: string }
  | { door: { asking?: PpAtTheDoor | null } | null }
  | { closed: string };

/** A device that asks at that computer whether it may open its projects. */
export interface PpAtTheDoor {
  id: string;
  name: string;
  code: string;
  device: string;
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

export interface PpShell {
  /** The system's folder dialog. Resolves to the chosen folder's absolute path, or `null`
   *  when the person cancels. Rejects if a folder dialog is already open. */
  pickFolder(): Promise<string | null>;

  /** A system notification. The title is cut to 80 characters and the body to 300 (one
   *  line each). Clicking it brings the window forward; with `threadId` (letters, digits,
   *  `-` and `_`, up to 128; any other id is ignored) the page also gets a `pp-shell:open-thread` event on `window`.
   *  At most 6 in 30 seconds; more reject. */
  notify(title: string, body: string, threadId?: string | null): Promise<void>;

  /** Opens an `http`/`https` link in the system browser. Anything else rejects. At most 8 in
   *  10 seconds. (A plain link the person clicks that would take the whole window away
   *  opens in the browser by itself.) */
  openExternal(url: string): Promise<void>;

  /** The unread count: the tray's tooltip, a dot on the taskbar button (Windows), the
   *  launcher's count where the Linux desktop has one. `0` clears it. */
  setBadge(count: number): Promise<void>;

  info(): Promise<PpShellInfo>;

  /** Open the app when the person signs in to the computer. */
  setOpenAtLogin(on: boolean): Promise<void>;
  getOpenAtLogin(): Promise<boolean>;

  /** Stops the engine (every agent and terminal) and quits the app. */
  quit(): Promise<void>;
  /** Writes an error of the page in the app's log. Missing in a shell built before it was added. */
  report?(what: string): Promise<void>;
  /** Shows a side larger or smaller, one step, or at 100% again (without `up`). */
  size?(side: "promptly" | "browser" | "projects", up?: boolean): Promise<void>;
  /** A picture of a piece of this page as it is on screen, in the page's own pixels, as a
   *  `data:image` address, drawn `scale` times as large. Rejects where the system cannot. Missing in a shell built before it
   *  was added. */
  capture?(x: number, y: number, width: number, height: number, scale?: number): Promise<string>;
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
    /** "Browser" or "Projects" was pressed in Promptly's own Settings: show the app's. */
    "pp-shell:settings": CustomEvent<"browser" | "projects" | "general">;
    /** Null: nobody is signed in any more, and what was kept of the others goes. */
    "pp-shell:there": CustomEvent<PpPlaces | null>;
    "pp-shell:open-thread": CustomEvent<PpOpenThreadDetail>;
  }
}
