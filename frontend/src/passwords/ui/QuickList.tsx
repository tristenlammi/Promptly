// Look A: one list, a search box that already has the cursor, and a copy button on every line.
import { ChevronRight, Copy, FileText, Filter as FilterIcon, FolderPlus, LockKeyhole, Plus, Search, Timer, User, UserPlus, X } from "lucide-react";
import { type KeyboardEvent, memo, type MouseEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { Menu, type MenuItem, MenuButton } from "../../components/shared/Menu";
import type { PopoverAnchor } from "../../components/shared/Popover";
import { useLongPress } from "../../hooks/useLongPress";
import type { Item } from "../core/model";
import { type Chip, fits, linesOf, mainLine, ranked, secondLine } from "../core/show";
import { oftenUsed } from "../core/uses";
import { FolderTools } from "./Connections";
import { Detail } from "./Detail";
import { KIND_LABEL } from "./fields";
import { Button, IconButton, useVault } from "./kit";
import { Marked, off, Ring, spaced, Tile, useCode } from "./parts";
import type { Filter } from "./routes";
import { findTools } from "./tools";

const ROW = 60;
const HEAD = 38;
/** Rows drawn above and below what's on the screen. */
const SPARE = 8;

const CHIPS: { id: Chip; label: string }[] = [
  { id: "all", label: "All" },
  { id: "codes", label: "Codes" },
  { id: "cards", label: "Cards and IDs" },
  { id: "other", label: "Other" },
];

/** `fillOnly`: a code they may fill in but not see has no place among the codes. */
export function matches(i: Item, f: Filter, fillOnly = false): boolean {
  if (!!i.body.archived !== !!f.archived) return false;
  if (f.folderId && i.body.folderId !== f.folderId) return false;
  if (f.tag && !(i.body.tags ?? []).includes(f.tag)) return false;
  if (f.vaultId && i.vaultId !== f.vaultId) return false;
  return fits(i, f.chip) && !(fillOnly && f.chip === "codes");
}

const EVERYTHING: Filter = { chip: "all" };

/** What the filter button offers: only there for who has any of these. A folder, a tag or a vault that's
 *  gone takes its filter with it, so nobody's left in front of an empty list. */
export function useFilterMenu(asked: Filter): { items: MenuItem[]; name: string | null; filter: Filter } {
  const { vault, version, people, go, open } = useVault();
  return useMemo(() => {
    void version;
    const all = vault.allItems({ includeSystem: true });
    const folders = all.filter((i) => i.body.kind === "folder");
    const tags = [...new Set(all.flatMap((i) => i.body.tags ?? []))].sort();
    const shared = people.vaults.filter((v) => v.kind !== "personal" && !vault.isDirect(v.id));
    const archived = all.some((i) => i.body.archived);
    const gone = (!!asked.folderId && !folders.some((f) => f.id === asked.folderId)) || (!!asked.tag && !tags.includes(asked.tag)) || (!!asked.vaultId && people.vaults.length > 0 && !people.vaults.some((v) => v.id === asked.vaultId));
    const filter = gone && vault.unlocked ? EVERYTHING : asked;
    const items: MenuItem[] = [];
    if (shared.length) items.push({ type: "label", label: "Shared vaults" }, ...people.vaults.filter((v) => !vault.isDirect(v.id)).map((v) => ({ id: v.id, label: v.kind === "personal" ? "Only mine" : v.displayName, checked: filter.vaultId === v.id, onSelect: () => go(`vault/${v.id}`) })));
    if (folders.length) items.push({ type: "label", label: "Folders" }, ...folders.map((f) => ({ id: f.id, label: f.body.title, checked: filter.folderId === f.id, onSelect: () => go(`folder/${f.id}`) })));
    if (tags.length) items.push({ type: "label", label: "Tags" }, ...tags.map((t) => ({ id: `t${t}`, label: t, checked: filter.tag === t, onSelect: () => go(`tag/${encodeURIComponent(t)}`) })));
    if (archived) items.push({ type: "divider" }, { label: "Put away", checked: !!filter.archived, onSelect: () => go("archive") });
    if (items.length) items.push({ type: "divider" }, { label: "New folder", icon: FolderPlus, onSelect: () => open({ t: "folder" }) });
    const name = filter.folderId ? folders.find((f) => f.id === filter.folderId)?.body.title ?? "Folder" : filter.tag ? filter.tag : filter.vaultId ? people.vaults.find((v) => v.id === filter.vaultId)?.displayName ?? "Vault" : filter.archived ? "Put away" : null;
    return { items, name, filter };
  }, [vault, version, people, asked, go, open]);
}

type Entry = { top: number; h: number } & ({ head: string } | { head?: undefined; item: Item });

const Row = memo(function Row({ item, top, selected, query, codes, fresh, fillOnly, onOpen, onCopy, onHold, version: _v }: { item: Item; top: number; selected: boolean; query: string; codes: boolean; fresh: boolean; fillOnly: boolean; version: number; onOpen: (id: string) => void; onCopy: (item: Item, line?: string) => void; onHold: (item: Item, from: HTMLElement | MouseEvent) => void }) {
  const press = useLongPress((row) => onHold(item, row));
  const main = mainLine(item, fillOnly);
  const b = item.body;
  const has = (id: string) => linesOf(item, fillOnly).some((l) => l.id === id);
  return (
    <li className="pw-row" data-row={item.id} data-selected={selected || undefined} data-fresh={fresh || undefined} style={{ position: "absolute", left: 0, right: 0, top }} onContextMenu={(e) => onHold(item, e)} {...press}>
      <button type="button" className="pw-row-open" aria-current={selected ? "true" : undefined} onClick={() => onOpen(item.id)}>
        <Tile item={item} />
        <span className="pw-row-words">
          <span className="pw-row-name"><Marked text={b.title || "(no name)"} query={query} /></span>
          <span className="pw-row-sub">{secondLine(item, KIND_LABEL[b.kind] ?? "Entry")}</span>
        </span>
      </button>
      {codes ? (
        <CodeButton item={item} onCopy={onCopy} />
      ) : (
        <>
          {main?.id !== "code" && has("code") && (
            <button type="button" className="ui-ib pw-extra" title="Copy code" aria-label={`Copy the code for ${b.title}`} onClick={() => onCopy(item, "code")}><Timer className="h-[18px] w-[18px]" /></button>
          )}
          {main?.id !== "username" && has("username") && (
            <button type="button" className="ui-ib pw-extra" title="Copy username" aria-label={`Copy the username for ${b.title}`} onClick={() => onCopy(item, "username")}><User className="h-[18px] w-[18px]" /></button>
          )}
          {main && (
            <button type="button" className="ui-ib" title={`Copy ${main.label.toLowerCase()}`} aria-label={`Copy the ${main.label.toLowerCase()} for ${b.title}`} onClick={() => onCopy(item, main.id)}><Copy className="h-[18px] w-[18px]" /></button>
          )}
        </>
      )}
    </li>
  );
});

export function CodeButton({ item, onCopy }: { item: Item; onCopy: (item: Item, line?: string) => void }) {
  const { code, left, seconds, error } = useCode(item.body.totp);
  if (error) return <span className="ui-small px-2">Doesn't work</span>;
  // "Ask for my vault password first" counts here too: no numbers, and copying asks.
  if (item.body.reprompt) return (
    <button type="button" className="pw-codebtn" aria-label={`Copy the code for ${item.body.title}, asks for your vault password`} onClick={() => onCopy(item, "code")}>
      <span className="pw-code text-[var(--text-muted)]" aria-hidden="true">••• •••</span>
      <span className="text-[var(--text-muted)]"><LockKeyhole className="h-[18px] w-[18px]" /></span>
    </button>
  );
  return (
    <button type="button" className="pw-codebtn" aria-label={`Copy the code for ${item.body.title}`} onClick={() => onCopy(item, "code")}>
      <span className="pw-code" data-testid="totp-code">{spaced(code)}</span>
      <span className="text-[var(--text-muted)]"><Ring left={left} label={`${seconds} seconds left`} /></span>
    </button>
  );
}

export function QuickList({ filter: asked, openId, onOpen, onClose, fresh, focusSearch }: { filter: Filter; openId: string | null; onOpen: (id: string, how?: "keys") => void; onClose: () => void; fresh: string | null; /** Goes up when Ctrl+K is pressed. */ focusSearch: number }) {
  const { vault, version, uses, people, copyLine, open, go, wide } = useVault();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const q = query.trim();
  const menu = useFilterMenu(asked);
  const filter = menu.filter;

  const fills = useMemo(() => new Set(people.vaults.filter((v) => v.role === "fill").map((v) => v.id)), [people.vaults]);
  const { often, rest } = useMemo(() => {
    void version;
    if (!vault.unlocked) return { often: [], rest: [] };
    const found = ranked(vault.search(q), q, uses).filter((i) => matches(i, filter, fills.has(i.vaultId)));
    if (q || filter.chip !== "all" || filter.folderId || filter.tag || filter.vaultId || filter.archived) return { often: [], rest: found };
    const top = oftenUsed(found, uses);
    const on = new Set(top.map((i) => i.id));
    return { often: top, rest: found.filter((i) => !on.has(i.id)) };
    // Not on every count: a line mustn't jump away under the finger that copied it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vault, q, filter, version, fills]);
  const shown = useMemo(() => [...often, ...rest], [often, rest]);
  const places = useMemo(() => (q.length > 2 ? findTools(q) : []), [q]);

  // Beside the list there's always one opened: what was picked, or else the first.
  const selected = wide ? (q ? (picked && shown.some((i) => i.id === picked) ? picked : shown[0]?.id) : openId && vault.get(openId) ? openId : shown[0]?.id) ?? null : null;
  const openItem = openId ? vault.get(openId) : undefined;
  const detail = wide ? (selected ? vault.get(selected) : undefined) : openItem;

  const entries = useMemo(() => {
    const out: Entry[] = [];
    let top = 0;
    const head = (text: string) => {
      out.push({ head: text, top, h: HEAD });
      top += HEAD;
    };
    const put = (item: Item) => {
      out.push({ item, top, h: ROW });
      top += ROW;
    };
    if (often.length) head("Often used");
    often.forEach(put);
    if (often.length && rest.length) head("Everything else");
    rest.forEach(put);
    return { out, height: top };
  }, [often, rest]);

  // Only what's on the screen is drawn, so two thousand are as quick as twenty.
  const [view, setView] = useState({ top: 0, h: 900 });
  useLayoutEffect(() => {
    const el = rows.current;
    if (!el) return;
    const look = () => setView((v) => (v.top === el.scrollTop && v.h === el.clientHeight ? v : { top: el.scrollTop, h: el.clientHeight || 900 }));
    look();
    el.addEventListener("scroll", look, { passive: true });
    const size = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(look);
    size?.observe(el);
    return () => {
      el.removeEventListener("scroll", look);
      size?.disconnect();
    };
  }, []);
  const drawn = entries.out.filter((e) => entries.out.length < 60 || (e.top + e.h > view.top - SPARE * ROW && e.top < view.top + view.h + SPARE * ROW));

  const toRow = useCallback(
    (id: string) => {
      const el = rows.current;
      const e = entries.out.find((x) => x.head === undefined && x.item.id === id);
      if (!el || !e) return;
      if (e.top - HEAD < el.scrollTop) el.scrollTop = Math.max(0, e.top - HEAD);
      else if (e.top + e.h + 12 > el.scrollTop + el.clientHeight) el.scrollTop = e.top + e.h + 12 - el.clientHeight;
    },
    [entries],
  );
  useEffect(() => {
    if (rows.current) rows.current.scrollTop = 0;
  }, [q, filter]);
  useEffect(() => {
    if (fresh) toRow(fresh);
  }, [fresh, toRow]);

  useEffect(() => {
    if (wide || focusSearch) search.current?.focus({ preventScroll: true });
    if (focusSearch) search.current?.select();
  }, [focusSearch, wide]);

  // On a phone: into what was opened, and back to the line it came from.
  const wasOpen = useRef<string | null>(null);
  const [last, setLast] = useState<Item | undefined>(undefined);
  useEffect(() => {
    if (openItem) setLast(openItem);
  }, [openItem]);
  useEffect(() => {
    if (wide) return;
    if (openId && !wasOpen.current) document.querySelector<HTMLElement>(".pw-detail [data-back]")?.focus({ preventScroll: true });
    if (!openId && wasOpen.current) document.querySelector<HTMLElement>(`[data-row="${CSS.escape(wasOpen.current)}"] .pw-row-open`)?.focus({ preventScroll: true });
    wasOpen.current = openId;
  }, [openId, wide]);

  const pick = (id: string, how?: "keys") => {
    if (q && wide) setPicked(id);
    onOpen(id, how);
  };
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    const at = shown.findIndex((i) => i.id === (selected ?? picked));
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = shown[Math.max(0, Math.min(shown.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))];
      if (!next) return;
      setPicked(next.id);
      if (wide) onOpen(next.id, "keys");
      toRow(next.id);
      setSaid(`${next.body.title}, ${secondLine(next, "")}`);
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      const item = (wide && selected ? vault.get(selected) : undefined) ?? (picked ? shown.find((i) => i.id === picked) : undefined) ?? shown[0];
      if (!item || (!q && !wide)) return;
      e.preventDefault();
      void copyLine(item, e.shiftKey ? "username" : e.ctrlKey || e.metaKey ? "code" : undefined);
    } else if (e.key === "Escape" && query) {
      e.preventDefault();
      setQuery("");
      setPicked(null);
    }
  };
  const stableOpen = useRef(pick);
  stableOpen.current = pick;
  const openRow = useCallback((id: string) => stableOpen.current(id), []);
  const copyRow = useCallback((item: Item, line?: string) => void copyLine(item, line), [copyLine]);
  // Held with a finger, or a right-click: everything it can give, without opening it.
  const [held, setHeld] = useState<{ item: Item; anchor: PopoverAnchor; lift: boolean; open: boolean } | null>(null);
  const holdRow = useCallback((item: Item, from: HTMLElement | MouseEvent) => {
    if (from instanceof HTMLElement) return setHeld({ item, anchor: from, lift: true, open: true });
    from.preventDefault();
    // Android says "right-click" for a finger that stays down.
    const touch = (from.nativeEvent as PointerEvent).pointerType === "touch";
    setHeld({ item, anchor: touch ? (from.currentTarget as HTMLElement) : { x: from.clientX, y: from.clientY }, lift: touch, open: true });
  }, []);
  const holdItems = (item: Item): MenuItem[] => [
    ...linesOf(item, fills.has(item.vaultId)).filter((l) => !l.still).slice(0, 4).map((l): MenuItem => ({ label: `Copy ${l.label.toLowerCase()}`, icon: l.as === "code" ? Timer : l.id === "username" ? User : Copy, onSelect: () => copyRow(item, l.id) })),
    { type: "divider" },
    vault.isOwn(item.vaultId) && { label: "Share", icon: UserPlus, onSelect: () => open({ t: "share", id: item.id }) },
    { label: "Open it", icon: ChevronRight, onSelect: () => openRow(item.id) },
  ];
  const nothing = !vault.unlocked ? false : !shown.length;
  const none = nothing && !q && filter.chip === "all" && !menu.name;

  return (
    <div className="pw-list" data-wide={wide || undefined} data-empty={(wide && none) || undefined} data-pushed={(!wide && !!openItem) || undefined}>
      <section className="pw-side" aria-label="Your vault" {...off(!wide && !!openItem)}>
        <div className="pw-find">
          <label className="ui-field ui-fieldbox pw-search">
            <Search aria-hidden className="h-5 w-5 shrink-0 text-[var(--text-muted)]" />
            <input
              ref={search}
              role="searchbox"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              spellCheck={false}
              aria-label="Search your vault"
              aria-keyshortcuts="Control+K"
              placeholder="Search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPicked(null);
              }}
              onKeyDown={keys}
            />
            {query && (
              <button type="button" aria-label="Clear search" className="ui-reach relative grid h-6 w-6 shrink-0 place-items-center text-[var(--text-muted)]" onClick={() => { setQuery(""); search.current?.focus(); }}><X className="h-4 w-4" /></button>
            )}
          </label>
          <Button kind="primary" className="pw-add" aria-label="Add" title="Add" onClick={() => open({ t: "add", title: shown.length ? undefined : q || undefined, folderId: filter.folderId, vaultId: filter.vaultId, kind: filter.chip === "cards" ? "card" : filter.chip === "other" ? "note" : "login" })}><Plus className="h-[22px] w-[22px]" /></Button>
        </div>
        {!none && <div className="pw-chips">
          {CHIPS.map((c) => (
            <button key={c.id} type="button" className="ui-chip ui-reach" aria-pressed={filter.chip === c.id && !menu.name} data-on={(filter.chip === c.id && !menu.name) || undefined} onClick={() => go(c.id)}>{c.label}</button>
          ))}
          {menu.items.length > 0 && (
            <MenuButton label="Folders, tags and vaults" items={menu.items} placement="bottom-end" className="ui-chip ui-reach ml-auto">
              <span className="sr-only">Folders, tags and vaults</span>
              <FilterIcon className="h-4 w-4" />
              {menu.name && <span className="max-w-[9rem] truncate">{menu.name}</span>}
            </MenuButton>
          )}
        </div>}
        {menu.name && (
          <div className="flex items-center gap-2 px-6 pb-1">
            <h2 className="ui-heading min-w-0 flex-1 truncate">{menu.name}</h2>
            {filter.folderId && <FolderTools folderId={filter.folderId} />}
            <IconButton label="Show everything" onClick={() => go("all")}><X className="h-[18px] w-[18px]" /></IconButton>
          </div>
        )}
        <div ref={rows} className="pw-rows promptly-scroll" data-wide={wide || undefined}>
          {shown.length > 0 && (
            <ul aria-label="Items" style={{ height: entries.height }}>
              {drawn.map((e) =>
                e.head !== undefined ? (
                  <li key={e.head} role="presentation" className="pw-head" style={{ position: "absolute", left: 0, right: 0, top: e.top }}><h3>{e.head}</h3></li>
                ) : (
                  <Row key={e.item.id} item={e.item} top={e.top} version={version} selected={e.item.id === (selected ?? (q ? picked : null))} query={q} codes={filter.chip === "codes"} fresh={e.item.id === fresh} fillOnly={fills.has(e.item.vaultId)} onOpen={openRow} onCopy={copyRow} onHold={holdRow} />
                ),
              )}
            </ul>
          )}
          {nothing && !none && (
            <div className="pw-big pt-12">
              <p className="text-[16px]">{q ? `Nothing called “${q}”` : filter.chip === "codes" ? "No one-time codes yet" : "Nothing here yet"}</p>
              {filter.chip === "codes" && !q ? <p className="ui-small max-w-[260px]">Add one to a login, and it's ready beside its password.</p> : <Button onClick={() => open({ t: "add", title: q || undefined, kind: filter.chip === "cards" ? "card" : filter.chip === "other" ? "note" : "login", folderId: filter.folderId, vaultId: filter.vaultId })}>Add it</Button>}
            </div>
          )}
          {none && <FirstDay />}
          {places.length > 0 && (
            <div className="pt-2">
              <h3 className="pw-head">In Settings</h3>
              {places.map((t) => (
                <button key={t.id} type="button" className="ui-row" onClick={() => go(t.route)}>
                  <t.icon className="h-[18px] w-[18px] text-[var(--text-muted)]" />
                  <span className="ui-row-title">{t.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        {wide && !none && <p className="pw-hint"><kbd>↑</kbd><kbd>↓</kbd> to choose, <kbd>Enter</kbd> copies the password</p>}
        <span className="sr-only" aria-live="polite">{said}</span>
        <Menu open={!!held?.open} onClose={() => setHeld((h) => h && { ...h, open: false })} anchor={held?.anchor ?? null} items={held ? holdItems(held.item) : []} lift={held?.lift} label={held?.item.body.title || "Entry"} />
      </section>
      {!(wide && none) && <section className="pw-detail promptly-scroll" aria-label="Details" {...off(!wide && !openItem)}>
        {detail ?? last ? <Detail key={(detail ?? last)!.id} item={(detail ?? last)!} onBack={wide ? undefined : onClose} /> : wide ? <p className="grid h-full place-items-center text-[var(--text-muted)]">Choose something on the left.</p> : null}
      </section>}
    </div>
  );
}

/** An empty vault: the two ways to fill it. */
export function FirstDay() {
  const { open, go } = useVault();
  return (
    <div className="pw-big px-2 pt-10">
      <h2 className="text-[18px] font-semibold">Your vault is empty</h2>
      <p className="ui-small max-w-[280px]">Bring in the passwords you have, or start with one.</p>
      <div className="mt-2 grid w-full max-w-[260px] gap-2">
        <Button block onClick={() => go("transfer")}><FileText className="h-4 w-4" /> Bring in passwords</Button>
        <Button block kind="ghost" onClick={() => open({ t: "add" })}><Plus className="h-4 w-4" /> Add a login</Button>
      </div>
    </div>
  );
}

