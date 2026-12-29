import { AlarmClock, Check, CloudOff, FileText, Image as ImageIcon, Loader2, MoreHorizontal, Pause, Pin, Play, ShoppingBasket } from "lucide-react";
import { createContext, memo, useContext, useEffect, useRef, useState } from "react";

import { UserAvatar } from "@/components/shared/UserAvatar";
import { toast } from "@/store/toastStore";
import { cn } from "@/utils/cn";

import { quietDate } from "../board";
import { cardText, isCode, openItems, rowsOf } from "../card";
import { around, marked } from "../search";
import { fetchNote, notesActions, useNotes } from "../store";
import { attachmentCounts, displayTitle, type Note, type NoteAttachment, type NoteUser } from "../types";
import { localUrl, usePendingCounts } from "../uploads";
import { TickLine, useLinger } from "./lines";
import { reminderLabel, reminderWhen } from "./Reminder";

/** What every card on the page shares. */
export interface CardWorld {
  me: string | null;
  users: Record<string, NoteUser>;
  selected: Set<string>;
  /** Not saved yet, with no connection. */
  waiting: Set<string>;
  trash: boolean;
  /** Being looked for: marked in the cards. */
  words: string[];
  open: (id: string) => void;
  select: (id: string, how: "toggle" | "range") => void;
  /** Everything you can do with it, at the finger, the pointer or a button. */
  menu: (id: string, at: HTMLElement | { x: number; y: number }) => void;
  shop: (id: string) => void;
}
const World = createContext<CardWorld | null>(null);
export const CardWorldProvider = World.Provider;

export function Marked({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>;
  return (
    <>
      {marked(text, words).map((p, i) =>
        i % 2 ? (
          <mark key={i} className="note-mark">
            {p}
          </mark>
        ) : (
          p
        ),
      )}
    </>
  );
}

export const minutes = (ms: number) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** One note on the board: ticked, played and read right on its card. */
export const NoteCard = memo(function NoteCard({ note, rows = 5, over, handle }: { note: Note; rows?: number; over?: boolean; handle?: Record<string, unknown> }) {
  const w = useContext(World)!;
  const { me, users, words, trash } = w;
  const more = useRef<HTMLButtonElement>(null);
  const picked = w.selected.has(note.id);
  const selecting = w.selected.size > 0;
  const name = displayTitle(note);
  const title = note.title.trim();
  const text = cardText(note);
  const list = note.kind === "list";
  const leaving = useLinger(note.items, me);
  const live = !trash && !selecting && note.can?.edit !== false;

  const pendingUp = usePendingCounts(note.id);
  const base = attachmentCounts(note);
  const images = base.images + pendingUp.images.length;
  const audio = base.audio + pendingUp.audio;
  const own = Array.isArray(note.attachments)
    ? note.attachments.filter((a) => a.kind === "image").map((a) => ({ id: a.id, thumb: a.urls?.preview ?? a.urls?.thumb ?? a.urls?.original ?? localUrl(a.id) }))
    : note.covers ?? [];
  const covers = [...own, ...pendingUp.images.map((a) => ({ id: a.id, thumb: a.local?.url ?? null }))].filter((c) => c.thumb).slice(0, 3);

  const still = list ? openItems({ ...note, items: note.items.map((i) => (leaving.has(i.id) ? { ...i, checked: false } : i)) }) : [];
  const byId = new Map(note.items.map((i) => [i.id, i]));
  const shown = still.slice(0, rows + leaving.size).map((i) => byId.get(i.id)!);
  const left = note.items_total - note.items_checked - shown.filter((i) => !i.checked).length;
  const mixed = !list && note.items.length > 0 ? rowsOf(note) : [];
  const code = !mixed.length && isCode(note, text);
  const people = (note.is_owner ? note.member_ids : [note.owner_id, ...note.member_ids]).filter((id) => id !== me);
  const editor = note.edited_by ? users[note.edited_by]?.username : undefined;
  const nothing = !title && !text && !note.items_total && !images && !audio && !note.items.length;
  const say = (t: string) => (words.length ? <Marked text={around(t, words)} words={words} /> : t);

  const line = (item: Note["items"][number], indented = false) => (
    <TickLine
      key={item.id}
      item={item}
      size="card"
      disabled={!live}
      indented={indented}
      leaving={list ? leaving.get(item.id) : undefined}
      by={item.checked && item.checked_by !== me ? users[item.checked_by ?? ""] : null}
      onTick={(checked) => notesActions.patchItem(note.id, item.id, { checked })}
    />
  );

  return (
    <article data-note-card={note.id} data-color={note.color} data-shopping={note.shopping || undefined} data-picked={picked || undefined} data-over={over || undefined} aria-label={name} className="note-c note-card group/card" {...(handle ?? {})}>
      {/* The card itself opens the note (a stretched button under the rest). */}
      <button
        type="button"
        className="note-go"
        aria-label={selecting ? `${picked ? "Unselect" : "Select"} ${name}` : `Open ${name}`}
        onClick={(e) => (selecting || e.shiftKey || e.metaKey || e.ctrlKey ? w.select(note.id, e.shiftKey ? "range" : "toggle") : w.open(note.id))}
        onContextMenu={(e) => {
          e.preventDefault();
          w.menu(note.id, { x: e.clientX, y: e.clientY });
        }}
      />
      {covers.length > 0 && (
        <div aria-hidden className={cn("pointer-events-none relative grid gap-0.5", covers.length === 2 ? "grid-cols-2" : covers.length === 3 && "grid-cols-3")}>
          {covers.map((c) => (
            <img key={`${c.id}:${c.thumb}`} src={c.thumb ?? undefined} alt="" loading="lazy" draggable={false} className="h-32 w-full object-cover" onError={(e) => (e.currentTarget.style.visibility = "hidden")} />
          ))}
        </div>
      )}
      <div className="note-card-in">
        {(title || people.length > 0) && (
          <div className="flex items-start gap-2">
            <h3 className="min-w-0 flex-1">{title && <Marked text={title} words={words} />}</h3>
            {people.length > 0 && (
              <span className="flex shrink-0 -space-x-1.5">
                <span className="sr-only">{note.is_owner ? `Shared with ${people.map((u) => users[u]?.username ?? "someone").join(", ")}` : `Shared with you by ${users[note.owner_id]?.username ?? "someone"}`}</span>
                {people.slice(0, 3).map((id) => (
                  <span key={id} aria-hidden className="contents">
                    <UserAvatar name={users[id]?.username ?? "?"} userId={id} avatarUrl={users[id]?.avatar_url} color={users[id]?.color} size={24} className="ring-2 ring-[var(--note-bg)]" />
                  </span>
                ))}
              </span>
            )}
          </div>
        )}

        {shown.length > 0 && <div className="pt-1">{shown.map((i) => line(i, !!i.parent_id && shown.some((p) => p.id === i.parent_id)))}</div>}
        {list && !shown.length && note.items_total > 0 && (
          <p className="note-card-words flex items-center gap-2">
            <Check className="h-4 w-4" aria-hidden /> {note.shopping ? "Nothing left to buy" : "All done"}
          </p>
        )}
        {list && !note.items_total && note.shopping && <p className="note-card-words">Nothing to buy</p>}

        {mixed.map((r, i) =>
          r.item ? (
            line(r.item)
          ) : (
            <p key={i} className="note-card-words note-clamp" style={{ WebkitLineClamp: 5 }}>
              {say(r.text)}
            </p>
          ),
        )}
        {!mixed.length &&
          text &&
          (code ? (
            <p className="note-card-code">{say(text)}</p>
          ) : (
            <p className="note-card-words note-clamp" data-big={!title && text.length < 130 ? "" : undefined} style={{ WebkitLineClamp: title || text.length >= 130 ? 5 : 6 }}>
              {say(text)}
            </p>
          ))}
        {nothing && <p className="note-card-words">Empty note</p>}
        {audio > 0 && <CardVoice note={note} ms={base.audio_ms} disabled={trash || selecting} />}
        {images > covers.length && !covers.length && (
          <p className="note-card-foot">
            <ImageIcon className="h-4 w-4" aria-hidden /> {images === 1 ? "1 picture" : `${images} pictures`}
          </p>
        )}

        {list && note.shopping && still.length > 0 && !trash ? (
          <div className="flex items-center gap-2 pt-2.5">
            <span className="note-muted min-w-0 flex-1 text-[15px]">{left > 0 && `${left} more`}</span>
            <button type="button" className="note-pill" disabled={selecting} onClick={() => w.shop(note.id)}>
              <ShoppingBasket className="h-[18px] w-[18px]" aria-hidden /> Start shopping
            </button>
          </div>
        ) : (
          <p className="note-card-foot">
            {list && left > 0 && <span>{left} more</span>}
            {note.reminder && !trash && (
              <span data-note-reminder="" className={cn("inline-flex items-center gap-1", reminderWhen(note.reminder) === "overdue" && "text-[var(--danger-ink)]")}>
                <AlarmClock className="h-3.5 w-3.5" aria-hidden />
                <span className="sr-only">Reminder: </span>
                {reminderLabel(note.reminder)}
              </span>
            )}
            {note.changed && !trash ? (
              <span data-note-changed="" className="inline-flex min-w-0 items-center gap-1.5 font-medium text-[var(--note-text)]">
                <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" />
                <span className="truncate">{editor ? `${editor} changed this` : "Changed"}</span>
              </span>
            ) : (
              <span>{quietDate(trash ? note.trashed_at ?? note.updated_at : note.updated_at)}</span>
            )}
            {note.pinned && !trash && !note.shopping && <Pin className="h-3.5 w-3.5" aria-label="Kept at hand" />}
            {note.document && <FileText className="h-3.5 w-3.5" aria-label="A document was made of it" />}
            {w.waiting.has(note.id) && (
              <span className="inline-flex items-center gap-1">
                <CloudOff className="h-3.5 w-3.5" aria-hidden /> Saved on this device
              </span>
            )}
          </p>
        )}
      </div>

      {/* A mouse: pick it, or more to do with it. A finger holds the card. */}
      {!trash && (picked || selecting) && (
        <span aria-hidden className={cn("pointer-events-none absolute right-2.5 top-2.5 grid h-6 w-6 place-items-center rounded-full", picked ? "bg-[var(--accent)] text-[var(--on-accent)]" : "border-2 border-[color-mix(in_srgb,var(--text)_38%,transparent)] bg-[var(--note-bg)]")}>
          {picked && <Check className="h-4 w-4" />}
        </span>
      )}
      {!selecting && (
        <span className="note-card-tools">
          <button ref={more} type="button" className="ui-ib" aria-label={`More for ${name}`} aria-haspopup="menu" onClick={() => more.current && w.menu(note.id, more.current)}>
            <MoreHorizontal className="h-[18px] w-[18px]" />
          </button>
        </span>
      )}
    </article>
  );
});

/** One recording plays at a time, wherever its card is. */
let playing: HTMLAudioElement | null = null;

function CardVoice({ note, ms, disabled }: { note: Note; ms: number; disabled?: boolean }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [state, setState] = useState<"off" | "loading" | "on">("off");
  const [at, setAt] = useState(0);
  const first = Array.isArray(note.attachments) ? note.attachments.find((a) => a.kind === "audio") : undefined;
  const peaks = bars(first?.peaks);
  useEffect(
    () => () => {
      audio.current?.pause();
    },
    [],
  );
  const toggle = async () => {
    if (state === "on") return audio.current?.pause();
    if (!audio.current) {
      setState("loading");
      let att: NoteAttachment | undefined = first;
      if (!att?.urls) {
        await fetchNote(note.id);
        const whole = useNotes.getState().notes[note.id]?.attachments;
        att = Array.isArray(whole) ? whole.find((a) => a.kind === "audio") : undefined;
      }
      const src = att?.urls?.play ?? att?.urls?.original ?? att?.local?.url ?? (att && localUrl(att.id));
      if (!src) {
        setState("off");
        toast.error("Couldn't play that just now.");
        return;
      }
      const a = new Audio(src);
      audio.current = a;
      a.ontimeupdate = () => setAt(a.currentTime / (a.duration && Number.isFinite(a.duration) ? a.duration : ms / 1000 || 1));
      a.onplay = () => setState("on");
      a.onpause = () => setState("off");
      a.onended = () => (setState("off"), setAt(0));
    }
    if (playing && playing !== audio.current) playing.pause();
    playing = audio.current;
    audio.current.play().catch(() => {
      setState("off");
      audio.current = null;
      toast.error("Couldn't play that just now.");
    });
  };
  return (
    <div className="flex items-center gap-3 pt-2.5">
      <button type="button" disabled={disabled || state === "loading"} onClick={() => void toggle()} aria-label={state === "on" ? "Pause the recording" : "Play the recording"} className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[var(--text)] text-[var(--bg)] transition active:scale-95">
        {state === "loading" ? <Loader2 className="h-[18px] w-[18px] animate-spin" /> : state === "on" ? <Pause className="h-[18px] w-[18px] fill-current" /> : <Play className="ml-0.5 h-[18px] w-[18px] fill-current" />}
      </button>
      {peaks ? (
        <span aria-hidden className="flex h-7 min-w-0 flex-1 items-center gap-[3px] overflow-hidden">
          {peaks.map((p, i) => (
            <i key={i} className="min-w-[2px] flex-1 rounded-sm bg-current transition-opacity" style={{ height: `${Math.max(14, p * 100)}%`, opacity: i / peaks.length < at ? 0.9 : 0.32 }} />
          ))}
        </span>
      ) : (
        <span aria-hidden className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--text)_18%,transparent)]">
          <i className="block h-full rounded-full bg-current" style={{ width: `${at * 100}%` }} />
        </span>
      )}
      <span className="note-muted text-[13px] tabular-nums">
        <span className="sr-only">Voice recording </span>
        {ms > 0 && minutes(ms)}
      </span>
    </div>
  );
}

/** Two dozen bars out of however many the recording has. */
function bars(peaks: number[] | null | undefined): number[] | null {
  if (!peaks?.length) return null;
  const n = Math.min(24, peaks.length);
  const top = Math.max(...peaks, 0.01);
  return Array.from({ length: n }, (_, i) => Math.max(...peaks.slice(Math.floor((i * peaks.length) / n), Math.max(Math.floor(((i + 1) * peaks.length) / n), Math.floor((i * peaks.length) / n) + 1))) / top);
}
