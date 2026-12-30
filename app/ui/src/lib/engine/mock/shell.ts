import { BROWSER_CHAT_ID } from "./seed/browserChat";
import type { PpBookmark, PpHistoryCall, PpPane, PpPromptlyState, PpShell, PpWebArgs, PpWebState, PpWebTab } from "@/lib/shell";

/**
 * A pretend desktop shell for the mock (`?mock&shell`, `?mock&shell=browser`): the three sides, a
 * dozen tabs and some bookmarks, so that the whole window can be looked at in a plain browser. The
 * first web page has a chat beside it (Ask). The pages are coloured sheets drawn where the shell
 * would lay the real ones. Not every question is answered: what is not known does nothing.
 */

const SERVER = "https://promptly.example";

const tab = (id: number, title: string, url: string, more: Partial<PpWebTab> = {}): PpWebTab => ({ id, title, url, pinned: false, group: null, loading: false, back: id % 2 === 0, forward: false, sound: false, muted: false, asleep: false, ...more });

const TABS: PpWebTab[] = [
  tab(1, "Mail", `${SERVER}/mail`, { pinned: true, app: "mail" }),
  tab(2, "Calendar", `${SERVER}/calendar`, { pinned: true, app: "calendar" }),
  tab(3, "Rooms", `${SERVER}/rooms`, { pinned: true, app: "rooms" }),
  tab(4, "Low Head Campground, bookings", "https://campground.example/low-head", { place: BROWSER_CHAT_ID }),
  tab(5, "Tide times for the river mouth", "https://tides.example/low-head", { asleep: true }),
  tab(6, "Bike racks that fit a wagon", "https://racks.example/wagon", { group: 1 }),
  tab(7, "Rack fitting guide", "https://fitting.example/guide", { group: 1 }),
  tab(8, "Reviews: four bike racks after a year", "https://outdoors.example/racks", { group: 1, sound: true }),
  tab(9, "Rust release notes", "https://releases.example/rust", { group: 2 }),
  tab(10, "Sourdough, step by step", "https://bread.example/sourdough"),
  tab(11, "", ""),
];

/** What the pretend history finds. */
const PAST = [
  { title: "Bike racks that fit a wagon", url: "https://racks.example/wagon" },
  { title: "Bike shop on the corner, opening hours", url: "https://bikeshop.example/hours" },
  { title: "How to carry three bikes safely", url: "https://outdoors.example/three-bikes" },
];

const BAR: PpBookmark[] = [
  { id: "a", title: "The news", url: "https://news.example/" },
  { id: "b", title: "Weather", url: "https://weather.example/" },
  {
    id: "c",
    title: "House",
    children: [
      { id: "c1", title: "Paint colours", url: "https://paint.example/" },
      { id: "c2", title: "Hardware shop", url: "https://hardware.example/" },
      { id: "c3", title: "Garden", children: [{ id: "c31", title: "Seeds", url: "https://seeds.example/" }] },
    ],
  },
  { id: "d", title: "School", url: "https://school.example/" },
  { id: "e", title: "Library", url: "https://library.example/" },
];

const MARKS: PpBookmark[] = [
  { id: "1", title: "Bookmarks bar", children: BAR },
  { id: "2", title: "Other bookmarks", children: [] },
];

export function startMockShell(first: string): void {
  let promptly: PpPromptlyState = {
    showing: first === "promptly",
    status: "ready",
    server: "promptly.example",
    signing_in_at: null,
    unread: 3,
    projects_on: true,
    lend: { state: "off", username: "eden", ended: null, agents: [] },
    apart: [],
    look: null,
    sizes: { promptly: 100, projects: 100, browser: 100 },
  };
  let web: PpWebState = {
    showing: first === "browser",
    panel: null,
    panel_height: null,
    unlocked: true,
    badge: "2",
    tabs: TABS,
    groups: [
      { id: 1, name: "Bike rack", colour: 3, open: true },
      { id: 2, name: "Reading", colour: 5, open: false },
    ],
    splits: [],
    active: Number(new URLSearchParams(location.search).get("tab")) || 4,
    closed: 1,
    extension: true,
    downloads: [],
    maximised: false,
    full: false,
    zoom: 100,
    server: SERVER,
    start: "not",
    shield: { host: "campground.example", on: true, stage: "ready", level: 2, home: false, windows: [], cookies: true },
  };
  let strip = 40;
  const tellPromptly = (to: Partial<PpPromptlyState>) => {
    promptly = { ...promptly, ...to };
    window.dispatchEvent(new CustomEvent("pp-shell:promptly", { detail: promptly }));
    drawPromptly();
  };
  const tellWeb = (to: Partial<PpWebState>) => {
    web = { ...web, ...to };
    window.dispatchEvent(new CustomEvent("pp-shell:web", { detail: web }));
    if (!web.showing) pages.replaceChildren();
  };
  const edit = (id: number | undefined, to: Partial<PpWebTab>) => tellWeb({ tabs: web.tabs.map((t) => (t.id === id ? { ...t, ...to } : t)) });

  // Under the app's page, as the real ones are.
  const pages = document.createElement("div");
  pages.id = "mock-pages";
  pages.style.cssText = "position:fixed;inset:0;z-index:-1";
  // Over it: the server's own page.
  const over = document.createElement("div");
  over.id = "mock-promptly";
  document.body.append(pages, over);
  const drawPromptly = () => {
    over.style.cssText = `position:fixed;inset:${strip}px 0 0;z-index:90;background:var(--ground);display:${promptly.showing ? "block" : "none"}`;
  };
  drawPromptly();
  const lay = (panes: PpPane[]) => {
    const dpr = window.devicePixelRatio;
    pages.replaceChildren(
      ...panes.map((p) => {
        const at = document.createElement("div");
        const t = web.tabs.find((x) => x.id === p.id);
        at.style.cssText = `position:absolute;left:${p.x / dpr}px;top:${p.y / dpr}px;width:${p.w / dpr}px;height:${p.h / dpr}px;overflow:hidden;background:#fdfcf8;color:#22302c;font:17px/1.6 Georgia,serif`;
        const say = document.createElement("div");
        say.style.cssText = "max-width:640px;margin:0 auto;padding:56px 32px";
        const head = document.createElement("h1");
        head.style.cssText = "font-size:38px;line-height:1.15;margin-bottom:18px";
        head.textContent = t?.title ?? "";
        const text = document.createElement("p");
        text.textContent = "Forty places for tents and vans, between the dunes and the river mouth. Bookings for the summer open on Friday at nine.";
        say.append(head, text);
        at.append(say);
        return at;
      }),
    );
  };

  const STEPS = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500];
  const sized = (now: number, up?: boolean) => (up === undefined ? 100 : ((up ? STEPS.find((s) => s > now) : STEPS.findLast((s) => s < now)) ?? now));

  const answers: Record<string, (a: PpWebArgs) => unknown> = {
    state: () => web,
    show: () => (tellPromptly({ showing: false }), tellWeb({ showing: true })),
    zoom: (a) => tellWeb({ zoom: sized(web.zoom ?? 100, a.on) }),
    strip: (a) => ((strip = a.height ?? strip), drawPromptly()),
    lay: (a) => lay(a.panes ?? []),
    icons: () => ({}),
    bookmarks: () => MARKS,
    select: (a) => tellWeb({ active: a.id ?? web.active, panel: null }),
    new: (a) => {
      const id = Math.max(...web.tabs.map((t) => t.id)) + 1;
      tellWeb({ tabs: [...web.tabs, tab(id, a.text ?? "", a.text ?? "")], active: a.back ? web.active : id });
    },
    go: (a) => edit(a.id ?? web.active ?? undefined, { url: a.text ?? "", title: a.text ?? "" }),
    close: (a) => {
      const left = web.tabs.filter((t) => t.id !== a.id);
      tellWeb({ tabs: left, active: web.active === a.id ? (left[left.length - 1]?.id ?? null) : web.active });
    },
    pin: (a) => edit(a.id, { pinned: a.on ?? true, group: null }),
    "group-set": (a) => tellWeb({ groups: web.groups.map((g) => (g.id === a.group ? { ...g, ...(a.on === undefined ? {} : { open: a.on }), ...(a.text === undefined ? {} : { name: a.text }) } : g)) }),
    split: (a) => tellWeb({ splits: [{ tabs: [web.active!, a.id!], sizes: [0.5, 0.5] }] }),
    unsplit: () => tellWeb({ splits: [] }),
    history: (a) => {
      const call = a.call as PpHistoryCall | undefined;
      if (call?.do !== "suggest") return null;
      const word = call.text.toLowerCase();
      const pages = PAST.filter((p) => `${p.title} ${p.url}`.toLowerCase().includes(word));
      return { typed: null, starts: [], pages: pages.map((p, i) => ({ ...p, page: i + 1, score: 5 - i })) };
    },
    panel: (a) => tellWeb({ panel: web.panel ? null : a.text === "vault" ? "vault" : "site" }),
  };

  const shell: PpShell = {
    size: async (side, up) => {
      const had = promptly.sizes!;
      if (side === "browser") tellWeb({ zoom: sized(web.zoom ?? 100, up) });
      tellPromptly({ sizes: { ...had, [side]: sized(had[side], up) } });
    },
    web: async (op, args = {}) => answers[op]?.(args),
    pickFolder: async () => null,
    notify: async () => {},
    openExternal: async () => {},
    setBadge: async () => {},
    info: async () => ({ version: "0.0.0", platform: "windows" }),
    setOpenAtLogin: async () => {},
    getOpenAtLogin: async () => false,
    quit: async () => {},
    apart: async () => {},
    promptly: {
      state: async () => promptly,
      show: async (on) => (tellWeb({ showing: false }), tellPromptly({ showing: on })),
      connect: async () => {},
      disconnect: async () => tellPromptly({ status: "none", server: null }),
      home: async () => {},
      reload: async () => {},
      useProjects: async (on) => tellPromptly({ projects_on: on }),
    },
    update: { state: async () => ({ stage: "current", auto: true }), look: async () => {}, install: async () => {}, setAuto: async () => {} },
  };
  Object.defineProperty(window, "__PP_SHELL__", { value: shell, configurable: true });
}
