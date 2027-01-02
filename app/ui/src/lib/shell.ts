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
  /** Projects is turned on. Off, the app's own page is only its settings. Missing in a shell built
   *  before it was added, where it always is on. */
  projects_on?: boolean;
  /** This computer's models in the person's account there. Missing in a shell built before it
   *  was added. */
  lend?: PpLend;
  /** The sides that are in a window of their own. Missing in a shell built before it was added. */
  apart?: ("promptly" | "browser" | "projects")[];
  /** The colours the page there wears, as it said: `{ dark, colours }`. Not from an older Promptly. */
  look?: { dark?: unknown; colours?: unknown; /** Whether its dock shows names. */ names?: unknown } | null;
  /** How large each side is shown, in percent. Missing in a shell built before it was added. */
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
  /** Turns Projects on or off. */
  useProjects?(on: boolean): Promise<void>;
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

/** One tab of the browser side (`web/tabs.rs`). */
export interface PpWebTab {
  id: number;
  url: string;
  title: string;
  /** Which of the person's Promptly apps it was opened as. */
  app?: string | null;
  /** Stays on its own site and is always loaded. */
  pinned: boolean;
  group: number | null;
  loading: boolean;
  back: boolean;
  forward: boolean;
  /** It is playing something. */
  sound: boolean;
  muted: boolean;
  /** Out of memory: its page is loaded when it is looked at. */
  asleep: boolean;
  /** The chat it belongs to, by itself or with its group. */
  place?: string | null;
  /** An agent is using it. */
  at_work?: boolean;
  /** A part of the person's Promptly that no agent is shown. */
  private?: boolean;
  /** Why its page is not there. */
  trouble?: PpTrouble | null;
  /** Its certificate does not hold, and the person went on all the same. */
  exposed?: boolean;
  /** The language its page says it is in, and some of its words. */
  tongue?: [lang: string, words: string] | null;
  turned?: PpTurned | null;
  /** Its address to copy, where that is another: without what only says who shared it. */
  copy?: string;
}

/** A page shown in another language (`web/turn.rs`). Languages by their names in English. */
export interface PpTurned {
  to: string;
  /** "" until it is known. */
  from: string;
  /** Some of what is in sight is still on its way. */
  busy: boolean;
  /** The page's own words are shown again. */
  back: boolean;
  error: string | null;
}

/** What a tab plays (`web/playing.rs`). */
export interface PpPlaying {
  id: number;
  title: string;
  by: string;
  on: boolean;
  /** It can be paused from here, and there is a next one. */
  can: boolean;
  next: boolean;
}

/** What went wrong with a page (`web/trouble.rs`). */
export interface PpTrouble {
  kind: "unsafe" | "refused" | "slow" | "cut" | "name" | "loop" | "http" | "crashed" | "saved" | "other";
  /** What is wrong with its certificate: `name`, `expired`, `revoked` or `invalid`. */
  why?: string | null;
  status?: number | null;
  url: string;
  /** The page the tab was at before is still there, under this. */
  held?: boolean;
}

/** Something the engine can do where the right button was pressed. */
export interface PpMenuItem {
  /** Its own name for it, such as `copyImage`. */
  name: string;
  label: string;
  command: number;
  on: boolean;
  checked: boolean;
  items: PpMenuItem[];
}

/** The right button was pressed on a page (`web/menu.rs`). */
export interface PpPageMenu {
  id: number;
  no: number;
  /** From the page's corner, in the window's own pixels. */
  x: number;
  y: number;
  kind: "page" | "image" | "audio" | "video";
  editable: boolean;
  link: string | null;
  /** The link without what only says who shared it. */
  copy?: string | null;
  link_text: string | null;
  source: string | null;
  selection: string | null;
  items: PpMenuItem[];
}

export interface PpWebGroup {
  id: number;
  name: string;
  /** One of the app's tile colours, 1 to 6. */
  colour: number;
  open: boolean;
  chat?: string | null;
  /** The project it is tied to, whose own chat is beside it. */
  project?: string | null;
}

/** The tabs of a project whose group was closed. */
export interface PpWebKept {
  project: string;
  name: string;
  colour: number;
  /** Address and title. */
  tabs: [string, string][];
}

/** What an agent wants done in the person's tabs (`web/agent.rs`). */
export interface PpAgentCall {
  tool: string;
  args: unknown;
  /** What the person said yes to. */
  allowed?: string;
}

export interface PpDownload {
  id: number;
  name: string;
  /** `null` while it is coming in. */
  done: boolean | null;
}

export interface PpWebState {
  showing: boolean;
  /** Passwords is open: what it has for this site, or the whole vault. */
  panel: "site" | "vault" | "passkey" | null;
  /** How high the question about a passkey is. */
  panel_height: number | null;
  /** The vault is open. */
  unlocked: boolean;
  /** How many logins there are for the page in front, `PK` for a passkey, `!` for a new device. */
  badge: string | null;
  tabs: PpWebTab[];
  groups: PpWebGroup[];
  /** Pages side by side, from left to right, and each one's share of the width. */
  splits: { tabs: number[]; sizes: number[] }[];
  active: number | null;
  /** How many closed tabs can be brought back. */
  closed: number;
  /** Passwords is loaded. */
  extension: boolean;
  downloads: PpDownload[];
  maximised: boolean;
  /** A page has the whole screen. */
  full: boolean;
  /** How large its pages are, all of them, in percent. Missing in a shell built before it was added. */
  zoom?: number;
  /** The person's Promptly server, such as `https://home.example`. */
  server: string | null;
  kept?: PpWebKept[];
  /** A private window: nothing of it is written down, and there is no vault and no chat. */
  private?: boolean;
  /** The profiles, once the person has turned them on, and which one this is. `came`: tabs that
   *  another device sent to the first one, not yet looked at. */
  profile?: { now: number; list: PpWebProfile[]; came?: number } | null;
  /** Every chat with tabs in one of the profiles, not only this one. */
  placed?: string[] | null;
  /** `null` where there is nothing to stop: a new tab, the person's own Promptly. */
  shield?: PpShield | null;
  /** The person's Today under a new tab's search box: none, on its way, or there. */
  start?: "not" | "coming" | "there";
  /** The page that is only looked at, over the one in front (`web/peek.rs`). In no list. */
  peek?: PpWebTab | null;
  playing?: PpPlaying | null;
}

/** A set of tabs with sign-ins, history and permissions of its own (`web/profiles.rs`). */
export interface PpWebProfile {
  no: number;
  name: string;
  /** One of the app's tile colours, 1 to 6. */
  colour: number;
  /** `user`, `work`, `home`, `school`, `heart`, `money`, `code` or `star`. */
  icon: string;
}

/** What `profiles` and everything that changes one answer. */
export interface PpWebProfiles {
  on: boolean;
  now: number;
  /** How many there can be. */
  most: number;
  /** `offers`: the vaults whose logins it offers, or all. `saves`: where new ones go, or the person's own. */
  list: (PpWebProfile & { offers: string[] | null; saves: string | null; sound: boolean })[];
}

/** A vault inside the person's vault. `mine`: nobody else has it. */
export interface PpWebVault {
  id: string;
  name: string;
  mine: boolean;
  writes: boolean;
  /** The one that new things go to when nothing was chosen. */
  own?: boolean;
}

/** In the window's own pixels. */
export interface PpPane {
  /** A tab's number, or 0 for Passwords. */
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What goes with a question to the browser side. Which of it depends on the question. */
export interface PpWebArgs {
  id?: number;
  text?: string;
  on?: boolean;
  before?: number | null;
  group?: number | null;
  at?: number;
  colour?: number;
  sizes?: number[];
  panes?: PpPane[];
  /** Left, top, right and bottom of each part the app's page keeps. `null`: all of it. */
  own?: [number, number, number, number][] | null;
  height?: number;
  back?: boolean;
  /** Which of a page's menus, and what of the engine's was chosen in it. */
  no?: number;
  command?: number;
  mark?: PpMarkEdit;
  /** What a site asks for, for `sites-ask` and `sites-answer`. */
  kind?: string;
  chat?: string;
  project?: string;
  call?: PpAgentCall | PpKeepCall | PpShieldCall | PpHistoryCall | PpImportCall | PpSyncCall | { name: string } | { offers?: string[] | null; saves?: string | null };
}

/** Ads and trackers on the page in front (`web/shield`). */
export interface PpShield {
  /** The site's name, without `www.`. */
  host: string;
  /** Blocking is on at all. */
  on: boolean;
  /** `starting`: pages are not looked after yet, the first time or after an update. */
  stage: "off" | "starting" | "ready" | "failed";
  /** For this site: 0 off, 1 light, 2 normal, 3 strong. */
  level: number;
  /** A machine on the home network, where it is off unless it is turned on. */
  home: boolean;
  /** Where windows led that the page opened by itself, and that were stopped. */
  windows: string[];
  /** Cookie notices are hidden as well. */
  cookies: boolean;
  /** A private window: the ad blocker can't run there, and only windows are stopped. */
  private?: boolean;
}

/** What to do about ads and trackers. All but `page` give back the settings. */
export type PpShieldCall =
  | { do: "settings" }
  | { do: "page" }
  | { do: "all"; on: boolean }
  /** `reload`: the page in front is loaded again once it is done. */
  | { do: "site"; site: string; level: number; reload?: boolean }
  | { do: "list"; ids: string[]; on: boolean; reload?: boolean }
  /** Whether a site may open windows by itself; or open one that was stopped, by its place. */
  | { do: "windows"; site: string; on: boolean }
  | { do: "window"; at: number };

export interface PpShieldPage {
  /** At least this many: what frames of other sites did is not known. */
  count: number;
  from: string[];
}

export interface PpShieldSettings {
  on: boolean;
  stage: PpShield["stage"];
  version: string;
  /** Sites with a level of their own. */
  sites: Record<string, number>;
  /** Machines on the home network where it is on. */
  home: string[];
  /** Sites that may open windows by themselves. */
  windows: string[];
  /** The lists in use, by the ad blocker's names. */
  lists: string[];
}

/** One of the person's own devices: a phone with Promptly, or a computer with this app. */
export interface PpDevice {
  id: string;
  name: string;
  kind: "phone" | "computer" | "browser";
  /** It can open what is sent to it, also while its vault is locked. */
  ready: boolean;
  last_seen_at: string | null;
  current: boolean;
}

/** What is kept in step with the other computers (`web/sync`). */
export interface PpSync {
  /** The vault has given this computer the key. */
  ready: boolean;
  tabs: boolean;
  settings: boolean;
  /** `null` until the server was asked. */
  devices: PpDevice[] | null;
  problem: string | null;
  /** Sent, but the server could not be reached yet. */
  waiting: number;
}

/** What is open on one of the person's other computers. */
export interface PpElsewhere {
  device: string;
  name: string;
  at: number;
  groups: { name: string; colour: string }[];
  /** `group`: its place in `groups`. */
  tabs: { url: string; title: string; used?: number; pinned?: boolean; group?: number }[];
}

export type PpSyncCall =
  | { do: "state"; fresh?: boolean }
  | { do: "set"; tabs: boolean; settings: boolean; forget: boolean }
  | { do: "look"; look: { layout: string; side: string; marks: boolean; colours: unknown; mode: string } }
  | { do: "send"; target: string; tabs?: number[]; group?: number }
  | { do: "others" }
  | { do: "rename"; id: string; name: string }
  | { do: "remove"; id: string };

/** What sites may ask for (`web/sites.rs`). */
export interface PpSites {
  /** What no site can ask for, unless it has an answer of its own. */
  never: string[];
  /** What this computer's web view asks about, where that is not all of them. */
  kinds?: string[];
  /** The sites that do. `null` while the browser has not been open. */
  sites: { site: string; kind: string; allow: boolean }[] | null;
}

/** Where words are looked for (`web/search.rs`). The same for every profile. */
export interface PpSearch {
  /** One of `list`, or "own". */
  engine: string;
  /** The person's own address, with `%s` where the words go. */
  own: string;
  list: { id: string; name: string }[];
}

/** Something of a page for the person's Promptly to keep or look up (`web/keep.rs`). */
export type PpKeepCall =
  | { kind: "rates" }
  | { kind: "find"; text: string }
  | { kind: "translate"; text: string; to: string }
  | { kind: "note" | "document"; title: string; text: string }
  | { kind: "pdf" }
  | { kind: "source" }
  | { kind: "apps"; tool: string; args: Record<string, unknown>; allowed: boolean };

/** The browser's history (`web/history.rs`). Times are in milliseconds. */
export type PpHistoryCall =
  | { do: "warm" }
  | { do: "suggest"; text: string }
  | { do: "list"; text: string; before?: [at: number, page: number] }
  | { do: "remove"; spans: { page: number; from: number; to: number }[] }
  | { do: "remove-page"; page: number }
  | { do: "remove-site"; site: string }
  | { do: "clear"; since: number; history?: boolean; cookies?: boolean; cache?: boolean; downloads?: boolean }
  | { do: "keep"; keep?: string };

/** Bringing things over from another browser (`web/import/`). */
export type PpImportCall =
  | { do: "find" | "save" | "stop" | "undo" | "passwords" }
  | { do: "start"; from: string; bookmarks: boolean; history: boolean; place: PpImportPlace }
  | { do: "file"; place: PpImportPlace };

/** In one folder named after the browser, or each on the bar or in the other bookmarks, as it was. */
export type PpImportPlace = "folder" | "bar";

/** One profile of another browser on this computer. */
export interface PpImportSource {
  id: string;
  browser: string;
  /** Its name, where there are several. */
  profile: string | null;
}

export interface PpImportStep {
  step: "reading" | "bookmarks" | "history" | "vault" | "undo";
  done: number;
  /** 0 while it is not known. */
  of: number;
}

export interface PpImported {
  from: string;
  bookmarks: {
    added: number;
    skipped: { already: number; scripts: number; other: number; long: number };
    failed: number;
    in_vault: boolean;
  } | null;
  history: { pages: number; visits: number; older: boolean } | null;
  problems: string[];
  stopped: boolean;
}

/** What is selected on a page, and where: the first line's left and top, its right, the last
 *  line's bottom, in the page's own pixels, of which it is `wide` and `high`. */
export interface PpSelected {
  text: string;
  /** There is more of it than this. */
  more: boolean;
  at: [number, number, number, number];
  wide: number;
  high: number;
  lang: string;
}

/** `at` counts before anything is moved, as the browser itself does. */
export type PpMarkEdit =
  | { do: "move"; id: string; parent: string; at?: number }
  | { do: "add"; parent: string; at?: number; title: string; url: string }
  | { do: "folder"; parent: string; at?: number; title: string; ids?: string[] }
  | { do: "set"; id: string; title: string; url?: string }
  | { do: "remove"; id: string };

export interface PpBookmark {
  id: string;
  title: string;
  url?: string;
  children?: PpBookmark[];
}

export interface PpShell {
  /** The browser side (see `web/mod.rs`). */
  web?(op: string, args?: PpWebArgs): Promise<unknown>;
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
  /** A picture of a piece of this page as it is on screen, in the page's own pixels, as a
   *  `data:image` address, drawn `scale` times as large. Rejects where the system cannot. Missing in a shell built before it
   *  was added. */
  capture?(x: number, y: number, width: number, height: number, scale?: number): Promise<string>;
  /** The app's browser window, for the web. Missing in a shell built before it was added. */
  browser?: PpBrowser;
  /** Puts a side in a window of its own, or brings that forward. Missing in a shell built before
   *  it was added. */
  apart?(side: "promptly" | "browser" | "projects"): Promise<void>;
  /** Shows a side larger or smaller, one step, or at 100% again (without `up`). Missing in a
   *  shell built before it was added. */
  size?(side: "promptly" | "browser" | "projects", up?: boolean): Promise<void>;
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
    /** The page is a private window's: there is a browser, and nothing else of the app. */
    readonly __PP_PRIVATE__?: true;
    /** The window is for one side only, without the switch (`lib/windows.ts`). */
    readonly __PP_ONLY__?: "promptly" | "browser" | "projects";
  }
  interface WindowEventMap {
    "pp-shell:promptly": CustomEvent<PpPromptlyState>;
    "pp-shell:update": CustomEvent<PpUpdateState>;
    /** "Browser" or "Projects" was pressed in Promptly's own Settings, or "Settings…" in a Mac's menu. */
    "pp-shell:settings": CustomEvent<"browser" | "projects" | "general">;
    /** Null: nobody is signed in any more, and what was kept of the others goes. */
    "pp-shell:there": CustomEvent<PpPlaces | null>;
    "pp-shell:web": CustomEvent<PpWebState>;
    "pp-shell:web-key": CustomEvent<string>;
    "pp-shell:web-menu": CustomEvent<PpPageMenu>;
    /** Where a search on a page stands: the place that is lit, and how many there are. */
    "pp-shell:web-find": CustomEvent<{ id: number; at: number; of: number }>;
    "pp-shell:web-select": CustomEvent<{ id: number; what: PpSelected | null }>;
    "pp-shell:web-icon": CustomEvent<{ host: string; icon: string }>;
    "pp-shell:web-sync": CustomEvent<PpSync>;
    /** Another computer changed how the browser looks. */
    "pp-shell:web-look": CustomEvent<{ layout?: unknown; side?: unknown; marks?: unknown; colours?: unknown; mode?: unknown }>;
    /** Tabs came from another device. `id`: the first one's. `place`: the profile they are in, when
     *  another one is shown. */
    "pp-shell:web-sent": CustomEvent<{ from: string; tabs: number; id: number; place?: string | null }>;
    "pp-shell:web-unsent": CustomEvent<{ why: string }>;
    "pp-shell:web-import": CustomEvent<PpImportStep>;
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
