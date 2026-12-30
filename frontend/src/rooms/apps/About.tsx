/** Behind the name of a chat at another app: how loud it is, its photos, who
 *  is in it, and keeping somebody as a contact. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pin, Search, Split, UserPlus, Users, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";

import { roomsApi, type Bootstrap, type MediaItem, type Room } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { ListRow } from "@/components/shared/ListRow";
import { MenuButton } from "@/components/shared/Menu";

import { shortName, userName } from "../cache";
import { setPinned } from "../chatActions";
import { saidWords, whatOf, type Chat } from "../chats";
import { Head, Part, PhotoGrid, Quick, useMedia, type InfoView } from "../components/Info";
import { ChatFace, UserAvatar } from "../components/ui";
import { shortWhen } from "../format";
import { setLevel, splitChat } from "./actions";
import { CallThem, reachKey } from "./CallThem";
import { LevelButton } from "./Level";
import { appName, appOf, isOutside } from "./model";
import { SameSheet } from "./Same";
import { SaveContact, type WhoToSave } from "./SaveContact";

export function About({ b, chat, room, onView, onClose, onPhoto, onJump }: { b: Bootstrap; chat: Chat; room: Room; onView: (v: InfoView) => void; onClose: () => void; onPhoto: (id: string) => void; onJump: (roomId: string, seq: number) => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  // Of the chat you'd write in now; the other one's are a switch away.
  const photos = useMedia(room.id, "photos");
  const files = useQuery({ queryKey: ["rooms", "media-files", room.id], queryFn: () => roomsApi.media(room.id, "files", null, 3), staleTime: 30_000 });
  const kept = useQuery({ queryKey: ["rooms", "pins", room.id], queryFn: () => roomsApi.pins(room.id), staleTime: 15_000 });
  const [saving, setSaving] = useState<WhoToSave | null>(null);
  const [same, setSame] = useState<Chat | null>(null);
  const [all, setAll] = useState(false);
  const theirs = chat.rooms.find(isOutside) ?? room;
  const joined = chat.rooms.length > 1;
  const people = useMemo(() => (theirs.group ? (theirs.members ?? []).filter((id) => id !== b.me.id).sort((x, y) => userName(b.users, x).localeCompare(userName(b.users, y))) : []), [theirs, b]);
  const away = () => navigate(`/rooms/${window.location.search.includes("list=quiet") ? "?list=quiet" : ""}`);
  return (
    <div className="rm-info-in">
      <Head onClose={onClose} />
      <div className="rm-hero">
        <ChatFace b={b} chat={chat} size={88} />
        <h2>{chat.title}</h2>
        <p className="ui-small">{chat.apps.map((a) => appName(b, a)).join(" and ")}</p>
      </div>
      <div className="rm-quick">
        {!theirs.group && <CallThem b={b} room={theirs} title={chat.title} words />}
        <LevelButton chat={chat} words className="rm-quick-b" onHidden={away} />
        <Quick icon={Search} label="Search" onClick={() => onView("search")} />
        {!theirs.group && <Quick icon={UserPlus} label="Contact" onClick={() => setSaving({ roomId: theirs.id, personId: theirs.person_id, name: chat.title })} />}
      </div>

      <Part title={joined ? `Photos on ${appName(b, appOf(room))}` : "Photos"} action={(photos.items.length > 0 || !!files.data?.items.length) && <Button variant="ghost" size="sm" onClick={() => onView("photos")}>See all</Button>}>
        {photos.items.length > 0 ? <PhotoGrid b={b} items={photos.items.slice(0, 6) as MediaItem[]} more={photos.items.length > 6 || photos.hasNextPage ? () => onView("photos") : undefined} onPhoto={onPhoto} /> : <p className="ui-small">{photos.isPending ? "Looking…" : "Photos you send each other gather here."}</p>}
      </Part>

      {!!kept.data?.length && (
        <Part title="Kept">
          {kept.data.slice(0, 30).map((m) => (
            <ListRow key={m.id} leading={<Pin className="h-5 w-5" />} title={saidWords({ body: m.body, what: whatOf(m) }, m.author_id === b.me.id)} subtitle={`${m.author_id === b.me.id ? "You" : shortName(b.users, m.author_id)}, ${shortWhen(m.created_at)}`} onClick={() => onJump(room.id, m.seq)} className="-mx-3" />
          ))}
        </Part>
      )}

      {people.length > 0 && (
        <Part title={`${people.length + 1} people`}>
          {(all ? people : people.slice(0, 12)).map((id) => (
            <ListRow
              key={id}
              leading={<UserAvatar user={b.users[id]} size={36} />}
              title={userName(b.users, id)}
              action={<MenuButton label={`More for ${userName(b.users, id)}`} items={[{ label: "Save as contact", icon: UserPlus, onSelect: () => setSaving({ roomId: theirs.id, personId: id, name: userName(b.users, id) }) }]} />}
              className="-mx-3"
            />
          ))}
          {!all && people.length > 12 && <ListRow title={`And ${people.length - 12} more`} onClick={() => setAll(true)} className="-mx-3" />}
        </Part>
      )}

      <Part title="This chat">
        <ListRow leading={<Pin className="h-5 w-5" />} title={chat.pinned ? "Take it off the top" : "Keep it at the top"} onClick={() => void setPinned(qc, chat, !chat.pinned)} className="-mx-3" />
        {!theirs.group && <ListRow leading={<Users className="h-5 w-5" />} title="Same person as…" subtitle="Their chats in two apps become one" onClick={() => setSame(chat)} className="-mx-3" />}
        {joined && chat.rooms.filter(isOutside).map((r) => <ListRow key={r.id} leading={<Split className="h-5 w-5" />} title={`Take ${appName(b, appOf(r))} apart again`} onClick={() => void splitChat(qc, r.id, "They're two chats again")} className="-mx-3" />)}
        <ListRow
          leading={<X className="h-5 w-5" />}
          title="Hide this chat"
          subtitle="Bring it back from Your chat apps"
          onClick={() => {
            away();
            void setLevel(qc, chat, "hide");
          }}
          className="-mx-3"
        />
      </Part>
      <SaveContact b={b} who={saving} onClose={() => (setSaving(null), void qc.invalidateQueries({ queryKey: reachKey(theirs.id) }))} />
      <SameSheet b={b} chat={same} onClose={() => setSame(null)} />
    </div>
  );
}
