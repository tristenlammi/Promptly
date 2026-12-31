/**
 * The places of a group: its chat, its topics and its voice rooms, with who is
 * in each. A column beside the chat on a computer; on a phone the page a
 * group opens with. Only for a group that has more than its one chat.
 */
import { Hash, Info as InfoIcon, Plus, Volume2 } from "lucide-react";
import type { MouseEvent } from "react";
import { useMatch, useNavigate } from "react-router-dom";

import type { Bootstrap, Room } from "@/api/rooms";
import type { VoiceMember } from "@/api/voiceChannels";
import { IconButton } from "@/components/shared/IconButton";
import { Menu, useContextMenu } from "@/components/shared/Menu";
import { PageHeader } from "@/components/shared/PageHeader";
import { MemberIcons, VoiceAvatar } from "@/rtc/ui/bits";
import { useChannelMembers, useSpeaking } from "@/rtc/ui/directory";
import { useVoiceUi } from "@/rtc/ui/uiStore";
import { voice } from "@/rtc/voice/actions";

import { effectiveNotify, userName } from "../cache";
import { isManager, peopleWords, type Chat } from "../chats";
import { goIn, useMakePlace, usePlaceMenu } from "../placeActions";
import { ChatFace } from "./ui";
import { VoiceCard } from "./VoiceCard";

export function Places({ b, chat, phone, beside, onBack }: { b: Bootstrap; chat: Chat; phone: boolean; /** Next to the chat, not in its place. */ beside: boolean; onBack?: () => void }) {
  const navigate = useNavigate();
  const openId = useMatch("/rooms/r/:roomId")?.params.roomId ?? null;
  const may = isManager(chat);
  const make = useMakePlace(chat.group);
  const { items, shown } = usePlaceMenu(b, chat);
  const menu = useContextMenu<Room>();
  // The chat with what's behind the name open; closing it comes back here.
  const about = () => navigate(`/rooms/r/${chat.id}?info=all`, { state: { over: 1 } });
  // From one place to another isn't a step further in: Back still goes to the list.
  const go = (room: Room) => {
    if (room.kind === "voice") goIn(room, may);
    if (room.id !== openId) navigate(`/rooms/r/${room.id}`, { replace: beside });
  };
  const onMenu = (e: MouseEvent, room: Room) => {
    if (items(room).length) menu.open(e, room);
  };
  const sub = peopleWords(b, chat);
  const name = (
    <>
      <ChatFace b={b} chat={chat} size={beside ? 34 : 42} />
      <span>
        <b>{chat.title}</b>
        {sub && <small>{sub}</small>}
      </span>
    </>
  );
  return (
    <nav className="rm-places" data-beside={beside || undefined} aria-label={`In ${chat.title}`}>
      {beside ? (
        <button type="button" className="rm-title" onClick={about} title={`About ${chat.title}`}>
          {name}
        </button>
      ) : (
        <PageHeader className="rm-head" title={<div className="rm-title">{name}</div>} onBack={onBack} backLabel="Back" end={<IconButton label={`About ${chat.title}`} icon={InfoIcon} onClick={about} />} />
      )}
      <div className="rm-places-in promptly-scroll">
        <Kind title="Chats" add={may ? { label: "New topic", run: make.topic } : undefined}>
          {[chat.room, ...chat.topics].map((r) => (
            <TextRow key={r.id} room={r} name={r.id === chat.id ? "Chat" : r.name} open={beside && r.id === openId} muted={effectiveNotify(r, chat.group) === "none"} onGo={() => go(r)} onMenu={(e) => onMenu(e, r)} />
          ))}
        </Kind>
        {b.voice_available === true && (chat.voice.length > 0 || may) && (
          <Kind title="Voice" add={may ? { label: "New voice room", run: make.voice } : undefined}>
            {chat.voice.map((r) => (
              <VoiceRow key={r.id} b={b} room={r} open={beside && r.id === openId} onGo={() => go(r)} onMenu={(e) => onMenu(e, r)} />
            ))}
          </Kind>
        )}
      </div>
      <VoiceCard b={b} phone={phone} />
      <Menu {...menu.menuProps} label={menu.target ? `${menu.target.name}: what to do` : undefined} items={menu.target ? items(menu.target) : []} />
      {shown}
    </nav>
  );
}

function Kind({ title, add, children }: { title: string; add?: { label: string; run: () => void }; children: React.ReactNode }) {
  return (
    <section className="rm-kind" aria-label={title}>
      <div className="rm-kind-head">
        <h2>{title}</h2>
        {add && (
          <button type="button" className="ui-reach" aria-label={add.label} title={add.label} onClick={add.run}>
            <Plus aria-hidden />
          </button>
        )}
      </div>
      <ul>{children}</ul>
    </section>
  );
}

function TextRow({ room, name, open, muted, onGo, onMenu }: { room: Room; name: string; open: boolean; muted: boolean; onGo: () => void; onMenu: (e: MouseEvent) => void }) {
  const fresh = room.unread > 0 && !open;
  return (
    <li>
      <button type="button" className="rm-place" aria-current={open ? "page" : undefined} data-new={(fresh && !muted) || undefined} onClick={onGo} onContextMenu={onMenu}>
        <Hash aria-hidden />
        <span>{name}</span>
        {fresh && (
          <>
            <i aria-hidden data-quiet={muted || undefined} />
            <span className="sr-only">, something new</span>
          </>
        )}
      </button>
    </li>
  );
}

function VoiceRow({ b, room, open, onGo, onMenu }: { b: Bootstrap; room: Room; open: boolean; onGo: () => void; onMenu: (e: MouseEvent) => void }) {
  const members = useChannelMembers(room.id);
  const limit = room.voice?.user_limit ?? 0;
  const n = members.length;
  return (
    <li>
      <button
        type="button"
        className="rm-place"
        aria-current={open ? "page" : undefined}
        data-live={n > 0 || undefined}
        title={`Go into ${room.name}`}
        onClick={onGo}
        onContextMenu={onMenu}
        onPointerEnter={() => void voice.prepare()}
        onFocus={() => void voice.prepare()}
      >
        <Volume2 aria-hidden />
        <span>{room.name}</span>
        {limit > 0 && (
          <small aria-hidden>
            {n}/{limit}
          </small>
        )}
        <span className="sr-only">, voice room, {n === 0 ? "nobody in it" : n === 1 ? "1 person in it" : `${n} people in it`}</span>
      </button>
      {n > 0 && (
        <ul className="rm-inside" aria-label={`In ${room.name}`}>
          {members.map((m) => (
            <Inside key={m.user_id} b={b} roomId={room.id} m={m} />
          ))}
        </ul>
      )}
    </li>
  );
}

function Inside({ b, roomId, m }: { b: Bootstrap; roomId: string; m: VoiceMember }) {
  const speaking = useSpeaking(roomId, m.user_id);
  const openMenu = useVoiceUi((v) => v.openPersonMenu);
  const me = m.user_id === b.me.id;
  const open = (e: MouseEvent<HTMLElement>) => {
    e.preventDefault();
    openMenu({ userId: m.user_id, roomId, anchor: e.currentTarget, point: e.type === "contextmenu" && e.clientX ? { x: e.clientX, y: e.clientY } : null });
  };
  return (
    <li>
      <button type="button" aria-haspopup="dialog" onClick={open} onContextMenu={open}>
        <VoiceAvatar user={b.users[m.user_id]} size={24} speaking={speaking} className="[--voice-ring-gap:var(--bg)]" />
        <span>{me ? "You" : userName(b.users, m.user_id)}</span>
        {speaking && <span className="sr-only">, talking</span>}
        <MemberIcons m={m} />
      </button>
    </li>
  );
}
