/**
 * An open chat: with one person, a group, or one of a group's topics. What's
 * been said, the box to write in, and behind the name everything about it.
 */
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Upload } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { SHARE_KINDS, type ShareKind } from "@/api/crossapp";
import type { Bootstrap, MediaItem, Message, Room, RoomUser } from "@/api/rooms";
import { unblockPerson } from "@/components/people/blockActions";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { PageHeader } from "@/components/shared/PageHeader";
import { usePresence } from "@/components/shared/usePresence";
import { CallHeaderButtons, CallInProgressBar, canCallIn } from "@/rtc/call/ui/RoomCall";

import { LevelButton } from "../apps/Level";
import { appName, appOf, isOutside, rightsIn, several } from "../apps/model";
import { BOOTSTRAP_KEY, upsertRoom, userName } from "../cache";
import { groupLineWords, isManager, peopleWords, type Chat as ChatOf } from "../chats";
import { CustomEmojiProvider, EmojiGlyph } from "../customEmoji";
import { tagsFor } from "../mentions";
import { useOver } from "../over";
import { useRoomsStore } from "../store";
import { useMyLive } from "../whereabouts";
import { Composer, type ComposerAttachment, type ComposerHandle, type Via } from "./Composer";
import type { MessageCtx, PlanFrom } from "./ctx";
import { Feed } from "./Feed";
import { ForwardSheet } from "./Forward";
import { Info, newTopic, useMedia, type InfoView } from "./Info";
import { Lift } from "./Lift";
import { isImage, isVideo } from "./Pictures";
import { PlanSheet } from "./Plan";
import { ChatFace, UserAvatar } from "./ui";
import { Viewer } from "./Viewer";
import { LiveBar } from "./Where";

export function Chat({ b, chat, roomId, phone }: { b: Bootstrap; chat: ChatOf; roomId: string; phone: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { params, open, change, close } = useOver();
  const group = chat.group;
  const topic = chat.topics.find((t) => t.id === roomId) ?? null;
  const room = topic ?? chat.room;
  const outside = isOutside(room);
  // Somebody's chats of several apps are read as one.
  const together = useMemo(() => (chat.rooms.length > 1 ? chat.rooms : [room]), [chat.rooms, room]);
  const rights = useMemo(() => rightsIn(room), [room]);
  const via = useMemo<Via[]>(() => (several(b) ? together.map((r) => ({ roomId: r.id, app: appOf(r), name: appName(b, appOf(r)) })) : []), [b, together]);
  const roomRef = useRef({ room, together });
  roomRef.current = { room, together };
  const meId = b.me.id;
  const title = topic ? topic.name : chat.title;

  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [lifted, setLifted] = useState<{ m: Message; el: HTMLElement } | null>(null);
  const [forwarding, setForwarding] = useState<Message | null>(null);
  const [reacted, setReacted] = useState<{ m: Message; emoji: string } | null>(null);
  const [seen, setSeen] = useState<string[] | null>(null);
  const [planning, setPlanning] = useState<PlanFrom | null>(null);
  const [dragging, setDragging] = useState(false);
  const composer = useRef<ComposerHandle>(null);

  const ids = group ? group.member_ids : room.members;
  const people = useMemo(() => (ids ?? []).map((id) => b.users[id]).filter((u): u is RoomUser => !!u), [ids, b.users]);
  const tags = useMemo(() => tagsFor(people), [people]);
  const isGroup = !!group || !!room.group || people.length > 2;
  const readOnly = room.can_send === false;
  const canCall = canCallIn(b, chat.room) && !room.blocked && !readOnly;
  const canModerate = isManager(chat);

  // Another app of the same person: only where the next message goes changes.
  const goVia = useCallback((id: string) => navigate(`/rooms/r/${id}${window.location.search}`, { replace: true, state: window.history.state?.usr }), [navigate]);
  const onReply = useCallback(
    (m: Message) => {
      setEditing(null);
      setReplyTo(m);
      // An answer goes where the message is.
      if (m.room_id !== roomRef.current.room.id && roomRef.current.together.some((r) => r.id === m.room_id)) goVia(m.room_id);
    },
    [goVia],
  );
  const roomOf = useCallback((m: Pick<Message, "room_id">) => roomRef.current.together.find((r) => r.id === m.room_id) ?? roomRef.current.room, []);
  const bRef = useRef(b);
  bRef.current = b;
  const nameOf = useCallback((app: string) => appName(bRef.current, app), []);
  const onEdit = useCallback((m: Message | null) => {
    setReplyTo(null);
    setEditing(m);
  }, []);
  const onAsk = useCallback(
    (m: Message) => {
      onReply(m);
      composer.current?.ask();
    },
    [onReply],
  );
  const noReply = useCallback(() => setReplyTo(null), []);
  const openRef = useRef(open);
  openRef.current = open;
  const onPhoto = useCallback((id: string) => openRef.current("photo", id), []);
  const onLift = useCallback((m: Message, el: HTMLElement) => setLifted({ m, el }), []);
  const onReacted = useCallback((m: Message, emoji: string) => setReacted({ m, emoji }), []);
  const onPlan = useCallback((from: PlanFrom) => setPlanning(from), []);

  const ctx = useMemo<MessageCtx>(
    () => ({
      meId,
      meName: b.me.username,
      users: b.users,
      people,
      tags,
      group: isGroup,
      canModerate,
      phone,
      canCall,
      readOnly,
      onReply,
      onEdit,
      onAsk,
      onForward: setForwarding,
      onJump: () => undefined, // The feed has its own.
      onPhoto,
      onPlan: readOnly ? undefined : onPlan,
      onLift,
      onReacted,
      roomOf,
      appName: nameOf,
    }),
    [meId, b.me.username, b.users, people, tags, isGroup, canModerate, phone, canCall, readOnly, onReply, onEdit, onAsk, onPhoto, onPlan, onLift, onReacted, roomOf, nameOf],
  );
  const lineWords = useCallback((m: Message) => groupLineWords({ me: b.me, users: b.users } as Bootstrap, m), [b.me, b.users]);

  // ``?m=<seq>``: a link to one message.
  const linked = Number(params.get("m")) || null;
  useEffect(() => {
    if (!linked) return;
    useRoomsStore.getState().requestJump(room.id, linked);
    const next = new URLSearchParams(window.location.search);
    next.delete("m");
    navigate(`${window.location.pathname}${next.size ? `?${next}` : ""}`, { replace: true });
  }, [linked, room.id, navigate]);

  // ``?write=1``: they came to answer, so the box is ready.
  const writes = params.has("write");
  useEffect(() => {
    if (!writes) return;
    composer.current?.focus();
    const next = new URLSearchParams(window.location.search);
    next.delete("write");
    navigate(`${window.location.pathname}${next.size ? `?${next}` : ""}`, { replace: true, state: window.history.state?.usr });
  }, [writes, navigate]);

  // ``?share=<kind>:<id>``: something that goes as a card with your next
  // message (Porch's "Reply privately"). It stays until it's sent or removed.
  const share = params.get("share");
  const attachment = useMemo<ComposerAttachment | null>(() => {
    const m = /^([a-z_]{1,16}):([A-Za-z0-9:_-]{1,80})$/.exec(share ?? "");
    return m && (SHARE_KINDS as readonly string[]).includes(m[1]) ? { kind: m[1] as ShareKind, id: m[2] } : null;
  }, [share]);
  const clearAttachment = useCallback(() => {
    const next = new URLSearchParams(window.location.search);
    next.delete("share");
    navigate(`${window.location.pathname}${next.size ? `?${next}` : ""}`, { replace: true });
  }, [navigate]);

  // ---- what lies beside or over it ----
  const infoParam = params.get("info");
  const info = infoParam as InfoView | null;
  const { mounted: infoThere, closing: infoLeaving } = usePresence(!!info, 380);
  const lastInfo = useRef<InfoView>("all");
  if (info) lastInfo.current = info;
  const onInfoView = (v: InfoView) => (v === "all" ? close("info") : open("info", v));
  const jumpTo = (rid: string, seq: number) => {
    useRoomsStore.getState().requestJump(rid, seq);
    if (rid !== roomId || phone) navigate(`/rooms/r/${rid}`, { replace: rid === roomId || together.some((r) => r.id === rid) });
  };

  const photoAt = params.get("photo");
  const live = useMyLive().find((l) => l.room_id === room.id);
  const other = !group && people.length === 2 ? people.find((u) => u.id !== meId) : undefined;
  const apps = chat.apps.map((a) => appName(b, a)).join(" and ");
  const sub = topic ? chat.title : outside || chat.rooms.length > 1 ? (room.group && people.length > 1 ? `${apps}, ${people.length} people` : apps) : isGroup ? peopleWords(b, chat) : "";
  const makeTopic = async () => {
    if (!group) return;
    const r = await newTopic(group);
    if (!r) return;
    if (!upsertRoom(qc, r)) await qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
    navigate(`/rooms/r/${r.id}`, { replace: true });
  };

  return (
    <CustomEmojiProvider space={group}>
      <div
        className="rm-chat"
        onDragOver={(e) => {
          if (readOnly || !e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
        }}
        onDrop={(e) => {
          if (readOnly || !e.dataTransfer.files.length) return;
          e.preventDefault();
          setDragging(false);
          composer.current?.addFiles(Array.from(e.dataTransfer.files));
        }}
      >
        <section className="rm-talk" aria-label={title}>
          <PageHeader
            className="rm-head"
            title={
              <button type="button" className="rm-title" aria-label={`About ${title}`} aria-expanded={!!info} onClick={() => (info ? close("info") : open("info", "all"))}>
                <ChatFace b={b} chat={chat} size={38} />
                <span>
                  <b>{title}</b>
                  {sub && <small>{sub}</small>}
                </span>
              </button>
            }
            end={
              <>
                {!outside && <CallHeaderButtons b={b} room={chat.room} title={chat.title} />}
                {chat.rooms.some(isOutside) && <LevelButton chat={chat} onHidden={() => navigate("/rooms/")} />}
              </>
            }
          />
          {chat.topics.length > 0 && <Topics chat={chat} roomId={roomId} onNew={canModerate ? () => void makeTopic() : undefined} />}
          <CallInProgressBar b={b} room={chat.room} title={chat.title} />
          {live && <LiveBar messageId={live.message_id} to={live.to} until={live.until} />}

          {room.asks && (
            <p className="rm-note rm-asks" role="status">
              {title} isn't somebody you've written with. Answering lets them write to you.
            </p>
          )}
          <Feed key={chat.key + (topic?.id ?? "")} room={room} rooms={together} title={title} ctx={ctx} lineWords={lineWords} onSeen={setSeen} />

          {readOnly ? (
            // Closed by a block. Whoever was blocked only ever sees the plain
            // line, never the word "block".
            <div className="rm-closed">
              {room.blocked && other ? (
                <>
                  <span>You've blocked {userName(b.users, other.id)}.</span>
                  <Button size="sm" onClick={() => void unblockPerson(qc, other)}>
                    Unblock
                  </Button>
                </>
              ) : outside ? (
                <>
                  <span>{apps} isn't connected. You can still read here.</span>
                  <Button size="sm" onClick={() => navigate(`/rooms/?apps=${encodeURIComponent(appOf(room))}`)}>
                    Sign in
                  </Button>
                </>
              ) : (
                "Messages can't be sent in this chat."
              )}
            </div>
          ) : (
            <Composer
              ref={composer}
              roomId={room.id}
              room={room}
              rights={rights}
              via={via}
              onVia={goVia}
              draftKey={chat.rooms.length > 1 ? chat.key : room.id}
              title={title}
              people={people}
              tags={tags}
              meId={meId}
              phone={phone}
              users={b.users}
              replyTo={replyTo}
              onCancelReply={noReply}
              editing={editing}
              onEdit={onEdit}
              onPlan={() => setPlanning({})}
              attachment={attachment}
              onClearAttachment={clearAttachment}
              gifSearch={b.media?.gif_search ?? null}
            />
          )}
        </section>

        {infoThere && (
          <aside className="rm-info promptly-scroll" data-phone={phone || undefined} data-leaving={infoLeaving || undefined} aria-label={`About ${title}`}>
            <Info b={b} chat={chat} room={room} view={info ?? lastInfo.current} onView={onInfoView} onClose={() => close("info")} onPhoto={onPhoto} onJump={jumpTo} onPlan={() => setPlanning({})} onTopic={canModerate ? () => void makeTopic() : undefined} canCall={canCall} />
          </aside>
        )}

        {photoAt && (
          <Photos
            b={b}
            roomId={photoRoom(together, room, photoAt)}
            at={photoAt}
            onAt={(id) => change("photo", id)}
            onClose={() => close("photo")}
            onReply={
              readOnly
                ? undefined
                : (p) => {
                    const m = useRoomsStore.getState().windows[p.room_id]?.messages.find((x) => x.id === p.message_id);
                    close("photo");
                    if (m) onReply(m);
                    else useRoomsStore.getState().requestJump(p.room_id, p.seq);
                  }
            }
          />
        )}
        {lifted && <Lift key={lifted.m.id} m={lifted.m} el={lifted.el} ctx={ctx} onClose={() => setLifted(null)} />}
        <ForwardSheet b={b} m={forwarding} onClose={() => setForwarding(null)} />
        <PlanSheet open={!!planning} onClose={() => setPlanning(null)} room={{ id: room.id, name: title }} members={people} meId={meId} from={planning} />
        <WhoReacted b={b} what={reacted} onClose={() => setReacted(null)} />
        <Dialog open={!!seen} onClose={() => setSeen(null)} title="Seen by" size="sm">
          <Names b={b} ids={seen ?? []} />
        </Dialog>

        {dragging && (
          <div className="rm-drop" aria-hidden>
            <Upload /> Let go to add it to your message
          </div>
        )}
      </div>
    </CustomEmojiProvider>
  );
}

/** Which of the rooms read together a photo is in. */
function photoRoom(rooms: Room[], room: Room, id: string): string {
  if (rooms.length < 2) return room.id;
  const { windows } = useRoomsStore.getState();
  return rooms.find((r) => windows[r.id]?.messages.some((m) => m.attachments.some((a) => a.id === id)))?.id ?? room.id;
}

/** The chat itself, then its topics; an orange dot where something is new. */
function Topics({ chat, roomId, onNew }: { chat: ChatOf; roomId: string; onNew?: () => void }) {
  const navigate = useNavigate();
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    bar.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [roomId]);
  const rooms = [{ ...chat.room, name: "Chat" }, ...chat.topics];
  // Going to another topic isn't a step further in: Back still goes to the list.
  const go = (id: string) => id !== roomId && navigate(`/rooms/r/${id}`, { replace: true });
  return (
    <div
      ref={bar}
      className="rm-topics"
      role="tablist"
      aria-label="Topics"
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const at = rooms.findIndex((r) => r.id === roomId);
        go(rooms[(at + step + rooms.length) % rooms.length].id);
      }}
    >
      {rooms.map((r) => (
        <button key={r.id} type="button" role="tab" aria-selected={r.id === roomId} tabIndex={r.id === roomId ? 0 : -1} onClick={() => go(r.id)}>
          <span>
            {r.name}
            {r.id !== roomId && r.unread > 0 && (
              <>
                <i aria-hidden />
                <span className="sr-only">, something new</span>
              </>
            )}
          </span>
        </button>
      ))}
      {onNew && (
        <button type="button" aria-label="New topic" title="New topic" onClick={onNew}>
          <span>
            <Plus aria-hidden />
          </span>
        </button>
      )}
    </div>
  );
}

function Photos({ b, roomId, at, onAt, onClose, onReply }: { b: Bootstrap; roomId: string; at: string; onAt: (id: string) => void; onClose: () => void; onReply?: (p: MediaItem) => void }) {
  const media = useMedia(roomId, "photos");
  const messages = useRoomsStore((s) => s.windows[roomId]?.messages);
  // Those of the chat's whole history, and what's on screen (which can be
  // further back than has been fetched, or a moment old).
  const items = useMemo(() => {
    const all = new Map<string, MediaItem>(media.items.map((p) => [p.id, p]));
    for (const m of messages ?? [])
      for (const a of m.attachments) if ((isImage(a) || isVideo(a)) && !all.has(a.id)) all.set(a.id, { ...a, message_id: m.id, room_id: m.room_id, seq: m.seq, author_id: m.author_id, body: m.body, created_at: m.created_at });
    const order = new Map([...all.keys()].map((id, i) => [id, i]));
    return [...all.values()].sort((x, y) => x.seq - y.seq || order.get(x.id)! - order.get(y.id)!);
  }, [media.items, messages]);
  const { hasNextPage, isFetchingNextPage, fetchNextPage, isPending } = media;
  const older = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  const there = items.some((p) => p.id === at);
  // An address with a photo that's gone.
  useEffect(() => {
    if (!there && !isPending && !isFetchingNextPage) {
      if (hasNextPage) void fetchNextPage();
      else onClose();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [there, isPending, isFetchingNextPage, hasNextPage]);
  return there ? <Viewer b={b} items={items} at={at} onAt={onAt} onOlder={older} onClose={onClose} onReply={onReply} /> : null;
}

function Names({ b, ids }: { b: Bootstrap; ids: string[] }) {
  return (
    <ul className="pb-1">
      {ids.map((id) => (
        <li key={id} className="flex min-h-[48px] items-center gap-3">
          <UserAvatar user={b.users[id]} size={32} />
          <span className="min-w-0 flex-1 truncate">{id === b.me.id ? "You" : userName(b.users, id)}</span>
        </li>
      ))}
    </ul>
  );
}

function WhoReacted({ b, what, onClose }: { b: Bootstrap; what: { m: Message; emoji: string } | null; onClose: () => void }) {
  const last = useRef(what);
  if (what) last.current = what;
  const m = last.current?.m;
  return (
    <Dialog open={!!what} onClose={onClose} title="Reactions" size="sm">
      <div className="flex flex-col gap-3 pb-1">
        {[...(m?.reactions ?? [])]
          .sort((x, y) => Number(y.emoji === last.current?.emoji) - Number(x.emoji === last.current?.emoji))
          .map((r) => (
            <section key={r.emoji} className="flex gap-3" aria-label={r.emoji}>
              <span className="w-8 pt-2 text-center text-[22px] leading-8">
                <EmojiGlyph e={r.emoji} className="h-7 w-7 object-contain" />
              </span>
              <div className="min-w-0 flex-1">
                <Names b={b} ids={r.user_ids} />
              </div>
            </section>
          ))}
      </div>
    </Dialog>
  );
}
