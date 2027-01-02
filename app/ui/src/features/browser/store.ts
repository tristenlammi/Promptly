import { useEffect } from "react";
import { create } from "zustand";
import { getShell, shellError, type PpBookmark, type PpWebArgs, type PpWebState, type PpWebTab } from "@/lib/shell";
import { toast } from "@/components/ui";
import { coloursOf, PLAIN as PROMPTLY, type Colours } from "@/lib/palette";
import { named } from "./apps";

export const LAYOUTS = ["row", "rows", "side", "tall"] as const;
export type Layout = (typeof LAYOUTS)[number];

/** How this computer's browser looks. Kept here, not on the account: a laptop may differ. */
export interface Look {
  layout: Layout;
  side: "left" | "right";
  marks: boolean;
  /** Its theme, and light or dark: "app" is as is chosen for the whole app. */
  colours: Colours;
  mode: "app" | "system" | "light" | "dark";
  /** The tabs are icons only. */
  rail: boolean;
  /** The Promptly apps in the Promptly folder of the bookmarks. */
  apps: string[];
  /** The chat is open beside the pages, and how wide it is. */
  chat: boolean;
  chatWidth: number;
  /** When the bar by selected text comes: for any text, only when it has something to tell, or never. */
  picked: "always" | "useful" | "never";
  /** The person's own money; "" goes by where they are. */
  money: string;
  /** What is translated into, by its English name; "" is the app's own language. */
  language: string;
  /** What a new tab shows: the person's Today, and which sites. */
  today: boolean;
  sites: "marks" | "used" | "none";
  /** The address box finds notes and files too, by asking the person's own server. */
  own: boolean;
}

const KEY = "pp.browser.look";
const PLAIN: Look = { layout: "row", side: "right", marks: true, colours: PROMPTLY, mode: "app", rail: false, apps: ["rooms", "mail", "calendar", "tasks", "notes", "files", "photos"], chat: false, chatWidth: 380, picked: "always", money: "", language: "", today: true, sites: "marks", own: true };

function readLook(): Look {
  try {
    const had = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Look>;
    return {
      layout: LAYOUTS.find((l) => l === had.layout) ?? "row",
      // A private window starts with nothing kept, and is told (`openPrivate`).
      side: had.side === "left" || (window.__PP_PRIVATE__ && location.search === "?left") ? "left" : "right",
      marks: had.marks !== false,
      colours: coloursOf(had.colours),
      mode: had.mode === "system" || had.mode === "light" || had.mode === "dark" ? had.mode : "app",
      rail: had.rail === true,
      apps: Array.isArray(had.apps) ? had.apps.filter((a) => typeof a === "string") : PLAIN.apps,
      chat: had.chat === true,
      chatWidth: typeof had.chatWidth === "number" && had.chatWidth >= 300 && had.chatWidth <= 720 ? had.chatWidth : PLAIN.chatWidth,
      picked: had.picked === "useful" || had.picked === "never" ? had.picked : "always",
      money: typeof had.money === "string" && /^[A-Z]{3}$/.test(had.money) ? had.money : "",
      language: typeof had.language === "string" ? had.language.slice(0, 40) : "",
      today: had.today !== false,
      sites: had.sites === "used" || had.sites === "none" ? had.sites : "marks",
      own: had.own !== false,
    };
  } catch {
    return PLAIN;
  }
}

interface Store {
  state: PpWebState | null;
  look: Look;
  /** Each site's icon, by host. */
  icons: Record<string, string>;
  marks: PpBookmark[];
  /** The screen to choose a layout is open. */
  choosing: boolean;
  /** Counts up when the address box is asked for. */
  asked: number;
  /** The list of profiles is open. */
  profiles: boolean;
  /** Words are looked for on the page of this tab; `asked` counts up when Ctrl+F is pressed again. */
  finding: { id: number; asked: number } | null;
}

export const useWebStore = create<Store>(() => ({ state: null, look: readLook(), icons: {}, marks: [], choosing: false, asked: 0, profiles: false, finding: null }));

/** Another window of the app changed it. */
if (typeof window !== "undefined") window.addEventListener("storage", (e) => e.key === KEY && useWebStore.setState({ look: readLook() }));

export function setLook(look: Partial<Look>) {
  useWebStore.setState((s) => {
    const next = { ...s.look, ...look };
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // It holds until the app is closed.
    }
    return { look: next };
  });
}

/** Asks the shell. What it refuses is said in a toast. */
export async function web(op: string, args?: PpWebArgs): Promise<unknown> {
  try {
    return await getShell()?.web?.(op, args);
  } catch (e) {
    // Asked again every few seconds.
    if (op !== "bookmarks") toast.error(shellError(e));
    return undefined;
  }
}

/** Goes to an address, and says so when it is open in another tab already. */
export async function visit(args: PpWebArgs & { text: string }, id = useWebStore.getState().state?.active ?? undefined) {
  const { state } = useWebStore.getState();
  const here = state?.tabs.find((t) => t.id === id);
  const same = (url: string) => url.replace(/\/$/, "") === args.text.replace(/\/$/, "");
  const had = state?.tabs.find((t) => t.id !== id && t.url && same(t.url));
  await web("go", { ...args, id });
  if (!had || (here && same(here.url))) return;
  const back = here?.url;
  toast("You have this open in another tab", {
    action: {
      label: "Switch to it",
      onClick: () =>
        void web("select", { id: had.id }).then(() => {
          // The tab it was opened in is as it was: a new one goes, another goes back.
          if (!here || here.pinned) return;
          return back ? web("go", { id: here.id, text: back }) : web("close", { id: here.id });
        }),
    },
  });
}

/** Is there anything to tidy, and enough tabs for it to matter? */
export function untidy(s: Pick<PpWebState, "tabs" | "splits" | "active">): boolean {
  const loose = s.tabs.filter((t) => !t.pinned && t.group === null && !s.splits.some((x) => x.tabs.includes(t.id)));
  if (loose.length < 6) return false;
  const [urls, sites] = [new Set(s.tabs.filter((t) => t.pinned || t.group !== null).map((t) => t.url)), new Set<string>()];
  return loose.some((t) => {
    const site = siteOf(t.url).replace(/^www\./, "");
    if ((t.url && urls.has(t.url)) || (site && sites.has(site))) return true;
    urls.add(t.url);
    sites.add(site);
    return false;
  });
}

export async function tidyUp() {
  const did = (await web("tidy")) as { closed: number; groups: number } | undefined;
  if (!did) return;
  const said = [did.closed ? `closed ${did.closed} you didn't need` : "", did.groups ? `put the others in ${did.groups === 1 ? "a group" : `${did.groups} groups`}` : ""].filter(Boolean).join(" and ");
  if (!said) return void toast("Your tabs are tidy already");
  toast.success(`${said[0]!.toUpperCase()}${said.slice(1)}`, { duration: 12_000, action: { label: "Undo", onClick: () => void web("untidy") } });
}

/** A private window, with its tabs on the side they are on here. */
export const openPrivate = () => void web("private", { back: useWebStore.getState().look.side === "left" });
export const openPrivately = (url: string) => void web("private", { back: useWebStore.getState().look.side === "left", text: url });

export const hostOf = (url: string | undefined): string => {
  try {
    return url ? new URL(url).hostname : "";
  } catch {
    return "";
  }
};

/** What the address bar shows of a tab: where it was sent, also when that page did not come. On a
 *  Mac the engine still gives the address of the page before it then. */
export const addressOf = (tab: PpWebTab | null | undefined): string => tab?.trouble?.url ?? tab?.url ?? "";

/** What a site's icon is kept under (`site_of` in the shell): on a home server every port is a
 *  site of its own. */
export const siteOf = (url: string | undefined): string => {
  try {
    return url ? new URL(url).host : "";
  } catch {
    return "";
  }
};

export async function loadMarks() {
  const roots = await web("bookmarks");
  // Asked every few seconds: the same ones again would have thousands of bookmarks drawn anew.
  if (Array.isArray(roots) && JSON.stringify(roots) !== JSON.stringify(useWebStore.getState().marks)) useWebStore.setState({ marks: roots as PpBookmark[] });
}

export async function star() {
  await web("bookmark");
  await loadMarks();
}

export const flat = (list: PpBookmark[]): PpBookmark[] => list.flatMap((b) => [b, ...flat(b.children ?? [])]);

/** The tabs whose pages are to be seen, from left to right, and their shares. */
export function shown(s: Pick<PpWebState, "tabs" | "splits" | "active">): { tabs: PpWebTab[]; sizes: number[] } {
  const split = s.splits.find((x) => s.active !== null && x.tabs.includes(s.active));
  const tabs = (split?.tabs ?? [s.active]).map((id) => s.tabs.find((t) => t.id === id)).filter((t) => t !== undefined);
  return { tabs, sizes: split && split.sizes.length === tabs.length ? split.sizes : tabs.map(() => 1 / Math.max(1, tabs.length)) };
}

const told = (s: PpWebState): PpWebState => ({ ...s, tabs: s.tabs.map((t) => named(t, s.server)) });

/** Keeps the store with what the shell says. Mounted once. */
export function useFollowWeb(): PpWebState | null {
  useEffect(() => {
    if (!getShell()?.web) return;
    const on = (e: WindowEventMap["pp-shell:web"]) => useWebStore.setState({ state: told(e.detail) });
    const icon = (e: WindowEventMap["pp-shell:web-icon"]) => useWebStore.setState((s) => ({ icons: { ...s.icons, [e.detail.host]: e.detail.icon } }));
    // Another window of the app changed how it looks.
    const kept = (e: StorageEvent) => e.key === KEY && useWebStore.setState({ look: readLook() });
    window.addEventListener("storage", kept);
    window.addEventListener("pp-shell:web", on);
    window.addEventListener("pp-shell:web-icon", icon);
    void web("state").then((s) => s && useWebStore.setState((had) => (had.state ? had : { state: told(s as PpWebState) })));
    return () => {
      window.removeEventListener("storage", kept);
      window.removeEventListener("pp-shell:web", on);
      window.removeEventListener("pp-shell:web-icon", icon);
    };
  }, []);
  return useWebStore((s) => s.state);
}
