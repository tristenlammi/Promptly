import { useVirtualizer } from "@tanstack/react-virtual";
import { CalendarPlus, Check, ChevronLeft, ChevronRight, MessageCircle, MoreHorizontal, Search, UserPlus, Users } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from "react";

import { Button } from "@/components/shared/Button";
import { EmptyState } from "@/components/shared/EmptyState";
import { MenuButton, type MenuItem } from "@/components/shared/Menu";
import { SearchField } from "@/components/shared/Field";
import { prefersReducedMotion } from "@/components/shared/usePresence";
import { cn } from "@/utils/cn";

import type { Book } from "./book";
import { displayName, letterOf, shortName, workLine } from "./model";
import { MessageButton } from "./ReachButtons";
import { twiceTitle, type SoonLine, type Twice } from "./soon";
import { ContactAvatar } from "./shared";
import type { Contact } from "./types";

/* The list: search, the people you're closest to, a word about what's
 * coming, the groups, and everyone from A to Z. Only the rows on screen are
 * drawn, so thousands of people stay smooth. */

type Row = { letter: string; key: string } | { c: Contact; key: string };

const LETTER_H = 36;
const ROW_H = 62;
/** From here on a strip of letters helps. */
const MANY = 80;

export const EVERYONE = "";
export const HOUSE = "house";

/** The row of faces. On a computer it fades out where there is more, with an
 *  arrow there (fingers and trackpads just push it along). */
function Favourites({ count, children }: { count: number; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ back: false, on: false });
  const look = useCallback(() => {
    const el = row.current;
    if (!el) return;
    const back = el.scrollLeft > 4, on = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setMore((was) => (was.back === back && was.on === on ? was : { back, on }));
  }, []);
  useLayoutEffect(() => {
    look();
    const el = row.current;
    if (!el) return;
    const watch = new ResizeObserver(look);
    watch.observe(el);
    return () => watch.disconnect();
  }, [look, count]);
  const go = (way: 1 | -1) => row.current?.scrollBy({ left: way * row.current.clientWidth * 0.7, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  return (
    <div className="ct-favwrap" data-back={more.back || undefined} data-on={more.on || undefined}>
      <div ref={row} className="ct-favs" role="group" aria-label="Favourites" onScroll={look}>
        {children}
      </div>
      {/* For the mouse: with the keyboard you walk from face to face. */}
      {more.back && (
        <button type="button" className="ct-favgo" data-back="" tabIndex={-1} aria-hidden onClick={() => go(-1)}>
          <ChevronLeft className="h-4 w-4" />
        </button>
      )}
      {more.on && (
        <button type="button" className="ct-favgo" tabIndex={-1} aria-hidden onClick={() => go(1)}>
          <ChevronRight className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

export interface ListTab {
  id: string;
  label: string;
}

export function smallLine(c: Contact): string {
  return c.relation || workLine(c) || c.emails[0]?.value || c.phones[0]?.value || "";
}

export function List({
  book,
  list,
  searching,
  query,
  onQuery,
  searchRef,
  scrollRef,
  soon,
  twin,
  joining,
  onJoin,
  onTwin,
  tabs,
  tab,
  onTab,
  groupMenu,
  onMessageAll,
  onPlan,
  shown,
  fresh,
  picked,
  onOpen,
  onPick,
  onNew,
  onImport,
}: {
  book: Book;
  list: Contact[];
  searching: boolean;
  query: string;
  onQuery: (q: string) => void;
  searchRef: RefObject<HTMLInputElement>;
  scrollRef: RefObject<HTMLDivElement>;
  soon: SoonLine[];
  twin: Twice | null;
  joining: boolean;
  onJoin: () => void;
  onTwin: () => void;
  tabs: ListTab[];
  tab: string;
  onTab: (id: string) => void;
  groupMenu: MenuItem[];
  onMessageAll: () => void;
  onPlan: () => void;
  /** Whose page is beside it. */
  shown: string | null;
  /** Just added: shown for a moment. */
  fresh: string | null;
  picked: Set<string> | null;
  onOpen: (id: string, from: HTMLElement) => void;
  onPick: (id: string) => void;
  onNew: (line?: string) => void;
  onImport: () => void;
}) {
  const { data, facts, item } = book;
  const everyone = data.contacts.length;
  const home = !searching && !picked;
  const favs = useMemo(() => (home ? data.contacts.filter((c) => c.favorite).sort((a, b) => shortName(a).localeCompare(shortName(b))) : []), [home, data.contacts]);
  const by = data.settings.sort_by;
  const rows = useMemo<Row[]>(() => {
    const letters = !searching && list.length > 8;
    const out: Row[] = [];
    let was = "";
    for (const c of list) {
      const l = letters ? letterOf(c, by) : "";
      if (letters && l !== was) out.push({ letter: (was = l), key: `l-${l}` });
      out.push({ c, key: c.id });
    }
    return out;
  }, [list, searching, by]);

  // The rows begin below whatever is above them.
  const area = useRef<HTMLDivElement>(null);
  const above = useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const read = () => setMargin(area.current?.offsetTop ?? 0);
    read();
    if (!above.current || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(above.current);
    return () => ro.disconnect();
  }, []);
  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => ("letter" in rows[i] ? LETTER_H : ROW_H),
    getItemKey: (i) => rows[i].key,
    scrollMargin: margin,
    overscan: 10,
  });
  // Letters and people have fixed heights: say so when the list changes.
  useLayoutEffect(() => v.measure(), [rows, v]);

  // Someone just added is brought into view.
  const freshAt = fresh ? rows.findIndex((r) => r.key === fresh) : -1;
  useEffect(() => {
    if (freshAt >= 0) v.scrollToIndex(freshAt, { align: "center" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh, freshAt >= 0]);

  // A long press on a phone begins choosing several.
  const press = useRef({ timer: 0, x: 0, y: 0, held: false });
  const stop = useCallback(() => window.clearTimeout(press.current.timer), []);
  useEffect(() => stop, [stop]);
  const down = (id: string) => (e: PointerEvent) => {
    press.current.held = false;
    stop();
    if (picked || e.pointerType === "mouse") return;
    press.current = { timer: window.setTimeout(() => ((press.current.held = true), onPick(id)), 500), x: e.clientX, y: e.clientY, held: false };
  };
  const move = (e: PointerEvent) => {
    if (Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 10) stop();
  };

  const face = (e: { currentTarget: HTMLElement }) => e.currentTarget.querySelector<HTMLElement>(".ct-face") ?? e.currentTarget;
  const isHouse = tab === HOUSE;
  const inGroup = home && tab !== EVERYONE;

  return (
    <div className="ct-list" ref={scrollRef}>
      <div className="ct-find">
        <SearchField ref={searchRef} value={query} onChange={onQuery} label="Search people" placeholder={everyone ? `Search ${everyone.toLocaleString()} ${everyone === 1 ? "person" : "people"}` : "Search"} />
      </div>
      <div ref={above}>
        {home && (
          <>
            {favs.length > 0 && (
              <Favourites count={favs.length}>
                {favs.map((c) => (
                  <button key={c.id} type="button" className="ct-fav" onClick={(e) => onOpen(c.id, face(e))} aria-label={displayName(c)}>
                    <span className="ct-face" data-face={c.id}>
                      <ContactAvatar contact={c} size={60} also={facts.users[c.id]?.avatar_url} />
                    </span>
                    <span>{shortName(c)}</span>
                  </button>
                ))}
              </Favourites>
            )}
            {(soon.length > 0 || twin) && (
              <div className="ct-soon">
                {soon.map((l) => (
                  <div key={l.c.id}>
                    <button type="button" className="ct-soon-who" onClick={(e) => onOpen(l.c.id, face(e))}>
                      <span className="ct-face">
                        <ContactAvatar contact={l.c} size={40} also={facts.users[l.c.id]?.avatar_url} />
                      </span>
                      <span className="min-w-0">
                        <b>{l.title}</b>
                        <small>{l.small}</small>
                      </span>
                    </button>
                    <MessageButton c={l.c} name={shortName(l.c)} account={facts.users[l.c.id]?.id ?? null} />
                  </div>
                ))}
                {twin && (
                  <div data-gone={joining || undefined} data-testid="contacts-twice">
                    <button type="button" className="ct-soon-who" onClick={onTwin}>
                      <ContactAvatar contact={twin.keep} size={40} />
                      <span className="min-w-0">
                        <b>{twiceTitle(twin)}</b>
                        <small>{twin.why}</small>
                      </span>
                    </button>
                    {item.canEdit && (
                      <Button onClick={onJoin} disabled={joining}>
                        Join
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
            {everyone > 0 && (
              <div className="ct-tabs" role="tablist" aria-label="Groups">
                {tabs.map((t) => (
                  <button key={t.id} type="button" role="tab" aria-selected={t.id === tab} className="ct-tab" onClick={() => onTab(t.id)}>
                    {t.label}
                  </button>
                ))}
              </div>
            )}
            {inGroup && (list.length > 0 || groupMenu.length > 0) && (
              <div className="ct-gact">
                {list.length > 0 && (
                  <>
                    <Button leftIcon={<MessageCircle className="h-[18px] w-[18px]" />} onClick={onMessageAll}>
                      Message all
                    </Button>
                    <Button leftIcon={<CalendarPlus className="h-[18px] w-[18px]" />} onClick={onPlan}>
                      Plan something
                    </Button>
                  </>
                )}
                {groupMenu.length > 0 && (
                  <MenuButton label="More for this group" items={groupMenu} className="ui-ib h-11 w-11">
                    <MoreHorizontal className="h-5 w-5" />
                  </MenuButton>
                )}
              </div>
            )}
            {inGroup && isHouse && list.length > 0 && <p className="ct-small pt-2">Everyone at home sees these people. What you write about them stays yours.</p>}
          </>
        )}
      </div>

      {list.length === 0 ? (
        <div className="pt-6">
          {searching ? (
            <EmptyState
              compact
              icon={<Search className="h-5 w-5" />}
              title={`Nobody here matches “${query.trim()}”`}
              action={
                item.canEdit && (
                  <Button leftIcon={<UserPlus className="h-4 w-4" />} onClick={() => onNew(query.trim())}>
                    Add a new person
                  </Button>
                )
              }
            />
          ) : inGroup ? (
            <EmptyState
              compact
              icon={<Users className="h-5 w-5" />}
              title={isHouse ? "People everyone at home needs" : "Nobody in here yet"}
              description={isHouse ? "The plumber, the doctor, the school. Everyone at home sees them and can add to them. What you write about someone stays yours." : "Open someone and choose Groups, or add several at once."}
              action={groupMenu.length > 0 && item.canEdit && <Button onClick={() => (groupMenu.find((m) => m && "id" in m && m.id === "add") as { onSelect?: () => void } | undefined)?.onSelect?.()}>Add people</Button>}
            />
          ) : (
            <EmptyState
              icon={<Users className="h-5 w-5" />}
              title="The people you know"
              description="Their numbers, birthdays, photos together and what you want to remember, on one page each. Only you see it."
              action={
                item.canEdit && (
                  <Button variant="primary" onClick={() => onNew()}>
                    Add someone
                  </Button>
                )
              }
              secondaryAction={item.canEdit && <Button onClick={onImport}>Bring people in</Button>}
            />
          )}
        </div>
      ) : (
        <div ref={area} role="list" aria-label="People" style={{ position: "relative", height: v.getTotalSize() }}>
          {v.getVirtualItems().map((it) => {
            const r = rows[it.index];
            const style = { position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${it.start - margin}px)` } as const;
            if ("letter" in r)
              return (
                <div key={r.key} className="ct-let" style={style} aria-hidden>
                  {r.letter}
                </div>
              );
            const c = r.c;
            const on = picked?.has(c.id);
            return (
              <div key={r.key} role="listitem" style={style}>
                <button
                  type="button"
                  className="ct-row"
                  aria-current={!picked && shown === c.id ? "true" : undefined}
                  aria-pressed={picked ? on : undefined}
                  data-fresh={fresh === c.id || undefined}
                  onPointerDown={down(c.id)}
                  onPointerMove={move}
                  onPointerUp={stop}
                  onPointerCancel={stop}
                  onContextMenu={(e) => press.current.held && e.preventDefault()}
                  onClick={(e) => {
                    if (press.current.held) press.current.held = false;
                    else if (picked || e.ctrlKey || e.metaKey) onPick(c.id);
                    else onOpen(c.id, face(e));
                  }}
                >
                  <span className="ct-face" data-face={c.id}>
                    {on ? (
                      <span className="grid h-[42px] w-[42px] place-items-center rounded-full bg-[var(--text)] text-[var(--sheet)]">
                        <Check className="h-5 w-5" />
                      </span>
                    ) : (
                      <ContactAvatar contact={c} size={42} also={facts.users[c.id]?.avatar_url} />
                    )}
                  </span>
                  <span>
                    <b>{[c.prefix, displayName(c, data.settings.name_order)].filter(Boolean).join(" ")}</b>
                    {smallLine(c) && <small>{smallLine(c)}</small>}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}
      {!searching && list.length >= MANY && <Letters rows={rows} go={(i) => v.scrollToIndex(i, { align: "start" })} />}
    </div>
  );
}

/** Slide along it with a finger. The list has the same letters, so it isn't read out. */
function Letters({ rows, go }: { rows: Row[]; go: (index: number) => void }) {
  const at = useMemo(() => rows.flatMap((r, i) => ("letter" in r ? [{ l: r.letter, i }] : [])), [rows]);
  const last = useRef(-1);
  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const kids = [...e.currentTarget.children];
    const top = kids[0]?.getBoundingClientRect().top ?? 0;
    const bottom = kids[kids.length - 1]?.getBoundingClientRect().bottom ?? 1;
    const n = Math.max(0, Math.min(at.length - 1, Math.floor(((e.clientY - top) / (bottom - top)) * at.length)));
    if (n !== last.current && at[n]) go(at[(last.current = n)].i);
  };
  return (
    <div
      aria-hidden
      className={cn("ct-letters")}
      onPointerDown={(e) => {
        last.current = -1;
        e.currentTarget.setPointerCapture(e.pointerId);
        pick(e);
      }}
      onPointerMove={(e) => e.buttons && pick(e)}
    >
      {at.map((x) => (
        <span key={x.l}>{x.l}</span>
      ))}
    </div>
  );
}
