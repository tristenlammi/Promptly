// Look B: what's used every day as tiles, cards in a stack, and one thing opened at a time. The
// same parts and sheets as the quick list, laid out for people who like to look rather than type.
import { Check, ChevronRight, ExternalLink, Filter as FilterIcon, Link2, Lock, Pencil, Plus, Repeat2, Search, Settings, ShieldCheck, Star, X } from "lucide-react";
import { type KeyboardEvent, memo, type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { MenuButton } from "../../components/shared/Menu";
import { type Finding, reasonText } from "../core/checkup";
import type { Item } from "../core/model";
import { andList, inFours, last4, type Line, linesOf, mainLine, ranked, runsOut, secondLine, siteOf } from "../core/show";
import { oftenUsed, worthOf } from "../core/uses";
import { useBackLayer } from "./backstack";
import { FolderTools } from "./Connections";
import { Closed, ConflictPicker, Extras, useEntry, whoText } from "./Detail";
import { ReminderPanel } from "./ExpiryAlerts";
import { KIND_LABEL } from "./fields";
import { Button, Callout, Eyelet, IconButton, Modal, safeHref, Spinner, useReveal, useVault } from "./kit";
import { CopyLine, dayText, DrawnTick, Face, Faces, Marked, off, Tile } from "./parts";
import type { Person } from "./people";
import { PromptlyMenuSlot, PromptlyNavContext } from "./PromptlyMenu";
import { CodeButton, FirstDay, matches, useFilterMenu } from "./QuickList";
import type { Filter } from "./routes";
import { ChangeToo, KeyWarning, SameWords, useCandidates, useSharing } from "./Sheets";
import { findTools } from "./tools";

const PLASTIC = new Set(["card", "document"]);
const STEP = 80;

type Props = { filter: Filter; openId: string | null; onOpen: (id: string) => void; onClose: () => void; /** Goes up when Ctrl+K is pressed. */ focusSearch: number; /** What was typed to get there. */ first: string; notices: ReactNode };

export function Wallet({ filter: asked, openId, onOpen, onClose, focusSearch, first, notices }: Props) {
  const { vault, version, uses, wide, open, go, lock, check, people, copyLine } = useVault();
  const framed = !!useContext(PromptlyNavContext);
  /** The search is open, with this typed already. */
  const [finding, setFinding] = useState<string | null>(null);
  const [deck, setDeck] = useState(false);
  const from = useRef<DOMRect | null>(null);
  const menu = useFilterMenu(asked);
  const filter = menu.filter;
  const picked = filter.chip !== "all" || !!menu.name;

  const fills = useMemo(() => new Set(people.vaults.filter((v) => v.role === "fill").map((v) => v.id)), [people.vaults]);
  const { everyDay, cards, all } = useMemo(() => {
    void version;
    if (!vault.unlocked) return { everyDay: [], cards: [], all: [] };
    const items = vault.allItems();
    const here = items.filter((i) => matches(i, filter, fills.has(i.vaultId)));
    if (picked) return { everyDay: [], cards: [], all: here };
    const most = wide ? 6 : 8;
    const often = oftenUsed(here.filter((i) => !PLASTIC.has(i.body.kind)), uses, most).slice(0, wide ? 12 : 8);
    // Not used much yet: filled up with logins, so the row isn't three tiles and a gap.
    const rest = often.length < most ? here.filter((i) => i.body.kind === "login" && !often.includes(i)).sort((a, b) => worthOf(uses, b.id) - worthOf(uses, a.id)).slice(0, most - often.length) : [];
    return { everyDay: [...often, ...rest], cards: here.filter((i) => PLASTIC.has(i.body.kind)).sort((a, b) => Number(a.body.kind !== "card") - Number(b.body.kind !== "card")), all: here.filter((i) => !PLASTIC.has(i.body.kind)) };
    // Not on every count: a tile mustn't jump away under the finger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vault, version, filter, wide, picked, fills]);
  const groups = people.vaults
    .filter((v) => v.kind === "shared")
    .map((v) => ({ v, name: people.nameOf(v.id), who: people.inVault(v.id), items: all.filter((i) => i.vaultId === v.id) }))
    .filter((g) => g.items.length)
    .sort((a, b) => Number(b.name === "Everyone at home") - Number(a.name === "Everyone at home") || b.items.length - a.items.length)
    .slice(0, 3);

  useEffect(() => {
    if (focusSearch) setFinding(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusSearch]);
  const show = useCallback(
    (id: string, el?: HTMLElement | null) => {
      from.current = (el?.querySelector(".pw-tile") ?? el)?.getBoundingClientRect() ?? null;
      onOpen(id);
    },
    [onOpen],
  );
  const opened = openId ? vault.get(openId) : undefined;
  const empty = vault.unlocked && !picked && !all.length && !cards.length;
  const n = check.list?.length ?? 0;

  const ask = <button type="button" className="pw-ask" data-wide={wide || undefined} aria-keyshortcuts="Control+K" onClick={() => setFinding("")}><Search className="h-5 w-5" /> Find a login or a card</button>;
  const nudge = n > 0 && <button type="button" className="pw-nudge" data-testid="nudge" onClick={() => setDeck(true)}><ShieldCheck className="h-5 w-5" /><span className="flex-1">{n === 1 ? "One password" : `${n} passwords`} to change</span><ChevronRight className="h-4 w-4 text-[var(--text-muted)]" /></button>;
  const tiles = everyDay.length > 0 && (
    <section className="pw-wall">
      <h2 className="pw-wh2">Every day</h2>
      <div className="pw-apps">
        {everyDay.map((i) => (
          <button key={i.id} type="button" className="pw-app" data-row={i.id} onClick={(e) => show(i.id, e.currentTarget)}><Tile item={i} size={68} /><span>{i.body.title}</span></button>
        ))}
      </div>
    </section>
  );
  const stack = cards.length > 0 && (
    <section className="pw-wall">
      <h2 className="pw-wh2">Wallet</h2>
      <div className="pw-stack">{cards.map((i, k) => <Plastic key={i.id} item={i} hue={k % 4} onOpen={(el) => show(i.id, el)} />)}</div>
    </section>
  );
  const home = groups.map((g) => (
    <section key={g.v.id} className="pw-wall">
      <div className="flex items-center justify-between gap-3">
        <h2 className="pw-wh2 truncate">{vault.isDirect(g.v.id) && g.name !== "Everyone at home" ? `With ${g.name}` : g.name}</h2>
        <Faces people={g.who} />
      </div>
      <ul>{g.items.slice(0, 5).map((i) => <Line58 key={i.id} item={i} version={version} onOpen={show} />)}</ul>
      {g.items.length > 5 && <Button kind="ghost" className="w-fit !-ml-2" onClick={() => go(`vault/${g.v.id}`)}>All {g.items.length}</Button>}
    </section>
  ));
  const every = (
    <section className="pw-wall">
      <div className="flex min-h-8 items-center gap-2">
        <h2 className="pw-wh2 min-w-0 flex-1 truncate">{menu.name ?? (filter.chip === "codes" ? "One-time codes" : filter.chip === "cards" ? "Cards and IDs" : filter.chip === "other" ? "Other" : "Everything")}</h2>
        {filter.folderId && <FolderTools folderId={filter.folderId} />}
        {menu.items.length > 0 && <MenuButton label="Folders, tags and vaults" items={menu.items}><span className="sr-only">Folders, tags and vaults</span><FilterIcon className="h-[18px] w-[18px]" /></MenuButton>}
        {picked && <IconButton label="Show everything" onClick={() => go("all")}><X className="h-[18px] w-[18px]" /></IconButton>}
      </div>
      <Everything items={all} version={version} codes={filter.chip === "codes"} onOpen={show} onCopy={(i, l) => void copyLine(i, l)} />
      {!all.length && <Callout>Nothing here yet.</Callout>}
    </section>
  );
  return (
    <>
      <div className="pw-wallet promptly-scroll" data-testid="wallet" {...off(finding !== null)}>
        <header className="pw-wallet-top" data-framed={framed || undefined}>
          {framed && <PromptlyMenuSlot />}
          <h1>Passwords</h1>
          {wide && ask}
          <IconButton label="Add" onClick={() => open({ t: "add", folderId: filter.folderId, vaultId: filter.vaultId })}><Plus className="h-6 w-6" /></IconButton>
          <IconButton label="Settings" onClick={() => go("settings")}><Settings className="h-5 w-5" /></IconButton>
          <IconButton label="Lock" onClick={() => void lock()}><Lock className="h-5 w-5" /></IconButton>
        </header>
        {notices}
        {empty ? (
          <FirstDay />
        ) : picked ? (
          <div className="pw-wallet-in">{!wide && ask}{every}</div>
        ) : wide ? (
          <div className="pw-wallet-in" data-wide="">
            <div className="pw-wallet-col">{tiles}{every}</div>
            <div className="pw-wallet-col">{nudge}{stack}{home}</div>
          </div>
        ) : (
          <div className="pw-wallet-in"><div className="grid gap-3">{ask}{nudge}</div>{tiles}{stack}{home}{every}</div>
        )}
      </div>
      {finding !== null && <Find first={finding} onClose={() => setFinding(null)} onOpen={(id, el) => { setFinding(null); show(id, el); }} />}
      {opened && <Opened key={opened.id} item={opened} from={from} onClose={onClose} />}
      {deck && <Deck onClose={() => setDeck(false)} />}
    </>
  );
}

const Line58 = memo(function Line58({ item, onOpen, onCopy, codes, version: _v }: { item: Item; version: number; codes?: boolean; onOpen: (id: string, el: HTMLElement) => void; onCopy?: (item: Item, line?: string) => void }) {
  return (
    <li className="pw-row pw-everyrow" data-row={item.id}>
      <button type="button" className="pw-row-open" onClick={(e) => onOpen(item.id, e.currentTarget)}>
        <Tile item={item} />
        <span className="pw-row-words"><span className="pw-row-name">{item.body.title || "(no name)"}</span><span className="pw-row-sub">{secondLine(item, KIND_LABEL[item.body.kind] ?? "Entry")}</span></span>
      </button>
      {codes && onCopy && <CodeButton item={item} onCopy={onCopy} />}
    </li>
  );
});

/** Drawn a screenful at a time as it's scrolled to: two thousand at once would be felt. */
function Everything({ items, version, codes, onOpen, onCopy }: { items: Item[]; version: number; codes: boolean; onOpen: (id: string, el: HTMLElement) => void; onCopy: (item: Item, line?: string) => void }) {
  const [many, setMany] = useState(STEP);
  const end = useRef<HTMLDivElement>(null);
  const more = many < items.length;
  useEffect(() => {
    if (!more || !end.current) return;
    const seen = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setMany((n) => n + STEP), { rootMargin: "900px" });
    seen.observe(end.current);
    return () => seen.disconnect();
  }, [more, many]);
  return (
    <>
      <ul className="pw-every" aria-label="Items">{items.slice(0, many).map((i) => <Line58 key={i.id} item={i} version={version} codes={codes} onOpen={onOpen} onCopy={onCopy} />)}</ul>
      {more && <div ref={end} aria-hidden className="h-px" />}
    </>
  );
}

// ---- Cards and IDs --------------------------------------------------------------------------------

const nameOn = (i: Item) => i.body.cardholder || [i.body.firstName, i.body.lastName].filter(Boolean).join(" ");
const dated = (l: Line | undefined) => (!l ? "" : /^\d{4}-\d\d-\d\d$/.test(l.value) ? new Date(`${l.value}T12:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : l.value);
const hidden = (l: Line | undefined) => (!l ? "" : l.id === "cardNumber" ? `•••• ${last4(l.value)}` : "••••••••");

function Plastic({ item, hue, onOpen }: { item: Item; hue: number; onOpen: (el: HTMLElement) => void }) {
  const lines = linesOf(item);
  const number = lines.find((l) => l.id === "cardNumber" || l.id === "documentNumber");
  const soon = runsOut(item.body);
  return (
    <button type="button" className="pw-plastic" data-hue={hue} data-row={item.id} aria-label={`${item.body.title}, ${secondLine(item, KIND_LABEL[item.body.kind] ?? "Card")}`} onClick={(e) => onOpen(e.currentTarget)}>
      <span className="pw-plastic-top"><span className="truncate">{item.body.title}</span><span className="shrink-0 text-[13.5px] font-normal">{soon ?? (number?.id === "cardNumber" ? hidden(number) : "")}</span></span>
      <span className="grid gap-3"><span className="pw-plastic-num">{hidden(number)}</span><span className="pw-plastic-foot"><span className="truncate">{nameOn(item)}</span><span>{dated(lines.find((l) => l.id === "expires"))}</span></span></span>
    </button>
  );
}

/** The card itself: tap a part of it to copy that, turn it over for the code on the back. */
function CardFace({ item, lines }: { item: Item; lines: Line[] }) {
  const { copyLine } = useVault();
  const [turned, setTurned] = useState(false);
  const reveal = useReveal();
  const of = (...ids: string[]) => lines.find((l) => ids.includes(l.id));
  const number = of("cardNumber", "documentNumber");
  const back = of("cardCvv");
  const part = (l: Line | undefined, text: string, className = "") =>
    l && text ? <button type="button" className={`pw-plastic-part ${className}`} aria-label={`Copy ${l.label.toLowerCase()}`} onClick={() => void copyLine(item, l.id)}>{text}</button> : <span />;
  return (
    <div className="grid gap-3">
      <div className="pw-flip" data-turned={turned || undefined}>
        <div className="pw-flip-in">
          <div className="pw-plastic" data-hue={item.body.kind === "document" ? 2 : 0} {...off(turned)}>
            <span className="pw-plastic-top"><span className="truncate">{item.body.title}</span><span className="-mr-2 -mt-1">{number && <Eyelet label="number" reveal={reveal} />}</span></span>
            <span className="grid gap-4">
              {part(number, reveal.shown && number ? inFours(number.value) : number?.id === "cardNumber" ? `•••• •••• •••• ${last4(number.value)}` : hidden(number), "pw-plastic-num justify-self-start")}
              <span className="pw-plastic-foot">{part(of("cardholder", "name"), nameOn(item))}{part(of("expires"), dated(of("expires")))}</span>
            </span>
          </div>
          {back && (
            <div className="pw-plastic" data-hue={0} {...off(!turned)}>
              <span className="pw-band" />
              <span className="grid gap-1"><span className="text-[13.5px]">Security code</span><span className="flex items-center gap-1">{part(back, reveal.shown ? back.value : "•••", "pw-plastic-num")}<Eyelet label="security code" reveal={reveal} /></span></span>
            </div>
          )}
        </div>
      </div>
      <p className="ui-small text-center">Tap a part of the card to copy it</p>
      {back && <Button block onClick={() => setTurned(!turned)}><Repeat2 className="h-4 w-4" /> Turn it over</Button>}
    </div>
  );
}
const ON_CARD = new Set(["cardNumber", "documentNumber", "cardCvv", "cardholder", "name", "expires"]);

// ---- One thing, grown out of where it was -----------------------------------------------------------

function Opened({ item, from, onClose }: { item: Item; from: { current: DOMRect | null }; onClose: () => void }) {
  const { vault, people, check, open, wide } = useVault();
  const { canEdit, canShare, fillOnly, keep, menu, sheets } = useEntry(item);
  const [passed, setPassed] = useState(false);
  const inside = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = inside.current?.closest<HTMLElement>("[role=dialog]");
    const a = from.current;
    from.current = null;
    if (!box || !a?.width || !wide) return;
    const b = box.getBoundingClientRect();
    box.style.setProperty("--gx", `${a.left + a.width / 2 - b.left - b.width / 2}px`);
    box.style.setProperty("--gy", `${a.top + a.height / 2 - b.top - b.height / 2}px`);
    box.style.setProperty("--gs", `${Math.max(0.12, Math.min(1, a.width / b.width))}`);
    box.dataset.pwGrow = "";
    // Only as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const b = item.body;
  const lines = linesOf(item, fillOnly);
  const card = PLASTIC.has(b.kind) && !fillOnly;
  const site = siteOf(item);
  const href = safeHref(b.urls?.find((u) => u.url)?.url ?? "");
  const found = check.list?.find((f) => f.item.id === item.id);
  const soon = runsOut(b);
  const closed = !!b.reprompt && !passed;
  const rows = card ? lines.filter((l) => !ON_CARD.has(l.id)) : lines;
  const named = !vault.isOwn(item.vaultId) && !vault.isDirect(item.vaultId);
  return (
    <Modal
      title={b.title}
      onClose={onClose}
      routed
      bar={
        <span className="-my-1 flex items-center justify-end gap-0.5">
          {!closed && canEdit && <IconButton label={b.favorite ? "Don't keep it in Every day" : "Keep it in Every day"} pressed={!!b.favorite} onClick={() => void keep()}><Star className={`h-[19px] w-[19px] ${b.favorite ? "fill-current" : ""}`} /></IconButton>}
          {!closed && canEdit && <IconButton label="Edit" onClick={() => open({ t: "edit", id: item.id })}><Pencil className="h-[18px] w-[18px]" /></IconButton>}
          {!closed && <MenuButton label={`More for ${b.title}`} items={menu} />}
        </span>
      }
    >
      <div ref={inside} data-testid="opened">
        {closed ? (
          <Closed item={item} onPass={() => setPassed(true)} />
        ) : (
          <div className="grid gap-4">
            {card ? (
              <CardFace item={item} lines={lines} />
            ) : (
              <div className="pw-open-head">
                <Tile item={item} size={76} />
                <h2 className="mt-2 text-[24px] font-semibold leading-tight">{b.title}</h2>
                {href && site ? <a className="flex min-h-9 items-center gap-1.5 text-[var(--text-muted)]" href={href} target="_blank" rel="noreferrer noopener">{site} <ExternalLink className="h-[15px] w-[15px]" /></a> : <p className="ui-small">{KIND_LABEL[b.kind]}</p>}
              </div>
            )}
            {b.pendingPassword ? (
              <div className="pw-warn"><span className="min-w-0 flex-1">A new password is waiting for {b.title} to take it.</span><Button onClick={() => open({ t: "fix", id: item.id })}>Finish</Button></div>
            ) : (
              found && canEdit && <div className="pw-warn" data-testid="found"><span className="min-w-0 flex-1">{reasonText(found)}.</span><Button onClick={() => open({ t: "fix", id: item.id })}>Change it</Button></div>
            )}
            {soon && <div className="pw-warn"><span className="min-w-0 flex-1">{soon}.</span></div>}
            <ConflictPicker item={item} />
            {fillOnly && <Callout>This was shared so you can fill it, not see it. That isn't a lock: this device holds the key, so someone determined could still get at it.</Callout>}
            {rows.length > 0 && <div className="pw-pads">{rows.map((l) => <div key={l.id} className="pw-lines"><CopyLine item={item} line={l} /></div>)}</div>}
            {canShare ? <WhoFaces item={item} onOnce={() => open({ t: "once", id: item.id })} /> : <p className="ui-small text-center">{named ? `Everyone in ${people.nameOf(item.vaultId)} can use this` : whoText(people.of(item), people.nameOf(item.vaultId))}</p>}
            <ReminderPanel item={item} canEdit={canEdit} />
            <Extras item={item} canEdit={canEdit} fillOnly={fillOnly} />
            <p className="ui-small text-center">{b.kind === "login" && b.passwordChangedAt ? `Password changed ${dayText(b.passwordChangedAt)}` : `Changed ${dayText(b.updatedAt)}`}</p>
          </div>
        )}
        {sheets}
      </div>
    </Modal>
  );
}

/** Tap a face and they can use it. */
function WhoFaces({ item, onOnce }: { item: Item; onOnce: () => void }) {
  const { vault, people, toast, open } = useVault();
  const { ready } = useCandidates();
  const { share, busy, error, changedKey } = useSharing();
  const [ask, setAsk] = useState<Person | null>(null);
  const [gone, setGone] = useState<{ item: Item; name: string } | null>(null);
  const who = people.of(item);
  const faces = ready.filter((p) => p.home || who.some((w) => w.id === p.id));
  const shown = (faces.length ? faces : ready).slice(0, 6);
  const last = useRef<string[]>([]);
  const go = async (ids: string[]) => {
    last.current = ids;
    const moved = await share(item, ids);
    if (!moved) return;
    const off = who.find((w) => !ids.includes(w.id));
    if (off && (item.body.password || item.body.wifiPassword)) return setGone({ item: moved, name: off.name });
    const on = ids.filter((x) => !who.some((w) => w.id === x)).map((x) => ready.find((p) => p.id === x)?.username ?? "them");
    toast(on.length ? `${andList(on)} can use ${item.body.title} now` : `Only you can use ${item.body.title} now`, "ok", { label: "Undo", run: () => void share(moved, who.map((w) => w.id)) });
  };
  const flip = (p: Person) => {
    const ids = who.map((w) => w.id);
    if (ids.includes(p.id)) return void go(ids.filter((x) => x !== p.id));
    if (!vault.isVerified(p.id)) return setAsk(p);
    void go([...ids, p.id]);
  };
  const more = () => {
    const p = ask!;
    setAsk(null);
    void go([...who.map((w) => w.id), p.id]);
  };
  return (
    <div className="grid justify-items-center gap-3 pt-1" data-testid="who">
      <p className="ui-small text-center">{who.length ? whoText(who, people.nameOf(item.vaultId)).replace(/ can use this$/, " can use this too") : shown.length ? "Only you can use this. Tap someone to share it." : "Only you can use this."}</p>
      <div className="pw-faces" aria-busy={busy}>
        {shown.map((p) => {
          const on = who.some((w) => w.id === p.id);
          return (
            <button key={p.id} type="button" role="switch" aria-checked={on} aria-label={`Share with ${p.username}`} className="pw-face" disabled={busy} onClick={() => flip(p)}>
              <span><Face id={p.id} name={p.username} size={48} />{on && <span className="pw-face-tick"><Check className="h-3 w-3" strokeWidth={3} /></span>}</span>
              <span className="max-w-[72px] truncate">{p.username}</span>
            </button>
          );
        })}
        {ready.length > shown.length && <button type="button" className="pw-face" data-once="" onClick={() => open({ t: "share", id: item.id })}><span><span className="pw-once"><Plus className="h-5 w-5" /></span></span>More</button>}
        <button type="button" className="pw-face" data-once="" aria-label="Send it once by link" onClick={onOnce}><span><span className="pw-once"><Link2 className="h-[19px] w-[19px]" /></span></span>Once</button>
      </div>
      {busy && <Spinner label="Sharing…" />}
      {changedKey && <KeyWarning error={changedKey} onUse={() => go(last.current)} />}
      {error && <Callout kind="danger">{error}</Callout>}
      {ask && <Modal title={`Is it really ${ask.username}?`} onClose={() => setAsk(null)}><SameWords person={ask} onDone={more} onLater={more} /></Modal>}
      {gone && <ChangeToo item={gone.item} names={[gone.name]} onClose={() => setGone(null)} onFix={() => { setGone(null); open({ t: "fix", id: gone.item.id }); }} />}
    </div>
  );
}

// ---- Find ---------------------------------------------------------------------------------------------

function Find({ first, onClose, onOpen }: { first: string; onClose: () => void; onOpen: (id: string, el: HTMLElement) => void }) {
  const { vault, version, uses, copyLine, open, go, wide } = useVault();
  const [query, setQuery] = useState(first);
  useEffect(() => setQuery(first), [first]);
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const q = query.trim();
  useBackLayer(true, onClose);
  const hits = useMemo(() => {
    void version;
    if (!vault.unlocked) return [];
    if (q) return ranked(vault.search(q), q, uses).filter((i) => !i.body.archived).slice(0, 60);
    const all = vault.allItems().filter((i) => !i.body.archived);
    const often = oftenUsed(all, uses, 8);
    return often.length ? often : all.slice(0, 8);
  }, [vault, version, q, uses]);
  const places = useMemo(() => (q.length > 2 ? findTools(q) : []), [q]);
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      if (query) setQuery("");
      else onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = Math.max(0, Math.min(hits.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)));
      setAt(next);
      list.current?.children[next]?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing && e.target instanceof HTMLInputElement && hits[at]) {
      e.preventDefault();
      void copyLine(hits[at], e.shiftKey ? "username" : e.ctrlKey || e.metaKey ? "code" : undefined);
    }
  };
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div className="pw-over" role="search" aria-label="Find" data-testid="find" onKeyDown={keys}>
      <div className="pw-findbox">
        {/* It was opened to type in. */}
        <input autoFocus className="ui-field" role="searchbox" inputMode="search" enterKeyHint="search" autoComplete="off" spellCheck={false} placeholder="Netflix, bank, passport…" aria-label="Search your vault" value={query} onChange={(e) => { setQuery(e.target.value); setAt(0); }} />
        <IconButton label="Close" onClick={onClose}><X className="h-[22px] w-[22px]" /></IconButton>
      </div>
      <div className="pw-hits promptly-scroll">
        <ul ref={list} aria-label="Items">
          {hits.map((i, n) => {
            const main = mainLine(i, !vault.canReveal(i.vaultId));
            return (
              <li key={i.id} className="pw-row" data-row={i.id} data-selected={n === at || undefined}>
                <button type="button" className="pw-row-open" onClick={(e) => onOpen(i.id, e.currentTarget)}>
                  <Tile item={i} />
                  <span className="pw-row-words"><span className="pw-row-name"><Marked text={i.body.title} query={q} /></span><span className="pw-row-sub">{secondLine(i, KIND_LABEL[i.body.kind] ?? "Entry")}</span></span>
                </button>
                {wide && i.body.username && main?.id !== "username" && <Button kind="ghost" onClick={() => void copyLine(i, "username")}>Username</Button>}
                {main && <Button kind="ghost" aria-label={`Copy the ${main.label.toLowerCase()} for ${i.body.title}`} onClick={() => void copyLine(i, main.id)}>{main.id === "password" ? "Password" : "Copy"}</Button>}
              </li>
            );
          })}
          {places.map((t) => (
            <li key={t.id}><button type="button" className="ui-row" onClick={() => { onClose(); go(t.route); }}><t.icon className="h-[18px] w-[18px] text-[var(--text-muted)]" /><span className="ui-row-title">{t.label}</span></button></li>
          ))}
          {!hits.length && !places.length && (
            <li className="pw-big pt-12"><p className="text-[16px]">Nothing called “{q}”</p><Button onClick={() => { onClose(); open({ t: "add", title: q || undefined }); }}>Add it</Button></li>
          )}
        </ul>
      </div>
    </div>
  );
}

// ---- The pile of passwords to change -------------------------------------------------------------------

function Deck({ onClose }: { onClose: () => void }) {
  const { check, open, go } = useVault();
  const [later, setLater] = useState<string[]>([]);
  const pile: Finding[] = (check.list ?? []).filter((f) => !later.includes(f.item.id));
  const first = pile[0];
  const left = check.list?.length ?? 0;
  return (
    <Modal title="Passwords to change" onClose={onClose}>
      {first ? (
        <div className="grid gap-4">
          <div className="pw-deck pb-5">
            {pile.slice(0, 3).map((f, n) => (
              <div key={f.item.id} className="pw-deckcard" data-n={n} {...off(n > 0)} aria-hidden={n > 0}>
                <div className="grid justify-items-center gap-2 text-center">
                  <Tile item={f.item} size={56} />
                  <h3 className="text-[21px] font-semibold">{f.item.body.title}</h3>
                  <p className="text-[var(--text-muted)]">{f.item.body.pendingPassword ? "A new one is waiting" : reasonText(f)}</p>
                </div>
              </div>
            ))}
          </div>
          <div className="grid gap-2">
            <Button kind="primary" block onClick={() => open({ t: "fix", id: first.item.id })}>{first.item.body.pendingPassword ? "Finish it" : "Change it now"}</Button>
            <Button kind="ghost" block onClick={() => setLater([...later, first.item.id])}>Later</Button>
          </div>
        </div>
      ) : (
        <div className="grid gap-5">
          <div className="pw-big">
            <DrawnTick />
            <h3>{left ? "That's it for now" : "All of them are good"}</h3>
            <p className="text-[var(--text-muted)]">{left ? "The rest will wait on the front page." : "Strong, all different, and in no known leak."}</p>
          </div>
          <div className="grid gap-2">
            <Button kind="primary" block onClick={onClose}>Done</Button>
            <Button kind="ghost" block onClick={() => { onClose(); go("check-up"); }}>Everything the check-up looks at</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
