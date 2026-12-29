import { CheckCheck, Pencil, Store, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Tick } from "@/components/shared/CheckRow";
import { Menu, type MenuItem } from "@/components/shared/Menu";

import { aisleName, keptByAisle } from "../aisles";
import { aisleFor, aislesOf, finish, forShop, takeOff, tickItem, toAisle } from "../lists";
import { grouped } from "../ops";
import { useNotes } from "../store";
import type { Note, NoteItem } from "../types";
import { Fold, TickLine, useLinger } from "./lines";

const FRESH_MS = 1600;

/** Lines that came while you look shine for a moment. */
export function useFresh(items: NoteItem[]): [Set<string>, (ids: string[]) => void] {
  const seen = useRef(new Set(items.map((i) => i.id)));
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const timers = useRef<number[]>([]);
  const show = useRef((ids: string[]) => {
    setFresh((f) => new Set([...f, ...ids]));
    timers.current.push(window.setTimeout(() => setFresh((f) => new Set([...f].filter((x) => !ids.includes(x)))), FRESH_MS));
  });
  useEffect(() => {
    const more = items.filter((i) => !seen.current.has(i.id));
    if (!more.length) return;
    for (const i of more) seen.current.add(i.id);
    show.current(more.map((i) => i.id));
  }, [items]);
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);
  return [fresh, show.current];
}

/**
 * A list to use: tap a line and it is crossed out, stands there a moment and
 * slides into the basket under it. Changing words and taking things off is
 * behind Edit, or behind holding a line, so a thumb never does it by accident.
 */
export function ListView({ note, disabled, point, onEdit }: { note: Note; disabled?: boolean; point?: { ids: string[] } | null; onEdit: (id: string) => void }) {
  const me = useNotes((s) => s.uid);
  const users = useNotes((s) => s.users);
  const leaving = useLinger(note.items, me);
  const [fresh, shine] = useFresh(note.items);
  const [folded, setFolded] = useState(true);
  const [menu, setMenu] = useState<{ item: NoteItem; at: { x: number; y: number }; aisles?: boolean } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const byAisle = keptByAisle(note);
  const shop = forShop(note);

  // What was just added: brought into view, and shown.
  useEffect(() => {
    if (!point) return;
    shine(point.ids);
    root.current?.querySelector(`[data-line="${point.ids.at(-1)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [point, shine]);

  const items = useMemo(() => grouped(note.items).filter((i) => i.text.trim()), [note.items]);
  const ids = useMemo(() => new Set(items.map((i) => i.id)), [items]);
  const here = items.filter((i) => !i.checked || leaving.has(i.id));
  const done = items.filter((i) => i.checked);
  const groups = useMemo(() => {
    const by = new Map<string, NoteItem[]>();
    for (const i of here) {
      const key = byAisle ? aisleFor((i.parent_id && items.find((p) => p.id === i.parent_id)) || i) : "";
      by.set(key, [...(by.get(key) ?? []), i]);
    }
    return [...by];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, leaving, byAisle]);

  const line = (i: NoteItem, basket = false) => (
    <div key={i.id} data-line={i.id}>
      <TickLine
        item={i}
        disabled={disabled}
        leaving={leaving.get(i.id)}
        indented={!basket && !!i.parent_id && ids.has(i.parent_id)}
        fresh={fresh.has(i.id) && !i.checked}
        by={i.checked && i.checked_by && i.checked_by !== me ? users[i.checked_by] : null}
        onTick={(c) => tickItem(note, i, c)}
        onMenu={
          disabled
            ? undefined
            : (at) => {
                setMenu({ item: i, at });
                setMenuOpen(true);
              }
        }
      />
    </div>
  );

  const it = menu?.item;
  const rows: MenuItem[] = !it || !menu
    ? []
    : menu.aisles
      ? aislesOf(note).map((a) => ({ label: a.name, checked: aisleFor(it) === a.key, onSelect: () => toAisle(note, it, a.key) }))
      : [
          { label: "Change the words", icon: Pencil, onSelect: () => onEdit(it.id) },
          byAisle && {
            label: "Another aisle",
            icon: Store,
            onSelect: () => {
              setMenu({ ...menu, aisles: true });
              setMenuOpen(true);
            },
          },
          { label: "Take it off the list", icon: Trash2, danger: true, onSelect: () => takeOff(note, it) },
        ];

  const others = note.shared && note.items.length > 0;
  return (
    <div ref={root}>
      {groups.map(([aisle, list]) => (
        <section key={aisle} aria-label={aisle ? aisleName(aisle) : undefined}>
          {aisle && (
            <div className="note-line" data-leaving={list.every((i) => leaving.get(i.id) === "going") || undefined}>
              <h3 className="note-aisle">{aisleName(aisle)}</h3>
            </div>
          )}
          {list.map((i) => line(i))}
        </section>
      ))}

      {!here.length && done.length > 0 && (
        <div className="note-all-done" role="status">
          <Tick done size={56} />
          <h2>{shop ? "That’s everything" : "All done"}</h2>
          <p>{others ? "The others can see it’s finished." : shop ? "Nothing left to get." : "Nothing left on this list."}</p>
          {!disabled && (
            <button type="button" className="note-pill mt-5" onClick={() => finish(note)}>
              {shop ? "Finish the shop" : "Clear the list"}
            </button>
          )}
        </div>
      )}
      {!items.length && <p className="py-3 text-[17px] note-muted">{shop ? "Nothing to get." : "Nothing on it yet."}</p>}

      {done.length > 0 && (
        <Fold open={!folded} onOpen={(o) => setFolded(!o)} label={shop ? "In the basket" : "Done"} count={done.length} bump className="note-basket">
          {done.filter((i) => !leaving.has(i.id)).map((i) => line(i, true))}
          {!disabled && here.length > 0 && (
            <div className="pb-1 pt-2">
              <button type="button" className="note-tag" onClick={() => finish(note)}>
                <CheckCheck className="h-4 w-4" aria-hidden />
                {shop ? "Finish the shop" : "Clear these"}
              </button>
            </div>
          )}
        </Fold>
      )}
      <Menu open={menuOpen} onClose={() => setMenuOpen(false)} anchor={menu?.at ?? null} items={rows} label={it ? (menu?.aisles ? `The aisle for ${it.text}` : `More for ${it.text}`) : "More"} />
    </div>
  );
}
