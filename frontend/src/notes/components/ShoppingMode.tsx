import { ArrowRight, Check, CloudOff, Plus, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Tick } from "@/components/shared/CheckRow";
import { IconButton } from "@/components/shared/IconButton";
import { useBottomBarInset } from "@/components/shared/ToastViewport";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { useKeyboardInset } from "@/hooks/useKeyboardInset";
import { useWakeLock } from "@/items/kinds/mealplan/helpers";

import { aisleName } from "../aisles";
import { addLines, aisleFor, finish, tickItem } from "../lists";
import { nextLane, lanesOf } from "../shopping";
import { useNotes } from "../store";
import type { Note, NoteItem } from "../types";
import { useHere } from "./here";
import { TickLine } from "./lines";
import { stillPlease, useModal } from "./modal";

/** How long a finished aisle stands there before the next one comes. */
const NEXT_MS = 750;
const SAY_MS = 2600;

/**
 * In the shop: one aisle at a time, big enough for a thumb while you walk.
 * The screen stays on. What you tick stays where it is, crossed out; when an
 * aisle is done the next one comes. What the other person gets is said at the
 * top. Without a connection the ticks wait on the phone.
 */
export function ShoppingMode({ note, onClose }: { note: Note; onClose: () => void }) {
  const me = useNotes((s) => s.uid);
  const users = useNotes((s) => s.users);
  const waiting = useNotes((s) => (s.sync === "offline" || s.sync === "retrying" ? s.outbox.filter((q) => q.op.id === note.id && !q.landed).length : 0));
  const here = useHere(note);
  const covered = useKeyboardInset();
  useWakeLock(true);
  useBottomBarInset(84);

  // Everything that was to be got at some moment since you came in.
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set(note.items.filter((i) => !i.checked).map((i) => i.id)));
  useEffect(() => {
    const more = note.items.filter((i) => !i.checked && !seen.has(i.id));
    if (more.length) setSeen(new Set([...seen, ...more.map((i) => i.id)]));
  }, [note.items, seen]);

  const lanes = useMemo(() => lanesOf(note, seen), [note, seen]);
  const [at, setAt] = useState<string | null>(() => lanes.find((l) => l.left)?.key ?? null);
  const [from, setFrom] = useState(0); // which side the aisle comes in from
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const lane = lanes.find((l) => l.key === at) ?? null;
  const left = lanes.reduce((n, l) => n + l.left, 0);
  const next = nextLane(lanes, at);
  const over = !left && (!lane || !lane.left) && at === null;

  const move = (key: string | null) => {
    const a = lanes.findIndex((l) => l.key === at);
    const b = lanes.findIndex((l) => l.key === key);
    setFrom(key === null || b > a ? 1 : -1);
    setAt(key);
  };

  // The last thing of this aisle was just got: on to the next, by itself.
  const was = useRef({ at, left: lane?.left ?? 0 });
  useEffect(() => {
    const before = was.current;
    was.current = { at, left: lane?.left ?? 0 };
    if (!lane || lane.left || before.at !== at || !before.left) return;
    const t = window.setTimeout(() => move(next?.key ?? null), stillPlease() ? 250 : NEXT_MS);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, lane?.left]);
  // Something came on the list after the end: back to its aisle.
  useEffect(() => {
    if (at === null && left) setAt(lanes.find((l) => l.left)!.key);
  }, [at, left, lanes]);

  // What the other person got.
  const [say, setSay] = useState<{ item: NoteItem; by: string } | null>(null);
  const checked = useRef(new Set(note.items.filter((i) => i.checked).map((i) => i.id)));
  useEffect(() => {
    const theirs = note.items.filter((i) => i.checked && !checked.current.has(i.id) && i.checked_by && i.checked_by !== me);
    checked.current = new Set(note.items.filter((i) => i.checked).map((i) => i.id));
    const last = theirs.at(-1);
    if (last?.checked_by) setSay({ item: last, by: last.checked_by });
  }, [note.items, me]);
  useEffect(() => {
    if (!say) return;
    const t = window.setTimeout(() => setSay(null), SAY_MS);
    return () => window.clearTimeout(t);
  }, [say]);

  const box = useRef<HTMLDivElement>(null);
  const gone = useRef(false);
  const leave = () => {
    if (gone.current) return;
    gone.current = true;
    if (stillPlease() || !box.current?.animate) return onClose();
    box.current.animate([{ transform: "none" }, { transform: "translateY(100%)" }], { duration: 240, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" });
    // Once, and also when the window is hidden and nothing is drawn.
    window.setTimeout(onClose, 250);
  };
  useModal(box, () => (adding ? setAdding(false) : leave()));
  useLayoutEffect(() => {
    if (!stillPlease()) box.current?.animate?.([{ transform: "translateY(100%)" }, { transform: "none" }], { duration: 380, easing: "cubic-bezier(0.2, 0.85, 0.2, 1)" });
  }, []);

  // A finger wiped sideways goes to the aisle beside this one.
  const wipe = useRef<{ x: number; y: number } | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  useEffect(() => {
    if (!added) return;
    const t = window.setTimeout(() => setAdded(null), SAY_MS);
    return () => window.clearTimeout(t);
  }, [added]);
  const add = () => {
    const words = text.trim();
    setText("");
    setAdding(false);
    if (!words) return;
    const ids = addLines(note, words);
    const s = useNotes.getState();
    const now = (s.drafts[note.id] ?? s.notes[note.id])?.items ?? [];
    const where = [...new Set(ids.map((i) => now.find((x) => x.id === i)).filter((i): i is NoteItem => !!i).map((i) => aisleName(aisleFor(i))))];
    setAdded(`Added to ${where.join(" and ")}`);
  };

  const sayer = say && users[say.by];
  return createPortal(
    <div ref={box} role="dialog" aria-modal="true" aria-label={`Shopping: ${lane?.name ?? "done"}`} tabIndex={-1} className="note-shop" style={covered ? { paddingBottom: covered } : undefined}>
      <div className="note-shop-top">
        <IconButton label="Leave the shop" icon={X} tooltip={false} onClick={leave} className="h-11 w-11 rounded-full" />
        <div className="note-shop-seg" role="group" aria-label="Aisles">
          {lanes.map((l) => (
            <button key={l.key} type="button" aria-current={l.key === at || undefined} aria-label={`${l.name}, ${l.left ? `${l.left} to get` : "done"}`} title={l.name} style={{ flex: l.items.length + 1 }} onClick={() => move(l.key)}>
              <i style={{ "--done": `${(1 - l.left / l.items.length) * 100}%` } as React.CSSProperties} />
            </button>
          ))}
        </div>
        {here.map((u) => (
          <UserAvatar key={u.id} name={u.username} userId={u.id} avatarUrl={u.avatar_url} color={u.color} size={30} title={`${u.username} has the list open`} className="shrink-0" />
        ))}
      </div>

      <div role="status" className="contents">
        {say && (
          <p key={say.item.id} className="note-shop-say">
            {sayer && <UserAvatar name={sayer.username} userId={sayer.id} avatarUrl={sayer.avatar_url} color={sayer.color} size={26} />}
            {sayer?.username ?? "Someone"} got {say.item.text.trim().slice(0, 40)}
          </p>
        )}
        {!say && added && (
          <p key={added} className="note-shop-say pl-3">
            <Check className="h-4 w-4" aria-hidden />
            {added}
          </p>
        )}
        {!say && !added && waiting > 0 && (
          <p className="note-shop-say pl-3">
            <CloudOff className="h-4 w-4" aria-hidden />
            No connection. Your ticks are kept.
          </p>
        )}
      </div>

      <div
        className="note-shop-lane"
        onTouchStart={(e) => (wipe.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null)}
        onTouchEnd={(e) => {
          const s = wipe.current;
          wipe.current = null;
          if (!s) return;
          const dx = e.changedTouches[0].clientX - s.x;
          const dy = e.changedTouches[0].clientY - s.y;
          if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
          const to = lanes[lanes.findIndex((l) => l.key === at) + (dx < 0 ? 1 : -1)];
          if (to) move(to.key);
        }}
      >
        {lane ? (
          <div key={lane.key} className="note-lane-in" style={{ "--from": `${from * 44}px` } as React.CSSProperties}>
            <h1>{lane.name}</h1>
            {lane.items.map((i) => (
              <TickLine key={i.id} size="shop" item={i} indented={!!i.parent_id && lane.items.some((p) => p.id === i.parent_id)} by={i.checked && i.checked_by && i.checked_by !== me ? users[i.checked_by] : null} onTick={(c) => tickItem(note, i, c)} />
            ))}
          </div>
        ) : (
          <div className="note-all-done">
            <Tick done size={64} />
            <h1>{over ? "That’s everything" : "Nothing to get"}</h1>
            <p>{note.shared ? "The others can see it’s finished." : "Nothing left on the list."}</p>
          </div>
        )}
      </div>

      {adding ? (
        <form
          className="note-add note-shop-foot"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => !text.trim() && setAdding(false)}
            enterKeyHint="done"
            autoComplete="off"
            aria-label="Add something"
            placeholder="Add something…"
          />
          <IconButton type="submit" label="Add" icon={Check} tooltip={false} className="h-11 w-11 rounded-full" />
        </form>
      ) : (
        <div className="note-shop-foot">
          <IconButton label="Add something" icon={Plus} tooltip={false} onClick={() => setAdding(true)} className="note-shop-plus" />
          {lane && next && (
            <button type="button" className="note-shop-next" onClick={() => move(next.key)}>
              <span className="truncate">
                {lane.left ? "Next" : "On to"}: {next.name}
              </span>
              <ArrowRight className="h-5 w-5 shrink-0" aria-hidden />
            </button>
          )}
          {!lane && (
            <button
              type="button"
              className="note-shop-next is-end"
              onClick={() => {
                finish(note);
                leave();
              }}
            >
              Finish the shop
            </button>
          )}
        </div>
      )}
    </div>,
    document.body,
  );
}
