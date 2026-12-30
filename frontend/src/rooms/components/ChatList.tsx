import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart3, Bell, BellOff, CalendarDays, CheckCheck, ChevronDown, ChevronRight, EyeOff, Moon, Phone, Pin, PinOff, Split, UserPlus, Users } from "lucide-react";
import { useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { roomsApi, type Bootstrap, type ComingUp } from "@/api/rooms";
import { Count } from "@/components/shared/Count";
import { Menu, useContextMenu, type MenuItem } from "@/components/shared/Menu";
import { useCallStore } from "@/rtc/call/store";

import { setLevel, splitChat } from "../apps/actions";
import { AppMark } from "../apps/marks";
import { appName, connected, isOutside, OWN, several } from "../apps/model";
import { SameSheet } from "../apps/Same";
import { SaveContact, type WhoToSave } from "../apps/SaveContact";
import { shortName } from "../cache";
import { COMING_KEY, hideChat, markChatRead, setMuted, setPinned } from "../chatActions";
import { isOpen, previewWords, type Chat } from "../chats";
import { shortWhen } from "../format";
import { calm, EASE } from "../motion";
import { useRoomsStore } from "../store";
import { planWhen } from "../when";
import { ChatFace } from "./ui";

/** Everybody and every group you talk with: those kept at the top, larger and
 *  with what's coming up, then the rest, whoever wrote last first. */
export function ChatList({ b, pinned, rest, quiet, openId, search = "", onQuiet }: { b: Bootstrap; pinned: Chat[]; rest: Chat[]; quiet?: Chat[]; openId: string | null; /** Kept in every address: which list this is. */ search?: string; onQuiet?: () => void }) {
  const qc = useQueryClient();
  const [saving, setSaving] = useState<WhoToSave | null>(null);
  const [same, setSame] = useState<Chat | null>(null);
  const [shut, setShut] = useState(readShut);
  const menu = useContextMenu<Chat>();
  const { data: next } = useQuery({ queryKey: COMING_KEY, queryFn: roomsApi.comingUp, enabled: pinned.length > 0, staleTime: 60_000 });
  const box = useRef<HTMLDivElement>(null);
  useGlide(box, [...pinned, ...rest].map((c) => c.key).join());

  const row = (c: Chat) => <ChatRow key={c.key} b={b} chat={c} open={isOpen(c, openId)} next={next?.[c.id]} search={search} onMenu={(e) => menu.open(e, c)} />;
  // By app: each chat once, at the app its latest came from.
  const sections = b.apps?.grouped && several(b) && onQuiet ? [OWN, ...connected(b).map((a) => a.id)].map((app) => ({ app, chats: rest.filter((c) => (c.apps.includes(OWN) && c.apps.length === 1 ? OWN : c.last?.app ?? OWN) === app) })).filter((s) => s.chats.length) : null;
  const flip = (app: string) =>
    setShut((was) => {
      const now = was.includes(app) ? was.filter((x) => x !== app) : [...was, app];
      try {
        localStorage.setItem(SHUT, JSON.stringify(now));
      } catch {
        /* open again next time */
      }
      return now;
    });
  return (
    <div ref={box} className="rm-rows">
      {pinned.length > 0 && <ul aria-label="Kept at the top">{pinned.map(row)}</ul>}
      {pinned.length > 0 && rest.length > 0 && <div className="rm-rule" />}
      {sections
        ? sections.map(({ app, chats }) => {
            const closed = shut.includes(app);
            const n = chats.reduce((a, c) => a + c.unread, 0);
            return (
              <section key={app}>
                <button type="button" className="rm-sec" aria-expanded={!closed} onClick={() => flip(app)}>
                  <AppMark app={app} name={appName(b, app)} size={22} />
                  <span>{appName(b, app)}</span>
                  {closed && <Count n={n} />}
                  <ChevronDown aria-hidden />
                </button>
                {!closed && <ul aria-label={appName(b, app)}>{chats.map(row)}</ul>}
              </section>
            );
          })
        : rest.length > 0 && <ul aria-label="Chats">{rest.map(row)}</ul>}
      {!!quiet?.length && onQuiet && <QuietRow b={b} chats={quiet} onOpen={onQuiet} />}
      <Menu
        {...menu.menuProps}
        label={menu.target ? `${menu.target.title}: what to do` : undefined}
        items={menu.target ? (menu.target.rooms.some(isOutside) ? outsideItems(qc, b, menu.target, setSaving, setSame) : [...chatItems(qc, menu.target), ...(several(b) && !menu.target.group ? [{ label: "Same person as…", icon: Users, onSelect: () => setSame(menu.target) }] : [])]) : []}
      />
      <SaveContact b={b} who={saving} onClose={() => setSaving(null)} />
      <SameSheet b={b} chat={same} onClose={() => setSame(null)} />
    </div>
  );
}

function chatItems(qc: ReturnType<typeof useQueryClient>, c: Chat): MenuItem[] {
  return [
    c.pinned ? { label: "Take down from the top", icon: PinOff, onSelect: () => void setPinned(qc, c, false) } : { label: "Keep at the top", icon: Pin, onSelect: () => void setPinned(qc, c, true) },
    c.muted ? { label: "Unmute", icon: Bell, onSelect: () => void setMuted(qc, c, false) } : { label: "Mute", icon: BellOff, onSelect: () => void setMuted(qc, c, true) },
    (c.unread > 0 || c.quiet > 0) && { label: "Mark as read", icon: CheckCheck, onSelect: () => markChatRead(qc, c) },
    { type: "divider" },
    { label: "Hide until somebody writes", icon: EyeOff, onSelect: () => void hideChat(qc, c) },
  ];
}

const SHUT = "promptly:rooms:shut-apps";
function readShut(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(SHUT) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** The same for a chat of another app (or a person who has one there). */
function outsideItems(qc: ReturnType<typeof useQueryClient>, b: Bootstrap, c: Chat, save: (w: WhoToSave) => void, same: (c: Chat) => void): MenuItem[] {
  const theirs = c.rooms.find(isOutside)!;
  const joined = c.rooms.length > 1;
  return [
    c.pinned ? { label: "Take down from the top", icon: PinOff, onSelect: () => void setPinned(qc, c, false) } : { label: "Keep at the top", icon: Pin, onSelect: () => void setPinned(qc, c, true) },
    c.level === "quiet" ? { label: "Take out of Quiet", icon: Bell, onSelect: () => void setLevel(qc, c, "show") } : { label: "Move to Quiet", icon: Moon, onSelect: () => void setLevel(qc, c, "quiet") },
    (c.unread > 0 || c.quiet > 0) && { label: "Mark as read", icon: CheckCheck, onSelect: () => markChatRead(qc, c) },
    { type: "divider" },
    !theirs.group && { label: "Save as contact", icon: UserPlus, onSelect: () => save({ roomId: theirs.id, personId: theirs.person_id, name: c.title }) },
    !theirs.group && { label: "Same person as…", icon: Users, onSelect: () => same(c) },
    joined && { label: `Take ${appName(b, theirs.app ?? "")} apart again`, icon: Split, onSelect: () => void splitChat(qc, theirs.id, "They're two chats again") },
    { type: "divider" },
    { label: "Hide this chat", icon: EyeOff, onSelect: () => void setLevel(qc, c, "hide") },
  ];
}

/** What you put in Quiet, all in one row: how many, and how much is new. */
function QuietRow({ b, chats, onOpen }: { b: Bootstrap; chats: Chat[]; onOpen: () => void }) {
  const n = chats.reduce((a, c) => a + c.unread + c.quiet, 0);
  return (
    <div className="rm-quiet">
      <button type="button" className="rm-row" onClick={onOpen}>
        <span className="rm-stack" aria-hidden>
          {chats.slice(0, 3).map((c) => (
            <ChatFace key={c.key} b={{ ...b, apps: null }} chat={c} size={26} />
          ))}
        </span>
        <span className="rm-row-text">
          <span className="rm-row-top">
            <b>Quiet</b>
          </span>
          <span className="rm-row-mid">
            <span className="rm-row-said">
              {chats.length} {chats.length === 1 ? "chat" : "chats"}
              {n ? `, ${n} new` : ", all read"}
            </span>
          </span>
        </span>
        <ChevronRight aria-hidden className="h-5 w-5 shrink-0 text-[var(--text-muted)]" />
      </button>
    </div>
  );
}

/** How far a row slides aside for its two buttons. */
const ASIDE = 148;

function ChatRow({ b, chat, open, next, search, onMenu }: { b: Bootstrap; chat: Chat; open: boolean; next?: ComingUp; search: string; onMenu: (e: MouseEvent) => void }) {
  const qc = useQueryClient();
  const [x, setX] = useState(0);
  const drag = useRef<{ id: number; x: number; y: number; from: number; on: boolean } | null>(null);
  const swiped = useRef(false);
  const words = previewWords(b, chat);
  const onCall = useCallStore((s) => Object.values(s.live).some((c) => c.room_id === chat.id && c.live && c.in_call.length > 0));
  const busy = useWriting(b, chat);
  const fresh = chat.unread > 0;
  const count = chat.unread || chat.quiet;

  const down = (e: PointerEvent) => {
    if (e.pointerType === "mouse") return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: x, on: false };
    swiped.current = false;
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    if (!d.on) {
      if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(e.clientY - d.y)) return;
      d.on = swiped.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const to = d.from + dx;
    setX(to > 0 ? 0 : to < -ASIDE ? -ASIDE + (to + ASIDE) * 0.25 : to);
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.on) setX((v) => (v < (d.from ? -ASIDE * 0.75 : -ASIDE * 0.35) ? -ASIDE : 0));
  };
  const then = (run: () => void) => () => {
    setX(0);
    run();
  };

  return (
    <li data-glide={chat.key} className="rm-row-box">
      {x !== 0 && (
        <span className="rm-aside">
          <button type="button" onClick={then(() => void setMuted(qc, chat, !chat.muted))}>
            {chat.muted ? <Bell /> : <BellOff />}
            {chat.muted ? "Unmute" : "Mute"}
          </button>
          <button type="button" onClick={then(() => void setPinned(qc, chat, !chat.pinned))}>
            {chat.pinned ? <PinOff /> : <Pin />}
            {chat.pinned ? "Take down" : "To the top"}
          </button>
        </span>
      )}
      <Link
        to={`/rooms/r/${chat.id}${search}`}
        aria-current={open ? "page" : undefined}
        data-big={chat.pinned || undefined}
        data-chat={chat.title}
        className="rm-row"
        style={{ transform: x ? `translateX(${x}px)` : undefined, transition: drag.current?.on ? "none" : undefined }}
        draggable={false}
        onContextMenu={onMenu}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onClick={(e) => {
          if (swiped.current || x !== 0) {
            e.preventDefault();
            if (!swiped.current) setX(0);
            swiped.current = false;
          }
        }}
      >
        <ChatFace b={b} chat={chat} size={chat.pinned ? 72 : 52} />
        <span className="rm-row-text">
          <span className="rm-row-top">
            <b>{chat.title}</b>
            <time>{shortWhen(chat.at)}</time>
          </span>
          <span className="rm-row-mid">
            <span className="rm-row-said" data-new={fresh || undefined}>
              {busy ? (
                <span className="text-[var(--text)]">{busy}</span>
              ) : words ? (
                <>
                  {words.topic && `${words.topic}, `}
                  {words.who && `${words.who}: `}
                  {words.text}
                </>
              ) : (
                "Say hello"
              )}
            </span>
            {onCall && <Phone role="img" aria-label="A call is on" className="rm-on-call" />}
            {chat.muted && !(chat.level === "quiet" && !chat.pinned) && <BellOff role="img" aria-label="Muted" className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />}
            {count > 0 && (
              <>
                <Count n={count} quiet={!fresh} />
                <span className="sr-only">{count} new</span>
              </>
            )}
          </span>
          {chat.pinned && <Next next={next} />}
        </span>
      </Link>
    </li>
  );
}

function Next({ next }: { next?: ComingUp }): ReactNode {
  if (next?.poll) {
    return (
      <span className="rm-row-next">
        <BarChart3 aria-label="A question to answer" role="img" />
        <span>{next.poll.question}</span>
      </span>
    );
  }
  if (!next?.plan) return null;
  return (
    <span className="rm-row-next">
      <CalendarDays aria-label="Coming up" role="img" />
      <span>
        {next.plan.title}, {planWhen(next.plan.start, next.plan.all_day)}
      </span>
    </span>
  );
}

/** "Dad is writing", or nothing. */
export function useWriting(b: Bootstrap, chat: Chat): string | null {
  const ids = [...chat.rooms, ...chat.topics].map((r) => r.id);
  return useRoomsStore((s) => {
    for (const id of ids) {
      if (s.thinking[id]) return "Promptly is thinking";
      const who = Object.keys(s.typing[id] ?? {});
      if (who.length === 1) return chat.group ? `${shortName(b.users, who[0])} is writing` : "Writing";
      if (who.length > 1) return "Several people are writing";
    }
    return null;
  });
}

/** Rows that change places slide there. */
function useGlide(box: React.RefObject<HTMLElement>, order: string) {
  const was = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const at = new Map<string, number>();
    const rows = [...(box.current?.querySelectorAll<HTMLElement>("[data-glide]") ?? [])];
    const top = box.current?.getBoundingClientRect().top ?? 0;
    for (const el of rows) at.set(el.dataset.glide!, el.getBoundingClientRect().top - top);
    if (was.current.size && !calm()) {
      for (const el of rows) {
        const before = was.current.get(el.dataset.glide!);
        const dy = before === undefined ? 0 : before - at.get(el.dataset.glide!)!;
        if (dy) el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 380, easing: EASE });
      }
    }
    was.current = at;
  }, [box, order]);
}
