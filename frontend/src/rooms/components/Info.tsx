/**
 * Behind a chat's name: who's in it, everything that was ever put in it, and
 * what it may do to your phone. Beside the chat on a computer, over it on a
 * phone.
 */
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRightLeft, Bell, BellOff, Camera, ChevronRight, FileText, House, LogOut, MessageCircle, Phone, Pin, Play, Plus, Search as SearchIcon, Smile, Trash2, UserCheck, UserMinus, UserPlus, UserX, Video, Volume2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";

import { calendarApi } from "@/api/calendar";
import { personUserPath } from "@/api/peopleHub";
import { porchApi } from "@/api/porch";
import { roomsApi, type Bootstrap, type MediaItem, type Room, type RoomUser, type Space } from "@/api/rooms";
import { blockPerson, unblockPerson } from "@/components/people/blockActions";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Dialog } from "@/components/shared/Dialog";
import { ToggleRow } from "@/components/shared/Toggle";
import { SearchField } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { ListRow } from "@/components/shared/ListRow";
import { MenuButton, type MenuItem } from "@/components/shared/Menu";
import { promptText } from "@/components/shared/PromptDialog";
import { Segmented } from "@/components/shared/Segmented";
import { useAllApps } from "@/items/navApps";
import { squarePicture } from "@/join/picture";
import { calls } from "@/rtc/call/actions";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { About } from "../apps/About";
import { CallThem } from "../apps/CallThem";
import { isOutside } from "../apps/model";
import { BOOTSTRAP_KEY, patchRoom, shortName, updateBootstrap, upsertRoom, userName } from "../cache";
import { hideChat, setMuted, setPinned } from "../chatActions";
import { isManager, saidWords, whatOf, type Chat } from "../chats";
import { fileSize, shortWhen } from "../format";
import { isMuted, muteChoices, mutedUntilLabel } from "../receipts";
import { planDate, planWhen } from "../when";
import { GroupEmoji } from "./GroupEmoji";
import { PickPeople } from "./NewChat";
import { isVideo } from "./Pictures";
import { DateBlock, roomPlansKey } from "./Plan";
import { SearchResults } from "./Search";
import { ChatFace, UserAvatar } from "./ui";

export type InfoView = "all" | "photos" | "search";

export const mediaKey = (roomId: string, kind: "photos" | "files") => ["rooms", "media", roomId, kind] as const;

/** A chat's photos or files, newest first, page by page. */
export function useMedia(roomId: string, kind: "photos" | "files", on = true) {
  const q = useInfiniteQuery({
    queryKey: mediaKey(roomId, kind),
    queryFn: ({ pageParam }) => roomsApi.media(roomId, kind, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    enabled: on,
    staleTime: 30_000,
  });
  const items = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  return { ...q, items };
}

export function Info({
  b,
  chat,
  room,
  view,
  onView,
  onClose,
  onPhoto,
  onJump,
  onPlan,
  onTopic,
  onVoice,
  canCall,
}: {
  b: Bootstrap;
  chat: Chat;
  /** The room that's open: the chat, or one of its topics. */
  room: Room;
  view: InfoView;
  onView: (v: InfoView) => void;
  onClose: () => void;
  onPhoto: (id: string) => void;
  onJump: (roomId: string, seq: number) => void;
  onPlan: () => void;
  /** Whoever looks after the group can make topics. */
  onTopic?: () => void;
  /** Make a voice room: only for who may. */
  onVoice?: () => void;
  canCall: boolean;
}) {
  if (view === "search") return <SearchView b={b} room={room} onBack={() => onView("all")} onJump={onJump} onPhoto={onPhoto} />;
  if (view === "photos") return <MediaView b={b} room={room} onBack={() => onView("all")} onPhoto={onPhoto} onJump={onJump} />;
  if (chat.rooms.some(isOutside)) return <About {...{ b, chat, room, onView, onClose, onPhoto, onJump }} />;
  return <Main {...{ b, chat, room, onView, onClose, onPhoto, onJump, onPlan, onTopic, onVoice, canCall }} />;
}

export function Head({ title, onBack, onClose }: { title?: string; onBack?: () => void; onClose?: () => void }) {
  return (
    <div className="rm-info-head">
      {onBack && <IconButton label="Back" icon={ArrowLeft} onClick={onBack} />}
      <h2>{title}</h2>
      {onClose && <IconButton label="Close" icon={X} onClick={onClose} />}
    </div>
  );
}

export function Part({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="rm-info-part">
        <h3 className="ui-heading">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Main({ b, chat, room, onView, onClose, onPhoto, onJump, onPlan, onTopic, onVoice, canCall }: Omit<Parameters<typeof Info>[0], "view">) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const group = chat.group;
  const boss = isManager(chat);
  const topic = room.id !== chat.id;
  const other = !group ? b.users[(room.members ?? []).find((id) => id !== b.me.id) ?? ""] : undefined;
  const ids = useMemo(() => (group ? group.member_ids : (room.members ?? [])), [group, room.members]);
  const photos = useMedia(room.id, "photos");
  const files = useQuery({ queryKey: ["rooms", "media-files", room.id], queryFn: () => roomsApi.media(room.id, "files", null, 3), staleTime: 30_000 });
  const plans = useQuery({ queryKey: roomPlansKey(room.id), queryFn: () => calendarApi.roomUpcoming(room.id), staleTime: 30_000 });
  const kept = useQuery({ queryKey: ["rooms", "pins", room.id], queryFn: () => roomsApi.pins(room.id), staleTime: 15_000 });
  const [adding, setAdding] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [emoji, setEmoji] = useState(false);
  const [allPeople, setAllPeople] = useState(false);
  const canSend = room.can_send !== false;

  const refresh = () => qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
  const run = async (what: () => Promise<unknown>, sorry: string): Promise<boolean> => {
    try {
      await what();
      await refresh();
      return true;
    } catch (err) {
      toast.error(apiErrorMessage(err, sorry));
      return false;
    }
  };

  // ---- quiet ----
  const until = group ? group.muted_until : room.muted_until;
  const level = group ? group.notify : (room.notify ?? "all");
  const setLevel = (notify: "all" | "mentions") => {
    if (!group) return;
    updateBootstrap(qc, (x) => ({ ...x, spaces: x.spaces.map((s) => (s.id === group.id ? { ...s, notify, muted_until: null } : s)) }));
    void run(() => roomsApi.setSpaceNotify(group.id, notify), "That didn't work. Try again.");
  };
  const quiet: MenuItem[] = [
    ...(chat.muted ? [{ label: "Hear from this chat again", icon: Bell, onSelect: () => void setMuted(qc, chat, false) }] : []),
    ...muteChoices().map((c) => ({ label: c.key === "tomorrow" ? c.label : `For ${c.label}`, onSelect: () => void setMuted(qc, chat, c.until), checked: false })),
    { label: "Until I turn it on again", onSelect: () => void setMuted(qc, chat, true), checked: level === "none" && !isMuted(until) },
    ...(group ? [{ label: "Only when I'm mentioned", onSelect: () => setLevel(level === "mentions" ? "all" : "mentions"), checked: level === "mentions" && !isMuted(until) }] : []),
  ];

  // ---- the group ----
  const rename = async (name: string) => {
    if (!group || name === group.name) return;
    updateBootstrap(qc, (x) => ({ ...x, spaces: x.spaces.map((s) => (s.id === group.id ? { ...s, name } : s)) }));
    await run(() => roomsApi.updateSpace(group.id, { name }), "The name couldn't be changed. Try again.");
  };
  const leave = async (next?: string) => {
    if (!group) return;
    if (await run(() => roomsApi.removeSpaceMember(group.id, b.me.id, next), "That didn't work. Try again.")) {
      toast.success(`You left ${chat.title}`);
      navigate("/rooms/");
    }
  };
  const askLeave = async () => {
    if (!group) return;
    const helpers = ids.some((id) => id !== b.me.id && group.member_roles?.[id] === "admin");
    if (group.role === "owner" && !helpers && ids.length > 2) return setLeaving(true);
    const alone = ids.length === 1;
    const ok = await confirm({
      title: `Leave ${chat.title}?`,
      message: alone ? "You're the last one here, so the group goes with everything in it." : "You won't see what's said here any more. What you've sent stays. Somebody who looks after it can let you back in.",
      confirmLabel: "Leave",
      danger: true,
    });
    if (ok) await leave();
  };
  const dissolve = async () => {
    if (!group) return;
    const id = group.id;
    const ok = await confirm({ title: `Delete ${chat.title} for everyone?`, message: "Every message, photo and topic in it goes, for all of you.", confirmLabel: "Delete for everyone", danger: true });
    if (!ok) return;
    if (await run(() => roomsApi.deleteSpace(id), "That didn't work. Try again.")) {
      navigate("/rooms/");
      toast.success(`${chat.title} is deleted`, { action: { label: "Undo", onClick: () => void run(() => roomsApi.restoreSpace(id), "It's too late to bring it back.") }, duration: 30_000 });
    }
  };

  const shownPeople = useMemo(() => {
    const rank = (id: string) => (id === b.me.id ? 0 : group?.member_roles?.[id] === "owner" ? 1 : group?.member_roles?.[id] === "admin" ? 2 : 3);
    return [...ids].sort((x, y) => rank(x) - rank(y) || userName(b.users, x).localeCompare(userName(b.users, y)));
  }, [ids, b, group?.member_roles]);

  const items = photos.items;
  const callIt = <Quick icon={Phone} label="Call" onClick={() => void calls.start(chat.id, "audio")} />;
  return (
    <div className="rm-info-in">
      <Head onClose={onClose} />
      <div className="rm-hero">
        <GroupPicture chat={chat} b={b} canChange={boss && !topic} onDone={refresh} />
        {topic ? (
          <>
            <TopicName room={room} canChange={boss} />
            <p className="ui-small">A topic of {chat.title}</p>
          </>
        ) : boss && group ? (
          <NameBox name={group.name} title={chat.title} onSave={(n) => void rename(n)} />
        ) : (
          <h2>{chat.title}</h2>
        )}
        {other && other.name && other.name !== other.username && <p className="ui-small">{other.username}</p>}
      </div>

      <div className="rm-quick">
        {!group && other && !(canCall && canSend) && <CallThem b={b} room={room} title={chat.title} words />}
        {canCall && canSend && (
          <>
            {group || !other ? callIt : <CallThem b={b} room={room} title={chat.title} words instead={callIt} />}
            <Quick icon={Video} label="Video" onClick={() => void calls.start(chat.id, "video")} />
          </>
        )}
        <MenuButton label={chat.muted ? "Muted: change it" : "Mute"} items={quiet} className="rm-quick-b" placement="bottom-start">
          {chat.muted ? <BellOff aria-hidden /> : <Bell aria-hidden />}
          <span>{chat.muted ? "Muted" : "Mute"}</span>
        </MenuButton>
        <Quick icon={SearchIcon} label="Search" onClick={() => onView("search")} />
      </div>
      {chat.muted && isMuted(until) && until && <p className="ui-small pb-1 text-center">{mutedUntilLabel(until)}</p>}

      <Part title="Photos" action={(items.length > 0 || !!files.data?.items.length) && <Button variant="ghost" size="sm" onClick={() => onView("photos")}>See all</Button>}>
        {items.length > 0 ? <PhotoGrid b={b} items={items.slice(0, 6)} more={items.length > 6 || photos.hasNextPage ? () => onView("photos") : undefined} onPhoto={onPhoto} /> : <p className="ui-small">{photos.isPending ? "Looking…" : "Photos you send each other gather here."}</p>}
      </Part>

      <Part title="Plans">
        {plans.data?.events.map((ev) => (
          <ListRow key={ev.id} leading={<DateBlock date={planDate(ev.start, ev.all_day)} />} title={ev.title} subtitle={planWhen(ev.start, ev.all_day)} to={`/calendar/?event=${encodeURIComponent(ev.event_id)}`} className="-mx-3" />
        ))}
        {canSend && <ListRow leading={<Plus className="h-5 w-5" />} title="Plan something" onClick={onPlan} className="-mx-3" />}
      </Part>

      {!!kept.data?.length && (
        <Part title="Kept">
          {kept.data.slice(0, 30).map((m) => (
            <ListRow
              key={m.id}
              leading={<Pin className="h-5 w-5" />}
              title={saidWords({ body: m.body, what: whatOf(m) }, m.author_id === b.me.id)}
              subtitle={`${m.kind === "promptly" ? "Promptly" : m.author_id === b.me.id ? "You" : shortName(b.users, m.author_id)}, ${shortWhen(m.created_at)}`}
              onClick={() => onJump(room.id, m.seq)}
              className="-mx-3"
            />
          ))}
        </Part>
      )}

      {group && !topic && (
        <Part title={ids.length === 1 ? "People" : `${ids.length} people`}>
          {boss && <ListRow leading={<UserPlus className="h-5 w-5" />} title="Add someone" onClick={() => setAdding(true)} className="-mx-3" />}
          {shownPeople.slice(0, allPeople ? undefined : 12).map((id) => (
            <Person key={id} id={id} b={b} group={group} title={chat.title} run={run} />
          ))}
          {!allPeople && shownPeople.length > 12 && <ListRow title={`And ${shownPeople.length - 12} more`} onClick={() => setAllPeople(true)} className="-mx-3" />}
        </Part>
      )}

      <Part title="This chat">
        {!group && other && <ListRow leading={<UserAvatar user={other} size={24} />} title={`Their page`} trailing={<ChevronRight className="h-4 w-4" />} to={personUserPath(other.id)} className="-mx-3" />}
        {onTopic && !topic && <ListRow leading={<Plus className="h-5 w-5" />} title="Make a topic" subtitle="A side room for one thing" onClick={onTopic} className="-mx-3" />}
        {onVoice && !topic && <ListRow leading={<Volume2 className="h-5 w-5" />} title="Make a voice room" subtitle="A place to talk, you go in and out" onClick={onVoice} className="-mx-3" />}
        {group && !topic && <PorchLink group={group} title={chat.title} />}
        {group && !topic && (boss || !!group.emojis?.length) && <ListRow leading={<Smile className="h-5 w-5" />} title="Emoji of your own" subtitle={group.emojis?.length ? `${group.emojis.length} so far` : undefined} onClick={() => setEmoji(true)} className="-mx-3" />}
        {!topic && <ListRow leading={<Pin className="h-5 w-5" />} title={chat.pinned ? "Take it off the top" : "Keep it at the top"} onClick={() => void setPinned(qc, chat, !chat.pinned)} className="-mx-3" />}
        {!topic && (
          <ListRow
            leading={<X className="h-5 w-5" />}
            title="Hide until somebody writes"
            onClick={() => {
              navigate("/rooms/");
              void hideChat(qc, chat);
            }}
            className="-mx-3"
          />
        )}
        {topic && boss && <DeleteTopic chat={chat} room={room} />}
        {other && !group && (
          <ListRow leading={<span className="h-5 w-5" />} title={<span className={room.blocked ? undefined : "text-[var(--danger)]"}>{room.blocked ? `Unblock ${chat.title}` : `Block ${chat.title}`}</span>} onClick={() => void (room.blocked ? unblockPerson(qc, other) : blockPerson(qc, other))} className="-mx-3" />
        )}
        {group && !topic && <ListRow leading={<LogOut className="h-5 w-5 text-[var(--danger)]" />} title={<span className="text-[var(--danger)]">Leave this group</span>} onClick={() => void askLeave()} className="-mx-3" />}
        {group && !topic && group.role === "owner" && <ListRow leading={<Trash2 className="h-5 w-5 text-[var(--danger)]" />} title={<span className="text-[var(--danger)]">Delete it for everyone</span>} onClick={() => void dissolve()} className="-mx-3" />}
      </Part>

      {group && <AddPeople b={b} open={adding} group={group} title={chat.title} onClose={() => setAdding(false)} />}
      {group && <Heir b={b} open={leaving} ids={ids} title={chat.title} onClose={() => setLeaving(false)} onLeave={(next) => void leave(next)} />}
      {group && (
        <Dialog open={emoji} onClose={() => setEmoji(false)} title="Emoji of your own" size="md">
          <GroupEmoji group={group} />
        </Dialog>
      )}
    </div>
  );
}

export function Quick({ icon: Icon, label, onClick }: { icon: typeof Phone; label: string; onClick: () => void }) {
  return (
    <button type="button" className="rm-quick-b" onClick={onClick}>
      <Icon aria-hidden />
      <span>{label}</span>
    </button>
  );
}

/** The name, changed where it stands. */
function NameBox({ name, title, onSave }: { name: string; title: string; onSave: (n: string) => void }) {
  const [v, setV] = useState(name);
  useEffect(() => setV(name), [name]);
  return (
    <input
      className="rm-name"
      value={v}
      maxLength={80}
      placeholder={title}
      aria-label="The group's name"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => onSave(v.trim())}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        else if (e.key === "Escape") {
          e.stopPropagation();
          setV(name);
        }
      }}
    />
  );
}

function TopicName({ room, canChange }: { room: Room; canChange: boolean }) {
  const qc = useQueryClient();
  if (!canChange) return <h2>{room.name}</h2>;
  const save = async (name: string) => {
    if (!name || name === room.name) return;
    patchRoom(qc, room.id, (r) => ({ ...r, name }));
    try {
      const r = await roomsApi.updateRoom(room.id, { name });
      if (r) upsertRoom(qc, r);
    } catch (err) {
      patchRoom(qc, room.id, (r) => ({ ...r, name: room.name }));
      toast.error(apiErrorMessage(err, "The name couldn't be changed. Try again."));
    }
  };
  return <NameBox name={room.name} title={room.name} onSave={(n) => void save(n)} />;
}

function DeleteTopic({ chat, room }: { chat: Chat; room: Room }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const go = async () => {
    try {
      await roomsApi.deleteRoom(room.id);
      navigate(`/rooms/r/${chat.id}`, { replace: true });
      await qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      toast.success(`The topic ${room.name} is deleted`, {
        duration: 30_000,
        action: {
          label: "Undo",
          onClick: () =>
            void roomsApi.restoreRoom(room.id).then(
              () => qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY }),
              (err) => toast.error(apiErrorMessage(err, "It's too late to bring it back.")),
            ),
        },
      });
    } catch (err) {
      toast.error(apiErrorMessage(err, "That didn't work. Try again."));
    }
  };
  return <ListRow leading={<Trash2 className="h-5 w-5 text-[var(--danger)]" />} title={<span className="text-[var(--danger)]">Delete this topic for everyone</span>} onClick={() => void go()} className="-mx-3" />;
}

/** The group's face; whoever looks after it can put a photo there. */
function GroupPicture({ chat, b, canChange, onDone }: { chat: Chat; b: Bootstrap; canChange: boolean; onDone: () => Promise<unknown> }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const face = <ChatFace b={b} chat={chat} size={88} />;
  const group = chat.group;
  if (!canChange || !group) return <div className="flex justify-center">{face}</div>;
  const put = async (what: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await what();
      await onDone();
    } catch (err) {
      toast.error(apiErrorMessage(err, "The picture couldn't be changed. Try another one."));
    } finally {
      setBusy(false);
    }
  };
  const mark = (
    <span className="rm-face-mark" aria-hidden>
      {busy ? <span className="ui-spin" /> : <Camera />}
    </span>
  );
  return (
    <div className="flex justify-center">
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void put(async () => roomsApi.setSpacePicture(group.id, await squarePicture(f)));
        }}
      />
      {group.picture_url ? (
        <MenuButton
          label="Change the picture"
          className="rm-face-b"
          placement="bottom-start"
          items={[
            { label: "Choose another", icon: Camera, onSelect: () => input.current?.click() },
            { label: "Take it away", icon: Trash2, onSelect: () => void put(() => roomsApi.removeSpacePicture(group.id)) },
          ]}
        >
          {face}
          {mark}
        </MenuButton>
      ) : (
        <button type="button" className="rm-face-b" aria-label="Choose a picture" onClick={() => input.current?.click()}>
          {face}
          {mark}
        </button>
      )}
    </div>
  );
}

export function PhotoGrid({ b, items, more, onPhoto }: { b: Bootstrap; items: MediaItem[]; more?: () => void; onPhoto: (id: string) => void }) {
  return (
    <div className="rm-grid">
      {items.map((p, i) => {
        const last = !!more && i === items.length - 1 && items.length === 6;
        return (
          <button key={p.id} type="button" data-photo={p.id} onClick={() => (last ? more() : onPhoto(p.id))} aria-label={last ? "All photos" : `${isVideo(p) ? "Video" : "Photo"} from ${p.author_id === b.me.id ? "you" : shortName(b.users, p.author_id)}`}>
            {p.thumb_url ? <img src={p.thumb_url} alt="" loading="lazy" decoding="async" draggable={false} /> : isVideo(p) ? <video src={`${p.url}#t=0.1`} preload="metadata" muted playsInline tabIndex={-1} /> : <img src={p.url} alt="" loading="lazy" draggable={false} />}
            {isVideo(p) && <Play className="rm-play" aria-hidden />}
            {last && <span className="rm-pics-more">All</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Loads the next page when its foot comes near. */
function More({ on, onMore }: { on: boolean; onMore: () => void }) {
  const el = useRef<HTMLDivElement>(null);
  const go = useRef(onMore);
  go.current = onMore;
  useEffect(() => {
    if (!on || !el.current || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && go.current(), { rootMargin: "400px" });
    io.observe(el.current);
    return () => io.disconnect();
  }, [on]);
  return on ? (
    <div ref={el} className="flex h-14 items-center justify-center">
      <span className="ui-spin" role="status" aria-label="Loading more" />
    </div>
  ) : null;
}

function MediaView({ b, room, onBack, onPhoto, onJump }: { b: Bootstrap; room: Room; onBack: () => void; onPhoto: (id: string) => void; onJump: (roomId: string, seq: number) => void }) {
  const [kind, setKind] = useState<"photos" | "files">("photos");
  const q = useMedia(room.id, kind);
  // By month: the newest first, as they came.
  const months = useMemo(() => {
    const out: { name: string; items: MediaItem[] }[] = [];
    for (const p of q.items) {
      const name = p.created_at ? new Date(p.created_at).toLocaleDateString(undefined, { month: "long", year: "numeric" }) : "";
      if (out[out.length - 1]?.name !== name) out.push({ name, items: [] });
      out[out.length - 1].items.push(p);
    }
    return out;
  }, [q.items]);
  return (
    <div className="rm-info-in">
      <Head title="Photos and files" onBack={onBack} />
      <Segmented tabs label="Photos or files" className="w-full" value={kind} onChange={setKind} options={[{ value: "photos", label: "Photos" }, { value: "files", label: "Files" }]} />
      {months.map((m) => (
        <section key={m.name}>
          <h3 className="ui-small pb-1.5 pt-4">{m.name}</h3>
          {kind === "photos" ? (
            <PhotoGrid b={b} items={m.items} onPhoto={onPhoto} />
          ) : (
            m.items.map((f) => (
              <ListRow key={f.id} leading={<FileText className="h-5 w-5" />} title={f.filename} subtitle={`${f.author_id === b.me.id ? "You" : shortName(b.users, f.author_id)}, ${fileSize(f.size)}`} trailing={shortWhen(f.created_at)} onClick={() => onJump(f.room_id, f.seq)} className="-mx-3" />
            ))
          )}
        </section>
      ))}
      {!q.isPending && !q.items.length && <p className="ui-small py-10 text-center">{kind === "photos" ? "No photos yet." : "No files yet."}</p>}
      <More on={q.isPending || !!q.hasNextPage} onMore={() => q.hasNextPage && !q.isFetchingNextPage && void q.fetchNextPage()} />
    </div>
  );
}

function SearchView({ b, room, onBack, onJump, onPhoto }: { b: Bootstrap; room: Room; onBack: () => void; onJump: (roomId: string, seq: number) => void; onPhoto: (id: string) => void }) {
  const [q, setQ] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.querySelector("input")?.focus(), []);
  return (
    <div className="rm-info-in">
      <Head title="Search this chat" onBack={onBack} />
      <div ref={box}>
        <SearchField value={q} onChange={setQ} label="Search this chat" placeholder="Words, a name, a file" />
      </div>
      <div className="-mx-4">
        <SearchResults b={b} q={q} roomId={room.id} onPerson={() => undefined} onChat={() => undefined} onMessage={onJump} onPhoto={(p) => onPhoto(p.id)} />
      </div>
    </div>
  );
}

function Person({ id, b, group, title, run }: { id: string; b: Bootstrap; group: Space; title: string; run: (what: () => Promise<unknown>, sorry: string) => Promise<boolean> }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const u: RoomUser | undefined = b.users[id];
  const role = group.member_roles?.[id] ?? "member";
  const me = id === b.me.id;
  const name = userName(b.users, id);
  const mine = group.role;
  const boss = mine === "owner" || mine === "admin";
  const write = async () => {
    try {
      const r = await roomsApi.openDm([id]);
      upsertRoom(qc, r);
      navigate(`/rooms/r/${r.id}`);
    } catch (err) {
      toast.error(apiErrorMessage(err, "That chat couldn't be opened. Try again."));
    }
  };
  const sorry = "That didn't work. Try again.";
  const items: MenuItem[] = [
    { label: `Write to ${shortName(b.users, id)}`, icon: MessageCircle, onSelect: () => void write() },
    ...(boss && role === "member" ? [{ label: "Let them look after the group too", icon: UserCheck, onSelect: () => void run(() => roomsApi.setSpaceMemberRole(group.id, id, "admin"), sorry) }] : []),
    ...(mine === "owner" && role === "admin"
      ? [
          { label: "No longer looks after it", icon: UserX, onSelect: () => void run(() => roomsApi.setSpaceMemberRole(group.id, id, "member"), sorry) },
          {
            label: "Hand the group over to them",
            icon: ArrowRightLeft,
            onSelect: () =>
              void confirm({ title: `Hand ${title} over to ${name}?`, message: `${name} decides from then on who looks after it. You go on helping.`, confirmLabel: "Hand it over" }).then((ok) => {
                if (ok) void run(() => roomsApi.setSpaceMemberRole(group.id, id, "owner"), sorry);
              }),
          },
        ]
      : []),
    ...(boss && role !== "owner" && (mine === "owner" || role === "member")
      ? [
          {
            label: "Take them out of the group",
            icon: UserMinus,
            danger: true,
            onSelect: () =>
              void confirm({ title: `Take ${name} out of ${title}?`, message: "They don't see what's said from then on, and need somebody to let them back in.", confirmLabel: "Take them out", danger: true }).then((ok) => {
                if (ok) void run(() => roomsApi.removeSpaceMember(group.id, id), sorry);
              }),
          },
        ]
      : []),
  ];
  return (
    <ListRow
      leading={<UserAvatar user={u} size={36} />}
      title={me ? "You" : name}
      subtitle={role === "owner" ? "Started it, and looks after it" : role === "admin" ? "Looks after it too" : undefined}
      to={me ? undefined : personUserPath(id)}
      action={!me && <MenuButton label={`More for ${name}`} items={items} />}
      className="-mx-3"
    />
  );
}

/** The same people have a group on Porch, or none yet. */
function PorchLink({ group, title }: { group: Space; title: string }) {
  const { all } = useAllApps();
  const on = all.some((a) => a.id === "porch");
  const q = useQuery({ queryKey: ["porch", "groups"], queryFn: porchApi.groups, enabled: on, staleTime: 5 * 60_000, retry: false });
  if (!on || !group.name) return null;
  const same = q.data?.groups.find((g) => g.name.trim().toLowerCase() === group.name.trim().toLowerCase());
  if (!same) return null;
  return <ListRow leading={<House className="h-5 w-5" />} title={`${title} on Porch`} subtitle="Its own people, beside this chat" trailing={<ChevronRight className="h-4 w-4" />} to={`/porch/g/${same.id}`} className="-mx-3" />;
}

export function AddPeople({ b, open, group, title, onClose }: { b: Bootstrap; open: boolean; group: Space; title: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [picked, setPicked] = useState<RoomUser[]>([]);
  const [history, setHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setPicked([]);
      setHistory(false);
    }
  }, [open]);
  const add = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    try {
      const got = await roomsApi.addSpaceMembers(
        group.id,
        picked.map((u) => u.id),
        history,
      );
      await qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      if (got.skipped.length) {
        const who = picked.filter((u) => got.skipped.includes(u.id)).map((u) => u.name || u.username);
        toast.info(`${who.join(" and ") || "Somebody"} couldn't be added.`);
      }
      onClose();
    } catch (err) {
      toast.error(apiErrorMessage(err, "They couldn't be added. Try again."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Add someone to ${title}`}
      size="md"
      footer={
        <Button variant="primary" block disabled={!picked.length} loading={busy} onClick={() => void add()}>
          {picked.length > 1 ? `Add ${picked.length} people` : "Add"}
        </Button>
      }
    >
      <PickPeople b={b} picked={picked} onPicked={setPicked} without={group.member_ids} />
      <div className="pt-2">
        <ToggleRow title="Show earlier messages" detail={history ? "They can read everything said in this group before" : "They see messages from now on, not what came before"} checked={history} onChange={setHistory} />
      </div>
    </Dialog>
  );
}

/** Somebody has to look after it when you go. */
function Heir({ b, open, ids, title, onClose, onLeave }: { b: Bootstrap; open: boolean; ids: string[]; title: string; onClose: () => void; onLeave: (next: string) => void }) {
  return (
    <Dialog open={open} onClose={onClose} title={`Who looks after ${title} when you've left?`} size="sm">
      <ul className="-mx-2 pb-1">
        {ids
          .filter((id) => id !== b.me.id)
          .map((id) => (
            <li key={id}>
              <ListRow
                leading={<UserAvatar user={b.users[id]} size={36} />}
                title={userName(b.users, id)}
                onClick={() => {
                  onClose();
                  onLeave(id);
                }}
              />
            </li>
          ))}
      </ul>
    </Dialog>
  );
}

/** A side room for one thing, so it doesn't fill the main chat. */
export async function newTopic(group: Space): Promise<Room | null> {
  const name = await promptText({ title: "New topic", message: "A side room for one thing, so it doesn't fill the main chat. The same people are in it.", label: "What's it about?", confirmLabel: "Make it" });
  if (!name) return null;
  try {
    return await roomsApi.createRoom(group.id, { name: name.slice(0, 80) });
  } catch (err) {
    toast.error(apiErrorMessage(err, "The topic couldn't be made. Try again."));
    return null;
  }
}

/** A place to talk: it's always there, and you go in and out. */
export async function newVoiceRoom(group: Space): Promise<Room | null> {
  const name = await promptText({ title: "New voice room", message: "A place to talk that's always there. Anyone in the group can go in and out, and nobody's phone rings.", label: "Name", placeholder: "Lounge", confirmLabel: "Make it" });
  if (!name) return null;
  try {
    return await roomsApi.createRoom(group.id, { name: name.slice(0, 80), kind: "voice" });
  } catch (err) {
    toast.error(apiErrorMessage(err, "The voice room couldn't be made. Try again."));
    return null;
  }
}
