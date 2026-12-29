import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { Tick } from "@/components/shared/CheckRow";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { cn } from "@/utils/cn";

import type { NoteItem, NoteUser } from "../types";

/** How long a ticked line stands there crossed out before it goes: long
 *  enough to see it, and longer when somebody else did it. */
const MINE_MS = 560;
const THEIRS_MS = 1100;
const LEAVE_MS = 260;

export type Leaving = "struck" | "going";

/**
 * Lines that were ticked while you look: they stay where they are for a
 * moment, crossed out, and then slide away. Everything ticked before this
 * opened isn't in it.
 */
export function useLinger(items: NoteItem[], me: string | null): Map<string, Leaving> {
  const [state, setState] = useState(() => ({ items, was: new Map(items.map((i) => [i.id, i.checked])), leaving: new Map<string, Leaving>() }));
  let now = state;
  if (state.items !== items) {
    // While drawing, so a ticked line never blinks out first.
    const leaving = new Map(state.leaving);
    for (const i of items) {
      if (i.checked && state.was.get(i.id) === false) leaving.set(i.id, "struck");
      if (!i.checked) leaving.delete(i.id);
    }
    const here = new Set(items.map((i) => i.id));
    for (const id of leaving.keys()) if (!here.has(id)) leaving.delete(id);
    now = { items, was: new Map(items.map((i) => [i.id, i.checked])), leaving };
    setState(now);
  }
  const timers = useRef(new Map<string, number>());
  const by = useRef(items);
  by.current = items;
  useEffect(() => {
    const t = timers.current;
    for (const [id, how] of now.leaving) {
      const key = `${id}:${how}`;
      if (t.has(key)) continue;
      const theirs = by.current.find((i) => i.id === id)?.checked_by;
      const wait = how === "going" ? LEAVE_MS : theirs && theirs !== me ? THEIRS_MS : MINE_MS;
      t.set(
        key,
        window.setTimeout(() => {
          t.delete(key);
          setState((s) => {
            if (s.leaving.get(id) !== how) return s;
            const leaving = new Map(s.leaving);
            if (how === "struck") leaving.set(id, "going");
            else leaving.delete(id);
            return { ...s, leaving };
          });
        }, wait),
      );
    }
    for (const [key, timer] of t) {
      const at = key.lastIndexOf(":");
      if (now.leaving.get(key.slice(0, at)) !== key.slice(at + 1)) {
        window.clearTimeout(timer);
        t.delete(key);
      }
    }
  }, [now.leaving, me]);
  useEffect(() => {
    const t = timers.current;
    return () => {
      for (const timer of t.values()) window.clearTimeout(timer);
      t.clear();
    };
  }, []);
  return now.leaving;
}

/** A small tap you feel, where the phone can. */
const buzz = () => {
  try {
    navigator.vibrate?.(8);
  } catch {
    // not allowed: nothing to feel
  }
};

/**
 * One line to tick: the whole line is the button. The ring fills and the
 * line goes through the words at once, under the finger; the change is sent
 * behind it.
 */
export function TickLine({
  item,
  onTick,
  size = "note",
  leaving,
  indented,
  disabled,
  by,
  fresh,
  onMenu,
}: {
  item: Pick<NoteItem, "id" | "text" | "checked">;
  onTick: (checked: boolean) => void;
  size?: "card" | "note" | "shop";
  leaving?: Leaving;
  indented?: boolean;
  disabled?: boolean;
  /** Who ticked it, when that wasn't you. */
  by?: NoteUser | null;
  /** Just came on the list. */
  fresh?: boolean;
  /** Right-click, or press and hold: more to do with this line. */
  onMenu?: (at: { x: number; y: number }) => void;
}) {
  const hold = useRef<{ timer: number; done: boolean } | null>(null);
  const drop = () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
  };
  useEffect(() => drop, []);
  return (
    <div className="note-line" data-size={size} data-leaving={leaving === "going" || undefined} data-indented={indented || undefined} data-fresh={fresh || undefined}>
      <button
        type="button"
        role="checkbox"
        aria-checked={item.checked}
        disabled={disabled}
        className="note-line-hit"
        onClick={() => {
          if (hold.current?.done) {
            hold.current = null;
            return;
          }
          if (!item.checked) buzz();
          onTick(!item.checked);
        }}
        onContextMenu={
          onMenu &&
          ((e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            onMenu({ x: e.clientX, y: e.clientY });
          })
        }
        onTouchStart={
          onMenu &&
          ((e) => {
            const p = e.touches[0];
            const at = { x: p.clientX, y: p.clientY };
            const h = { done: false, timer: window.setTimeout(() => ((h.done = true), buzz(), onMenu(at)), 500) };
            hold.current = h;
          })
        }
        onTouchMove={onMenu && drop}
        onTouchEnd={onMenu && drop}
        onTouchCancel={onMenu && drop}
      >
        <Tick done={item.checked} size={size === "shop" ? 32 : size === "card" ? 22 : 24} />
        <span className="note-line-words">
          <span className="ui-strike" data-done={item.checked || undefined}>
            {item.text || "Empty line"}
          </span>
        </span>
        {item.checked && by && (
          <span className="note-line-by">
            <UserAvatar name={by.username} userId={by.id} avatarUrl={by.avatar_url} color={by.color} size={24} title={`Ticked by ${by.username}`} />
          </span>
        )}
      </button>
    </div>
  );
}

/** Folds open under its own line, and shut again. */
export function Fold({ open, onOpen, label, count, bump, children, className }: { open: boolean; onOpen: (open: boolean) => void; label: ReactNode; count?: number; bump?: boolean; children: ReactNode; className?: string }) {
  // What is folded away isn't drawn until it has been open once.
  const [seen, setSeen] = useState(open);
  if (open && !seen) setSeen(true);
  return (
    <div className={className}>
      <button type="button" aria-expanded={open} onClick={() => onOpen(!open)} className="note-fold-head">
        <ChevronRight aria-hidden className={cn("h-[18px] w-[18px] shrink-0 transition-transform duration-[var(--motion-base)]", open && "rotate-90")} />
        <span className="min-w-0 truncate">{label}</span>
        {count !== undefined && (
          // A new number hops: something just landed in it.
          <span key={bump ? count : "n"} className={cn("tabular-nums", bump && "note-bump")}>
            {count}
          </span>
        )}
      </button>
      <div className="note-fold" data-open={open || undefined}>
        <div>{seen && children}</div>
      </div>
    </div>
  );
}
