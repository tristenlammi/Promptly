import { useContext, useEffect, useMemo, useState } from "react";
import { UNSAFE_NavigationContext as NavigationContext, createPath, type To } from "react-router-dom";

import { tellTheme } from "@/store/themeStore";
import { coloursOf } from "@/theme/palette";
import { EditButton, TodayBody, useToday } from "./TodayPage";

/**
 * Today, as the start page of the browser in Promptly for Windows
 * (``app/shell/src-tauri/src/web/start.rs``). The app draws the search box and
 * the person's sites, and lays this page under them. It never goes anywhere
 * itself: a link is a real navigation, which the app opens in the tab.
 *
 * The app knows the page is there, and signed in, by ``__promptlyStart``, and
 * tells it its colours the same way.
 */
const HOOK = "__promptlyStart";

interface Look {
  dark?: boolean;
  /** The colour of the app's own page around this one. */
  bg?: string;
  /** The theme of the browser it lies in. */
  colours?: unknown;
}

export function lookOf(search: string): Look {
  const q = new URLSearchParams(search);
  const bg = q.get("bg") ?? "";
  let colours: unknown;
  try {
    colours = JSON.parse(q.get("colours") ?? "null") ?? undefined;
  } catch {
    /* an odd address: Promptly's own */
  }
  return { dark: q.has("dark") ? q.get("dark") === "1" : undefined, bg: /^[0-9a-f]{6}$/i.test(bg) ? `#${bg}` : undefined, ...(colours ? { colours } : {}) };
}

function wear({ dark, bg, colours }: Look) {
  if (typeof dark === "boolean") tellTheme(dark ? "dark" : "light", colours ? coloursOf(colours) : undefined);
  if (bg && /^#[0-9a-f]{6}$/i.test(bg)) document.documentElement.style.setProperty("--bg", bg);
}

/** An app opens as a page of its own in the browser, without Promptly's menus. */
export function outside(to: string): string {
  const own = /^\/apps\/[a-z_-]+\/([0-9a-f-]{36})(\/?(?:[?#].*)?)$/i.exec(to);
  return own ? `/app/${own[1]}/${(own[2] ?? "").replace(/^\//, "")}` : to;
}

const leave = (to: To) => window.location.assign(outside(typeof to === "string" ? to : createPath(to)));

export function StartPage() {
  const { data } = useToday();
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    wear(lookOf(window.location.search));
    const w = window as unknown as Record<string, unknown>;
    w[HOOK] = (look: unknown) => wear((look ?? {}) as Look);
    return () => void delete w[HOOK];
  }, []);

  // Links and buttons alike leave the page for the tab.
  const nav = useContext(NavigationContext);
  const out = useMemo(() => ({ ...nav, navigator: { ...nav.navigator, createHref: nav.navigator.createHref, go: () => undefined, push: leave, replace: leave } }), [nav]);

  if (!data) return <div className="h-[100dvh] bg-[var(--bg)]" aria-busy="true" />;
  return (
    <NavigationContext.Provider value={out}>
      <main aria-label="Today" className="h-[100dvh] overflow-y-auto overflow-x-hidden bg-[var(--bg)] [scrollbar-color:var(--border-strong,var(--border))_transparent] [scrollbar-width:thin] [mask-image:linear-gradient(to_bottom,transparent,black_18px)]">
        <div className="mx-auto w-full max-w-6xl animate-in fade-in slide-in-from-bottom-2 px-6 pb-12 pt-6 duration-300 motion-reduce:animate-none">
          <TodayBody data={data} editing={editing} start aside={<EditButton editing={editing} onClick={() => setEditing((v) => !v)} />} />
        </div>
      </main>
    </NavigationContext.Provider>
  );
}
