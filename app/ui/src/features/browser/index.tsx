import { ArrowLeft, ArrowRight, ChevronLeft, Folder, Globe, KeyRound, PanelRight, Plus, RotateCw, Star, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconButton, Spinner } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { PpBookmark, PpWebState, PpWebTab } from "@/lib/shell";
import { web } from "./store";

/**
 * THROWAWAY TEST: the browser side. The shell lays the page itself over the empty area here
 * (`web.rs`), so nothing drawn here may open over it: a folder of bookmarks takes the bar's
 * place, and names on hover are the system's own (`title`).
 */
export function BrowserSide({ state }: { state: PpWebState }) {
  const [tabsShown, setTabsShown] = useState(true);
  const [marks, setMarks] = useState<PpBookmark[]>([]);
  const active = state.tabs.find((t) => t.id === state.active) ?? null;
  const area = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);

  // How much room is taken around the page.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const say = () => {
      const r = el.getBoundingClientRect();
      void web("insets", { insets: { top: r.top - 40, left: r.left, right: window.innerWidth - r.right, bottom: window.innerHeight - r.bottom } });
    };
    say();
    const watch = new ResizeObserver(say);
    watch.observe(el);
    return () => watch.disconnect();
  }, [tabsShown]);

  const loadMarks = useCallback(async () => {
    const roots = (await web("bookmarks").catch(() => null)) as PpBookmark[] | null | undefined;
    if (Array.isArray(roots)) setMarks(roots);
  }, []);
  useEffect(() => {
    if (!state.extension) return;
    void loadMarks();
    const again = setInterval(() => void loadMarks(), 10_000);
    return () => clearInterval(again);
  }, [state.extension, loadMarks]);

  const star = useCallback(async () => {
    await web("bookmark");
    await loadMarks();
  }, [loadMarks]);

  const { tabs } = state;
  const doKey = useCallback(
    (what: string) => {
      const step = (by: number) => {
        const at = tabs.findIndex((t) => t.id === active?.id);
        const to = tabs[(at + by + tabs.length) % tabs.length];
        if (to) void web("select", { id: to.id });
      };
      if (what === "new") void web("new");
      else if (what === "close") void web("close");
      else if (what === "bookmark") void star();
      else if (what === "next") step(1);
      else if (what === "previous") step(-1);
      else if (what === "address") {
        window.focus();
        box.current?.focus();
        box.current?.select();
      }
    },
    [tabs, active?.id, star],
  );
  useEffect(() => {
    const fromPage = (e: WindowEventMap["pp-shell:web-key"]) => doKey(e.detail);
    const here = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey) return;
      const what = e.key === "Tab" ? (e.shiftKey ? "previous" : "next") : e.shiftKey ? undefined : { t: "new", w: "close", l: "address", d: "bookmark" }[e.key.toLowerCase()];
      if (!what) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      doKey(what);
    };
    window.addEventListener("pp-shell:web-key", fromPage);
    window.addEventListener("keydown", here, true);
    return () => {
      window.removeEventListener("pp-shell:web-key", fromPage);
      window.removeEventListener("keydown", here, true);
    };
  }, [doKey]);

  const all = flat(marks);
  const starred = !!active?.url && all.some((b) => b.url === active.url);
  return (
    <main className="flex h-full bg-canvas text-fg">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-[44px] shrink-0 items-center gap-1 border-b border-border bg-sidebar px-2">
          <IconButton noTooltip title="Back" label="Back" icon={<ArrowLeft />} disabled={!active?.back} onClick={() => void web("back")} />
          <IconButton noTooltip title="Forward" label="Forward" icon={<ArrowRight />} disabled={!active?.forward} onClick={() => void web("forward")} />
          {active?.loading ? (
            <IconButton noTooltip title="Stop" label="Stop" icon={<X />} onClick={() => void web("stop")} />
          ) : (
            <IconButton noTooltip title="Load again" label="Load again" icon={<RotateCw />} disabled={!active?.url} onClick={() => void web("reload")} />
          )}
          <Address key={active?.id ?? 0} tab={active} box={box} />
          <IconButton noTooltip title={starred ? "Remove the bookmark (Ctrl+D)" : "Bookmark this page (Ctrl+D)"} label="Bookmark this page" active={starred} disabled={!active?.url || !state.extension} icon={<Star className={starred ? "fill-accent text-accent" : undefined} />} onClick={() => void star()} />
          <IconButton noTooltip title={state.extension ? "Passwords" : "Passwords did not load"} label="Passwords" active={state.panel} disabled={!state.extension} icon={<KeyRound />} onClick={() => void web("panel")} />
          <IconButton noTooltip title={tabsShown ? "Hide the tabs" : "Show the tabs"} label="Tabs" active={tabsShown} icon={<PanelRight />} onClick={() => setTabsShown((v) => !v)} />
        </div>
        <Bookmarks roots={marks} />
        {state.note ? <p className="shrink-0 border-b border-border bg-subtle px-3 py-1 text-xs text-fg-muted" role="status">{state.note}</p> : null}
        <div ref={area} className="min-h-0 flex-1">
          {active && !active.url ? <NewTab key={active.id} /> : null}
        </div>
      </div>
      {tabsShown ? <Tabs state={state} /> : null}
    </main>
  );
}

function flat(list: PpBookmark[]): PpBookmark[] {
  return list.flatMap((b) => [b, ...flat(b.children ?? [])]);
}

function Address({ tab, box }: { tab: PpWebTab | null; box: React.RefObject<HTMLInputElement | null> }) {
  // While it is typed in, the page's own address does not push it aside.
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <form
      className="mx-1 min-w-0 flex-1"
      onSubmit={(e) => {
        e.preventDefault();
        void web("go", { text: typed ?? tab?.url ?? "" });
        setTyped(null);
        box.current?.blur();
        void web("focus");
      }}
    >
      <input
        ref={box}
        aria-label="Address or search"
        placeholder="Search Google or type an address"
        spellCheck={false}
        autoComplete="off"
        className="h-7 w-full rounded-md border border-border bg-subtle px-3 text-sm text-fg focus-ring placeholder:text-fg-subtle"
        value={typed ?? tab?.url ?? ""}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setTyped(null);
            void web("focus");
          }
        }}
        onBlur={() => setTyped(null)}
      />
    </form>
  );
}

function Bookmarks({ roots }: { roots: PpBookmark[] }) {
  const [path, setPath] = useState<string[]>([]);
  const [bar, ...others] = roots;
  const top = [...(bar?.children ?? []), ...others.filter((r) => r.children?.length)];
  const open = path.length ? flat(roots).find((b) => b.id === path[path.length - 1]) : undefined;
  const list = open?.children ?? top;
  return (
    <nav aria-label="Bookmarks" className="flex h-[34px] shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border bg-sidebar px-2 [scrollbar-width:none]">
      {open ? (
        <button type="button" className="flex h-6 shrink-0 items-center gap-1 rounded-sm px-1.5 text-xs font-medium hover:bg-hover focus-ring" onClick={() => setPath((p) => p.slice(0, -1))}>
          <ChevronLeft className="size-3.5" /> {open.title}
        </button>
      ) : null}
      {list.map((b) => (
        <button
          key={b.id}
          type="button"
          title={b.url ? `${b.title}\n${b.url}` : b.title}
          className="flex h-6 max-w-44 shrink-0 items-center gap-1.5 rounded-sm px-1.5 text-xs text-fg-muted hover:bg-hover hover:text-fg focus-ring"
          onClick={() => (b.url ? void web("go", { text: b.url }) : setPath((p) => [...p, b.id]))}
          onAuxClick={(e) => e.button === 1 && b.url && void web("new", { text: b.url })}
        >
          {b.url ? <Globe className="size-3.5 shrink-0" /> : <Folder className="size-3.5 shrink-0" />}
          <span className="truncate">{b.title || b.url}</span>
        </button>
      ))}
      {!list.length ? <span className="px-1.5 text-xs text-fg-subtle">{open ? "Nothing in this folder" : "Bookmarks go here. Press the star, or unlock Passwords to bring in yours."}</span> : null}
    </nav>
  );
}

function Tabs({ state }: { state: PpWebState }) {
  return (
    <aside aria-label="Tabs" className="flex w-[232px] shrink-0 flex-col border-l border-border bg-sidebar">
      <button type="button" className="m-2 mb-1 flex h-8 items-center gap-2 rounded-md px-2 text-sm text-fg-muted hover:bg-hover hover:text-fg focus-ring" onClick={() => void web("new")}>
        <Plus className="size-4" /> New tab
      </button>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2 pt-0">
        {state.tabs.map((t) => (
          <li key={t.id} className={cn("group flex h-8 items-center rounded-md hover:bg-hover", t.id === state.active && "bg-active")} onAuxClick={(e) => e.button === 1 && void web("close", { id: t.id })}>
            <button type="button" title={t.title} aria-current={t.id === state.active ? "page" : undefined} className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pl-2 text-left text-sm focus-ring" onClick={() => void web("select", { id: t.id })}>
              {t.loading ? <Spinner size="sm" label="Loading" /> : t.icon ? <img src={t.icon} alt="" className="size-4 shrink-0" /> : <Globe className="size-4 shrink-0 text-fg-subtle" />}
              <span className="truncate">{t.title || t.url || "New tab"}</span>
            </button>
            <button type="button" title="Close (Ctrl+W)" aria-label={`Close ${t.title}`} className={cn("mr-1 flex size-6 shrink-0 items-center justify-center rounded-sm text-fg-subtle hover:bg-active hover:text-fg focus-ring focus-visible:opacity-100 group-hover:opacity-100", t.id !== state.active && "opacity-0")} onClick={() => void web("close", { id: t.id })}>
              <X className="size-3.5" />
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}

function NewTab() {
  const [text, setText] = useState("");
  return (
    <form
      className="flex h-full items-start justify-center px-6 pt-[22vh]"
      onSubmit={(e) => {
        e.preventDefault();
        void web("go", { text });
      }}
    >
      <input autoFocus aria-label="Search or address" spellCheck={false} autoComplete="off" placeholder="Search Google or type an address" className="h-11 w-full max-w-xl rounded-lg border border-border bg-surface px-4 text-base text-fg shadow-sm focus-ring placeholder:text-fg-subtle" value={text} onChange={(e) => setText(e.target.value)} />
    </form>
  );
}
