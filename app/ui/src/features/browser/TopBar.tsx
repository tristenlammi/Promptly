import { ArrowLeft, ArrowRight, ArrowUpCircle, ArrowUpRight, Download, Ellipsis, EyeOff, FileDown, FolderInput, FolderOpen, History, KeyRound, Languages, Laptop, LayoutTemplate, Lock, Minus, Plus, Printer, RotateCw, Search, Settings, Sparkles, Square, Star, TextSearch, TextSelect, Undo2, X, ZoomIn } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, DropdownMenu, Popover, Spinner } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { PpWebState, PpWebTab } from "@/lib/shell";
import { useAsks } from "./chat/asks";
import { inStepHere, sendEntry, SendButton, useSync } from "./devices";
import { toggleChat } from "./keys";
import { openAppSettings } from "@/features/promptly/store";
import { useUpdateStore } from "@/features/updates/store";
import { held, isMac, keyText } from "@/lib/keys/chords";
import { Omnibox } from "./history/Omnibox";
import { toggleHistory } from "./history/open";
import { savable, savePage } from "./keep";
import { openImport } from "./importing";
import { find } from "./FindBar";
import { pickedEntries } from "./Picked";
import { ShieldButton } from "./Shield";
import { SiteButton, Zoom, ZoomChip } from "./Site";
import { startTurn, TurnButton } from "./Turn";
import { addressOf, flat, hostOf, openPrivate, star, useWebStore, web } from "./store";
import { loadLock, lockEntries, useLock } from "./VaultLock";

/** Moves the window by an empty part of the top row or of the tabs; twice makes it as large as the screen. */
export const handle = {
  onMouseDown: (e: React.MouseEvent) => {
    if (e.button !== 0 || !(e.target as HTMLElement).hasAttribute("data-handle")) return;
    void web("win", { text: e.detail === 2 ? "max" : "drag" });
  },
};

export function WindowButtons({ maximised }: { maximised: boolean }) {
  // A Mac draws its own, in the left corner.
  if (isMac) return null;
  return (
    <div className="ctl">
      <button type="button" tabIndex={-1} title="Minimise" aria-label="Minimise" onClick={() => void web("win", { text: "min" })}>
        <Minus className="i" />
      </button>
      <button type="button" tabIndex={-1} title={maximised ? "Restore" : "Maximise"} aria-label={maximised ? "Restore" : "Maximise"} onClick={() => void web("win", { text: "max" })}>
        {maximised ? <Copies /> : <Square className="i" />}
      </button>
      <button type="button" tabIndex={-1} className="shut" title="Close" aria-label="Close the window" onClick={() => void web("win", { text: "close" })}>
        <X className="i" />
      </button>
    </div>
  );
}

const Copies = () => (
  <svg className="i" viewBox="0 0 24 24" aria-hidden>
    <rect x="3" y="7" width="14" height="14" rx="2" />
    <path d="M8 3h11a2 2 0 0 1 2 2v11" />
  </svg>
);

export function Nav({ tab }: { tab: PpWebTab | null }) {
  // The middle button (or Ctrl) opens that page in a tab behind this one.
  const to = (step: "back" | "forward" | "reload") => ({
    onClick: (e: React.MouseEvent) => void (held(e) ? web(step, { back: true }) : web(step)),
    onAuxClick: (e: React.MouseEvent) => void (e.button === 1 && web(step, { back: true })),
  });
  return (
    <>
      <Icon label="Back" hint={isMac ? "⌘[" : "Alt+Left"} disabled={!tab?.back && !tab?.trouble?.held} {...to("back")}>
        <ArrowLeft className="i" />
      </Icon>
      <Icon label="Forward" hint={isMac ? "⌘]" : "Alt+Right"} disabled={!tab?.forward} {...to("forward")}>
        <ArrowRight className="i" />
      </Icon>
      {tab?.loading ? (
        <Icon label="Stop" onClick={() => void web("stop")}>
          <X className="i" />
        </Icon>
      ) : (
        <Icon label="Load again" hint={keyText("mod+r")} disabled={!tab?.url} {...to("reload")}>
          <RotateCw className="i" />
        </Icon>
      )}
    </>
  );
}

function Icon({ label, hint, className, children, ...rest }: { label: string; hint?: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={cn("ib", className)} title={hint ? `${label} (${hint})` : label} aria-label={label} {...rest}>
      {children}
    </button>
  );
}

export function StarButton({ tab, ready }: { tab: PpWebTab | null; ready: boolean }) {
  const on = useWebStore((s) => !!tab?.url && flat(s.marks).some((b) => b.url === tab.url));
  return (
    <Icon label={on ? "Remove the bookmark" : "Bookmark this page"} hint={keyText("mod+d")} aria-pressed={on} disabled={!tab?.url || !ready} onClick={() => void star()}>
      <Star className={cn("i", on && "lit")} />
    </Icon>
  );
}

/** The address box. At rest it shows the site's name brighter than the rest of the address. */
export function Address({ tab, state, small = false }: { tab: PpWebTab | null; state: PpWebState; small?: boolean }) {
  const asked = useWebStore((s) => s.asked);
  const [typed, setTyped] = useState<string | null>(null);
  const whole = useRef<HTMLDivElement>(null);
  const id = tab?.id;
  useEffect(() => setTyped(null), [id]);
  const first = useRef(asked);
  useEffect(() => {
    if (first.current === asked) return;
    first.current = asked;
    window.focus();
    setTyped((had) => had ?? addressOf(useWebStore.getState().state?.tabs.find((t) => t.id === id)));
  }, [asked, id]);
  const vault = state.panel === "vault";
  const url = vault ? "" : addressOf(tab);
  const host = hostOf(url);
  const from = host ? url.indexOf(host) + host.length : 0;
  const site = state.panel === "site";
  return (
    <div ref={whole} className={cn("addr", typed !== null && "typing")}>
      {host && typed === null ? (
        <SiteButton tab={{ ...tab!, url }} />
      ) : (
        <span className="site">{vault ? <KeyRound className="i" /> : <Search className="i" />}</span>
      )}
      {typed === null ? (
        <button type="button" className="u" onFocus={() => undefined} onClick={() => setTyped(url)}>
          {vault ? (
            <b>Passwords</b>
          ) : host ? (
            <>
              <b>{host.replace(/^www\./, "")}</b>
              {decode(url.slice(from))}
            </>
          ) : (
            "Search or type an address"
          )}
        </button>
      ) : (
        <div className="u">
          <Omnibox tab={id ?? null} start={typed} again={asked} anchor={whole} onLeave={(back) => (setTyped(null), back && void web("focus"))} />
        </div>
      )}
      {typed === null && !vault ? <ZoomChip /> : null}
      {tab && host && typed === null ? <TurnButton tab={tab} /> : null}
      {tab && host && state.shield ? <ShieldButton tab={tab} state={state.shield} /> : null}
      {host && !state.private ? (
        <Icon label={state.unlocked ? (Number(state.badge) ? `Passwords: ${state.badge} for this site` : state.badge === "PK" ? "Passwords: a passkey for this site" : "Passwords for this site") : "Passwords: locked"} className={cn("key", site && "on")} aria-pressed={site} disabled={!state.extension} onClick={() => void web("panel", { text: "site" })}>
          <KeyRound className="i" />
          {state.unlocked && state.badge ? <span className={state.badge === "!" ? "asks" : "has"}>{state.badge === "!" ? "!" : null}</span> : null}
        </Icon>
      ) : null}
      {vault || state.private ? null : <SendButton tab={tab} />}
      {small || state.private ? null : <StarButton tab={vault ? null : tab} ready={state.extension} />}
    </div>
  );
}

/** Opens the chat beside the page. A dot says that it waits for the person. */
export function ChatButton() {
  const on = useWebStore((s) => s.look.chat);
  const waits = useAsks((s) => s.cards.length > 0);
  return (
    <Icon label={on ? "Close Ask" : waits ? "Ask, it is waiting for you" : "Ask about this page"} hint={keyText("mod+shift+e")} className={cn(on && "on")} aria-pressed={on} onClick={toggleChat}>
      <Sparkles className="i" />
      {waits && !on ? <span className="dot wait" /> : null}
    </Icon>
  );
}

const decode = (path: string) => {
  const plain = path === "/" ? "" : path;
  try {
    return decodeURI(plain);
  } catch {
    return plain;
  }
};

export function Downloads({ state }: { state: PpWebState }) {
  const { downloads } = state;
  const busy = downloads.filter((d) => d.done === null).length;
  return (
    <Popover
      align="end"
      className="w-80 p-1.5"
      trigger={
        <button type="button" className="ib" title="Downloads" aria-label={busy ? `Downloads, ${busy} coming in` : "Downloads"}>
          <Download className="i" />
          {busy ? <span className="dot">{busy}</span> : null}
        </button>
      }
    >
      {downloads.length ? (
        <>
          <ul className="max-h-80 overflow-y-auto">
            {downloads.map((d) => (
              <li key={d.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-hover">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium" title={d.name}>
                    {d.name}
                  </p>
                  <p className={cn("text-xs", d.done === false ? "text-danger-text" : "text-fg-muted")}>{d.done === null ? "Downloading" : d.done ? "In your Downloads folder" : "Did not finish"}</p>
                </div>
                {d.done === null ? <Spinner size="sm" label="Downloading" /> : null}
                {d.done ? (
                  <>
                    <Button variant="ghost" size="sm" aria-label={`Open ${d.name}`} title="Open" icon={<ArrowUpRight />} onClick={() => void web("download-open", { id: d.id })} />
                    <Button variant="ghost" size="sm" aria-label={`Show ${d.name} in its folder`} title="Show in its folder" icon={<FolderOpen />} onClick={() => void web("download-show", { id: d.id })} />
                  </>
                ) : null}
              </li>
            ))}
          </ul>
          <div className="mt-1 border-t border-border pt-1">
            <Button variant="ghost" size="sm" onClick={() => void web("downloads-clear")}>
              Clear this list
            </Button>
          </div>
        </>
      ) : (
        <p className="px-2 py-3 text-fg-muted">Files you download show up here.</p>
      )}
    </Popover>
  );
}

export function More({ state, tab }: { state: PpWebState; tab: PpWebTab | null }) {
  const update = useUpdateStore((s) => (s.later && s.later === s.state?.version ? s.later : null));
  const lock = useLock();
  const look = useWebStore((s) => s.look);
  const sync = useSync((s) => s.now);
  return (
    <DropdownMenu
      trigger={
        <button type="button" className="ib" title="Menu" aria-label="Menu" onPointerEnter={() => state.extension && void loadLock()} onFocus={() => state.extension && void loadLock()}>
          <Ellipsis className="i" />
        </button>
      }
      items={[
        ...(update ? [{ label: `Update to ${update}`, icon: <ArrowUpCircle />, onSelect: () => openAppSettings("about") }, {}] : []),
        { label: "New tab", icon: <Plus />, chord: "mod+t", onSelect: () => void web("new") },
        { label: "New private window", icon: <EyeOff />, chord: "mod+shift+n", onSelect: openPrivate },
        { label: "Open the last closed tab", icon: <Undo2 />, chord: "mod+shift+t", disabled: !state.closed, onSelect: () => void web("reopen") },
        { label: "History", icon: <History />, chord: "mod+h", onSelect: toggleHistory },
        ...(sync?.tabs && inStepHere(state) ? [{ label: "Open on your other computers", icon: <Laptop />, onSelect: () => useSync.setState({ elsewhere: true }) }] : []),
        {},
        { label: "Passwords and bookmarks", icon: <KeyRound />, disabled: !state.extension, onSelect: () => void web("panel", { text: "vault" }) },
        { label: "Lock the vault", icon: <Lock />, disabled: !state.extension || !lock, items: state.extension && lock ? lockEntries(lock) : undefined },
        { label: "Save this page to Files", icon: <FileDown />, disabled: !savable(tab), onSelect: () => void savePage() },
        ...sendEntry(sync, { tabs: tab ? [tab] : [] }, "Send this page to"),
        { label: tab?.turned && !tab.turned.back ? "Show this page as it was written" : "Translate this page", icon: <Languages />, disabled: !savable(tab) || !!tab?.trouble || !!state.private, onSelect: () => tab && startTurn(tab) },
        { label: "Find on this page", icon: <TextSearch />, chord: "mod+f", disabled: !tab?.url || !!tab.trouble, onSelect: () => setTimeout(() => find("open"), 60) },
        { row: <><ZoomIn /><span className="flex-1">Size of the pages</span><Zoom /></> },
        { label: "Print", icon: <Printer />, disabled: !tab?.url, onSelect: () => void web("print") },
        {},
        { label: "When text is selected", icon: <TextSelect />, items: pickedEntries(look) },
        { label: "Change layout", icon: <LayoutTemplate />, onSelect: () => useWebStore.setState({ choosing: true }) },
        { label: "Import from another browser", icon: <FolderInput />, disabled: !state.extension, onSelect: () => setTimeout(openImport, 60) },
        { label: "Settings", icon: <Settings />, onSelect: () => openAppSettings("browser") },
      ]}
    />
  );
}
