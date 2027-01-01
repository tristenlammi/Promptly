// Promptly's frame, drawn by the vault page itself. The vault is its own
// document with a stricter CSP and none of the main app's stores, API client
// or router (security isolation), so it can't mount the main frame
// (components/frame/Frame.tsx). It draws the same one from the same parts and
// styles instead (dockParts.tsx, frame.css), fed by the same APIs with the
// vault page's own sign-in. Every entry is a plain same-origin link: leaving
// the page ends the vault's session in this tab, as any navigation away does.
// What only the main app can do (the box, all apps) is a link that asks the
// main app to do it on arrival.
//
// Only web builds import this file (main.tsx), and only when the vault is
// opened inside Promptly: never in the installed Passwords app, the extension
// or the desktop app.
import { House, LayoutGrid, Sparkles } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";

import { AppFace, dockLabel, isLow, PlainFace, shortName } from "../../components/frame/dockParts";
import { UserAvatar } from "../../components/shared/UserAvatar";
import { wearAppColours } from "../../items/appColours";
import { barApps, barFits, BUILT_IN_APPS, dockIds, type NavApp, visibleBuiltInApps, visibleCoreApps } from "../../items/builtInApps";
import { useTyping } from "../../hooks/useTyping";
import { itemIcon } from "../../items/itemIcons";
import { coloursOf } from "../../theme/palette";
import { keep, wear } from "../../theme/wear";
import { PromptlyBack, PromptlyNavContext } from "./PromptlyMenu";

type Auth = () => string | null | Promise<string | null>;
type Theme = "light" | "dark" | "system";

type Me = {
  id?: string;
  username?: string;
  role?: string;
  avatar_url?: string | null;
  avatar_color?: string | null;
  can_use_automations?: boolean;
  settings?: {
    hidden_nav?: string[];
    nav_apps?: string[];
    nav_app_icons?: "line" | "color";
    dock_names?: boolean;
    app_colours?: unknown;
    theme_mode?: Theme;
    theme_colours?: unknown;
  };
};

/** The apps the server counts (api/badges.ts BADGE_APPS; that module uses the
 *  main app's API client, so it isn't imported here). */
const BADGE_APPS = ["tasks", "mail", "rooms", "porch"];
const BADGES_EVERY_MS = 60_000;

/** As the main app's ``useIsMobile``. */
const PHONE = "(max-width: 768px)";

function useMedia(query: string): boolean {
  const [on, set] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const look = () => set(mq.matches);
    look();
    mq.addEventListener("change", look);
    return () => mq.removeEventListener("change", look);
  }, [query]);
  return on;
}

/** The colour theme (store/themeStore.ts, zustand persist). Until one is
 *  chosen this page follows the system (main.tsx). */
const THEME_KEY = "promptly.theme";

function readTheme(): Theme {
  try {
    const t = (JSON.parse(localStorage.getItem(THEME_KEY) ?? "null") as { state?: { theme?: Theme } } | null)?.state?.theme;
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

function saveTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_KEY, JSON.stringify({ state: { theme }, version: 0 }));
  } catch {
    /* storage blocked: this page only */
  }
  const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
}

function useApi(auth: Auth) {
  return useCallback(
    async <T,>(path: string): Promise<T> => {
      const token = await auth();
      if (!token) throw new Error("signed out");
      const r = await fetch(`/api${path}`, { credentials: "same-origin", headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error(String(r.status));
      return (await r.json()) as T;
    },
    [auth],
  );
}

type Api = ReturnType<typeof useApi>;

/** The dock's counts (``GET /api/badges``, as the main app's useNavBadges):
 *  when the page opens, when you come back to the tab, and every 60 s while
 *  it's in front. A failed fetch keeps the last numbers. */
function useBadges(api: Api, apps: NavApp[]): Record<string, number> {
  const ids = apps.map((a) => a.id).filter((id) => BADGE_APPS.includes(id)).join(",");
  const [counts, setCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!ids) return;
    let live = true;
    const load = () => {
      if (document.visibilityState !== "visible") return;
      api<Record<string, number>>(`/badges?apps=${encodeURIComponent(ids)}`)
        .then((c) => live && setCounts(c))
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, BADGES_EVERY_MS);
    document.addEventListener("visibilitychange", load);
    window.addEventListener("focus", load);
    return () => {
      live = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
      window.removeEventListener("focus", load);
    };
  }, [api, ids]);
  return counts;
}

type Added = { kind: string; name: string; icon?: string | null };

/** Everything the dock shows, read once when the page opens. Until it arrives
 *  (or if it can't) there are only the dock's own buttons. */
function useDock(auth: Auth, phone: boolean) {
  const api = useApi(auth);
  const [me, setMe] = useState<Me | null>(null);
  const [added, setAdded] = useState<Added[]>([]);
  const [porch, setPorch] = useState(false);
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    let live = true;
    const quietly = <T,>(p: Promise<T>, then: (v: T) => void) =>
      p.then((v) => live && then(v)).catch(() => {
        /* that part stays empty */
      });
    quietly(api<Me>("/auth/me"), (user) => {
      setMe(user);
      // The theme chosen on another device since.
      const { theme_mode: mode, theme_colours } = user.settings ?? {};
      if ((mode === "light" || mode === "dark" || mode === "system") && mode !== readTheme()) saveTheme(mode);
      const colours = coloursOf(theme_colours);
      keep(colours);
      wear(colours);
      wearAppColours(user.settings?.app_colours);
      const ids = dockIds(user.settings?.nav_apps);
      if (ids.some((id) => !BUILT_IN_APPS.some((a) => a.id === id))) quietly(api<{ apps?: Added[] }>("/items/launcher"), (b) => setAdded(b.apps ?? []));
      if (ids.includes("porch")) quietly(api<{ available?: boolean }>("/porch/available"), (b) => setPorch(b.available === true));
    });
    quietly(api<{ unread?: number }>("/bell"), (b) => setUnread(b.unread ?? 0));
    return () => {
      live = false;
    };
  }, [api]);

  const settings = me?.settings;
  const apps = useMemo(() => {
    if (!me) return [];
    const canAutomate = me.role === "admin" || me.can_use_automations === true;
    const all = new Map<string, NavApp>([...visibleCoreApps({ hidden: settings?.hidden_nav, canAutomate }), ...visibleBuiltInApps({ porch })].map((a) => [a.id, a]));
    for (const a of added) all.set(a.kind, { id: a.kind, name: a.name, icon: `/item-icons/${a.kind}-192.png`, glyph: itemIcon(a.icon), to: `/apps/${a.kind}` });
    const ids = dockIds(settings?.nav_apps);
    const docked = ids.map((id) => all.get(id)).filter((a): a is NavApp => Boolean(a));
    return phone ? barApps(docked, ids, [...all.values()]) : docked;
  }, [me, settings, added, porch, phone]);

  return { me, apps, unread, badges: useBadges(api, apps), icons: settings?.nav_app_icons ?? "color", names: settings?.dock_names ?? true };
}

/** The vault page inside Promptly: a page in Promptly's frame, with its dock. */
export function PromptlyFrame({ auth, children }: { auth: Auth; children: ReactNode }) {
  const phone = useMedia(PHONE);
  const dock = useDock(auth, phone);
  const [width, setWidth] = useState(window.innerWidth);
  const [low, setLow] = useState(isLow);
  // The vault's phone header shows the way back when it's on screen; otherwise
  // (unlock, setup) it floats in the corner.
  const [claims, setClaims] = useState(0);
  const claim = useCallback(() => {
    setClaims((n) => n + 1);
    return () => setClaims((n) => n - 1);
  }, []);
  const controls = useMemo(() => ({ claim }), [claim]);
  useEffect(() => {
    const on = () => {
      setWidth(window.innerWidth);
      setLow(isLow());
    };
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);

  const named = dock.names && !phone && !low;
  // The bar makes way for the on-screen keyboard, not for a field that only has the cursor.
  const typing = useTyping(phone);
  const room = typing ? 0 : phone ? 82 : named ? 108 : 92;
  useEffect(() => {
    document.documentElement.style.setProperty("--dock-room", room ? `calc(${room}px + env(safe-area-inset-bottom, 0px))` : "0px");
  }, [room]);

  const slot = named ? 68 : 52;
  const fits = phone ? barFits(width, false) : Math.max(2, Math.floor((width - 330 - slot * 3) / slot));
  const here = BUILT_IN_APPS.find((a) => a.id === "passwords")!;
  const pinned = dock.apps.slice(0, fits);
  // This is the open one: in the dock too while you're here.
  const apps = phone || pinned.some((a) => a.id === here.id) ? pinned : [...pinned.slice(0, fits - 1), here];
  // As in Promptly: its room comes from the box, so nothing else moves.
  const small = !phone && apps.length > pinned.length;
  const size = phone ? 48 : 44;

  return (
    <PromptlyNavContext.Provider value={controls}>
      <div className="fr">
        <div className="fr-sheet">
          <div className="fr-page relative overflow-y-auto">
            {claims === 0 && <PromptlyBack className="absolute left-3 top-3 z-30" />}
            {children}
          </div>
          <div className="fr-room" aria-hidden />
        </div>
        <nav aria-label="Dock" className="dock" data-names={named || undefined} data-off={typing || undefined}>
          {!phone && (
            <a href="/today" className="dk" aria-label="Board" title="Board">
              <PlainFace>
                <House className="h-[21px] w-[21px]" aria-hidden />
              </PlainFace>
              {named && <span className="dk-name">Board</span>}
            </a>
          )}
          {apps.map((a) => (
            <a key={a.id} href={a.to} className="dk" aria-label={dockLabel(a, dock.badges[a.id])} title={named ? undefined : a.name} aria-current={a.id === here.id ? "page" : undefined}>
              <AppFace app={a} icons={dock.icons} size={size} n={dock.badges[a.id]} />
              {named && <span className="dk-name">{shortName(a)}</span>}
            </a>
          ))}
          {!phone && <span className="dock-line" aria-hidden />}
          {/* The box is Promptly's: it opens there. (Ctrl+K on this page finds
              in the vault, and the box never does.) */}
          <span className="dock-asks" data-small={small || undefined}>
            <a href="/today?search=1" className="dock-ask" aria-label={small ? "Ask or find anything" : undefined}>
              <Sparkles className="h-[17px] w-[17px]" aria-hidden />
              <span>{phone || small ? "Ask or find" : "Ask or find anything"}</span>
            </a>
          </span>
          <a href="/today?sidebar=apps" className="dk" aria-label={dock.unread ? `All apps, ${dock.unread} new` : "All apps"} title={named ? undefined : "All apps"}>
            <PlainFace n={dock.unread}>
              <LayoutGrid className="h-[21px] w-[21px]" aria-hidden />
            </PlainFace>
            {named && <span className="dk-name">All apps</span>}
          </a>
          {!phone && (
            <a href="/settings" className="dk" aria-label="You: settings" title={named ? undefined : "You"}>
              <PlainFace>
                <UserAvatar name={dock.me?.username ?? ""} userId={dock.me?.id} avatarUrl={dock.me?.avatar_url} color={dock.me?.avatar_color} size={30} />
              </PlainFace>
              {named && <span className="dk-name">You</span>}
            </a>
          )}
        </nav>
      </div>
    </PromptlyNavContext.Provider>
  );
}
