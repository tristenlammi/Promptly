import { ArrowLeft, ArrowRight, BookmarkPlus, Columns2, Copy, Download, ExternalLink, Eye, EyeOff, Languages, FileDown, Link2, PictureInPicture2, Printer, Repeat, RotateCw, Scissors, Search, Sparkles, StickyNote, TextSearch, TextSelect, Undo2, Clipboard, ClipboardType, Image, CodeXml, KeyRound, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ContextMenu, type MenuEntry } from "@/components/ui";
import type { PpMenuItem, PpPageMenu, PpWebState, PpWebTab } from "@/lib/shell";
import { stage } from "./drag";
import { find } from "./FindBar";
import { toggleChat } from "./keys";
import { savable, savePage, saveText } from "./keep";
import { askAbout, sought } from "./Picked";
import { startTurn } from "./Turn";
import { openPrivately, shown, star, useWebStore, web } from "./store";

const icon = (I: LucideIcon) => <I />;
const say = (text: string) => void navigator.clipboard.writeText(text);

/** Without the separators that would stand first, last or twice. */
export function tidied(list: (MenuEntry | false | null | undefined)[]): MenuEntry[] {
  const all = list.filter((e): e is MenuEntry => !!e);
  return all.filter((e, i) => e.label || (i > 0 && all[i - 1]!.label && all.slice(i).some((x) => x.label)));
}

/** What the menu has for what was pressed. `run`: what the engine does itself. */
export function entries(m: PpPageMenu, tab: PpWebTab, state: PpWebState, run: (item: PpMenuItem) => void): MenuEntry[] {
  const own = (name: string | RegExp, label: string, i: LucideIcon): MenuEntry | null => {
    const item = m.items.find((x) => (typeof name === "string" ? x.name === name : name.test(x.name)));
    return item?.on ? { label, icon: icon(i), onSelect: () => run(item) } : null;
  };
  const words = m.selection?.trim();
  const link = m.link && /^(https?|file):/.test(m.link) ? m.link : null;
  const wide = shown(state).tabs.length;
  const free = !state.private && savable(tab);
  const picture = m.kind === "image";
  const media = m.kind === "video" || m.kind === "audio";
  const line: MenuEntry = {};
  const vault = m.items.flatMap((x) => (x.name === "extension" ? x.items : [])).filter((x) => x.on);
  const about: (MenuEntry | false | null | undefined)[] = [];
  if (link)
    about.push(
      { label: "Open in a new tab", icon: icon(ExternalLink), onSelect: () => void web("new", { text: link, back: true }) },
      { label: "Quick look", icon: icon(Eye), chord: "shift+click", onSelect: () => void web("peek", { text: link }) },
      { label: "Open beside this page", icon: icon(Columns2), disabled: wide > 2, onSelect: () => void web("beside", { text: link }) },
      !state.private && { label: "Open in a private window", icon: icon(EyeOff), onSelect: () => openPrivately(link) },
      line,
      { label: "Copy the link", icon: icon(Link2), onSelect: () => say(m.copy || link) },
      own("saveLinkAs", "Save what it leads to…", Download),
      line,
    );
  else if (m.link) about.push({ label: /^mailto:/.test(m.link) ? "Copy the address" : "Copy the link", icon: icon(Link2), onSelect: () => say(m.link!.replace(/^(mailto|tel):/, "")) }, line);
  if (picture)
    about.push(
      own("copyImage", "Copy the picture", Copy),
      own("saveImageAs", "Save the picture…", Download),
      m.source && /^https?:/.test(m.source) ? { label: "Open the picture in a new tab", icon: icon(Image), onSelect: () => void web("new", { text: m.source!, back: true }) } : null,
      line,
    );
  if (media) about.push(own(/^pictureIn/, "Watch in a floating window", PictureInPicture2), own("loop", "Play it again and again", Repeat), own("saveMediaAs", m.kind === "video" ? "Save the video…" : "Save the sound…", Download), line);
  if (m.editable)
    about.push(own("undo", "Undo", Undo2), line, own("cut", "Cut", Scissors), own("copy", "Copy", Copy), own("paste", "Paste", Clipboard), own("pasteAndMatchStyle", "Paste as plain text", ClipboardType), own("selectAll", "Select all", TextSelect), line, ...vault.map((v) => ({ label: v.label, icon: icon(KeyRound), onSelect: () => run(v) })), line);
  else if (words) about.push(own("copy", "Copy", Copy));
  if (words && !link)
    about.push(
      { label: `Search for "${words.length > 24 ? `${words.slice(0, 23)}…` : words}"`, icon: icon(Search), onSelect: () => void web("new", { text: sought(words), kind: "search" }) },
      free && { label: "Ask about it", icon: icon(Sparkles), onSelect: () => void askAbout(state, words) },
      free && { label: "Save to Notes", icon: icon(StickyNote), onSelect: () => void saveText(tab, words, "note") },
      line,
    );
  // On something of its own the page's entries are only in the way.
  const plain = !tidied(about).length;
  if (plain)
    about.push(
      { label: "Back", icon: icon(ArrowLeft), disabled: !tab.back, onSelect: () => void web("back", { id: tab.id }) },
      { label: "Forward", icon: icon(ArrowRight), disabled: !tab.forward, onSelect: () => void web("forward", { id: tab.id }) },
      { label: "Load again", icon: icon(RotateCw), chord: "mod+r", onSelect: () => void web("reload", { id: tab.id }) },
      line,
      free && { label: "Ask about this page", icon: icon(Sparkles), chord: "mod+shift+e", onSelect: () => (useWebStore.getState().look.chat ? document.querySelector<HTMLTextAreaElement>(".chat textarea")?.focus() : toggleChat()) },
      free && { label: tab.turned && !tab.turned.back ? "Show it as it was written" : "Translate this page", icon: icon(Languages), onSelect: () => startTurn(tab) },
      { label: "Find on this page", icon: icon(TextSearch), chord: "mod+f", onSelect: () => setTimeout(() => find("open"), 60) },
      line,
      state.extension && !state.private && { label: "Bookmark this page", icon: icon(BookmarkPlus), chord: "mod+d", onSelect: () => void star() },
      free && { label: "Save this page to Files", icon: icon(FileDown), onSelect: () => void savePage() },
      { label: "Print", icon: icon(Printer), chord: "mod+p", onSelect: () => void web("print", { id: tab.id }) },
      line,
    );
  // For those who build pages: out of the way, but there.
  if (plain || picture) about.push(own("inspectElement", "Inspect", CodeXml));
  return tidied(about);
}

/** The menu of the right button on a page. The engine's own is long and looks like another program's. */
export function PageMenu({ state }: { state: PpWebState }) {
  const [now, setNow] = useState<PpPageMenu | null>(null);
  const spot = useRef<HTMLSpanElement>(null);
  const chosen = useRef(0);
  useEffect(() => {
    const on = ({ detail }: WindowEventMap["pp-shell:web-menu"]) => {
      const looked = useWebStore.getState().state?.peek?.id === detail.id;
      const pane = looked ? stage.peek : stage.panes.find((p) => p.id === detail.id)?.area;
      if (!pane || !spot.current) return void web("menu", { no: detail.no });
      setNow(detail);
      window.focus();
      const by = window.devicePixelRatio;
      const [x, y] = [pane[0] + detail.x / by, pane[1] + detail.y / by];
      // Once its entries are drawn.
      requestAnimationFrame(() => spot.current?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y })));
    };
    window.addEventListener("pp-shell:web-menu", on);
    return () => window.removeEventListener("pp-shell:web-menu", on);
  }, []);
  const tab = [...state.tabs, ...(state.peek ? [state.peek] : [])].find((t) => t.id === now?.id);
  const items = useMemo(() => {
    if (!now || !tab) return [];
    const mark = (e: MenuEntry): MenuEntry => ({ ...e, ...(e.onSelect ? { onSelect: () => ((chosen.current = now.no), e.onSelect!()) } : {}) });
    return entries(now, tab, state, (item) => void web("menu", { id: now.id, no: now.no, command: item.command })).map(mark);
  }, [now, tab, state]);
  const closed = (open: boolean) => {
    if (open || !now) return;
    // What was chosen last is answered by itself; anything else ends the engine's waiting.
    void web("menu", { no: now.no });
    if (chosen.current !== now.no) void web("focus", { id: now.id });
  };
  return (
    <ContextMenu items={items} onOpenChange={closed}>
      <span ref={spot} aria-hidden className="pointer-events-none fixed left-0 top-0 size-0" />
    </ContextMenu>
  );
}
