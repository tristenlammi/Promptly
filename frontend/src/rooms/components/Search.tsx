import { useQuery } from "@tanstack/react-query";
import { FileText, Play } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { roomsApi, type Bootstrap, type MediaItem } from "@/api/rooms";
import { ListRow } from "@/components/shared/ListRow";
import { SkeletonAvatarRows } from "@/components/shared/Skeleton";

import { shortName } from "../cache";
import { chatOf, findChats, personMatches, saidWords, whatOf, type FoundChat } from "../chats";
import { fileSize, plainSnippet, shortWhen } from "../format";
import { useRoomPeople } from "./PickChats";
import { useChatMenu } from "./chatMenu";
import { ChatFace, UserAvatar } from "./ui";

export function useDebounced<T>(value: T, ms = 220): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** The words around what was found, with it marked. */
function Marked({ text, words }: { text: string; words: string[] }): ReactNode {
  const low = text.toLowerCase();
  const at = words.map((w) => low.indexOf(w)).filter((i) => i >= 0);
  const from = at.length ? Math.max(0, Math.min(...at) - 32) : 0;
  const cut = (from > 0 ? "…" : "") + text.slice(from, from + 160);
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return cut.split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
}

/**
 * One search for everything: chats and people as you type, then what was
 * said, polls, plans, photos ("photos from Dad") and files by name. In one
 * chat, or in all of yours. Plain matching in your own chats: nothing of them
 * is kept anywhere to search in.
 */
export function SearchResults({ b, q, roomId = null, onPerson, onChat, onMessage, onPhoto }: { b: Bootstrap; q: string; roomId?: string | null; onPerson: (id: string) => void; onChat: (id: string) => void; onMessage: (roomId: string, seq: number) => void; onPhoto: (p: MediaItem, all: MediaItem[]) => void }) {
  const asked = useDebounced(q.trim());
  const words = useMemo(() => q.trim().toLowerCase().split(/\s+/).filter(Boolean), [q]);
  const found = useQuery({ queryKey: ["rooms", "find", roomId, asked], queryFn: () => roomsApi.find(asked, roomId), enabled: asked.length > 0, staleTime: 15_000, placeholderData: (was) => was });
  const known = useRoomPeople(roomId ? "" : asked);

  const chats = useMemo(() => (roomId ? [] : findChats(b, words)), [b, words, roomId]);
  const withThem = new Set(chats.filter((f) => !f.chat.group && f.chat.rooms.every((r) => !r.group && (r.members?.length ?? 0) < 3)).flatMap((f) => f.chat.rooms.flatMap((r) => r.members ?? [])));
  const people = roomId ? [] : (known.data ?? []).filter((u) => u.id !== b.me.id && !withThem.has(u.id) && personMatches(u, words));
  // What you've put out of sight isn't dug up by a search in all of them.
  const shown = <T extends { room_id: string }>(x: T[]) => (roomId ? x : x.filter((y) => chatOf(b, y.room_id)?.level !== "hide"));
  const r = found.data && { ...found.data, messages: shown(found.data.messages), photos: shown(found.data.photos), files: shown(found.data.files) };
  // Whoever is called that comes before the groups they're in.
  const called = chats.filter((f) => f.by !== "person").slice(0, 8);
  const inIt = chats.filter((f) => f.by === "person").slice(0, 6);
  const menu = useChatMenu(b);
  const chatRow = ({ chat: c, words: under }: FoundChat) => (
    <div key={c.id} onContextMenu={(e) => menu.open(e, c)}>
      <ListRow leading={<ChatFace b={b} chat={c} size={40} />} title={c.title} subtitle={under} onClick={() => onChat(c.id)} />
    </div>
  );
  const nothing = r && !found.isPlaceholderData && asked === q.trim() && !chats.length && !people.length && !r.messages.length && !r.photos.length && !r.files.length;

  return (
    <div className="rm-found">
      <p role="status" className="sr-only">
        {nothing ? "Nothing found" : r ? `${chats.length + people.length + r.messages.length + r.photos.length + r.files.length} found` : ""}
      </p>
      {(chats.length > 0 || people.length > 0) && (
        <Part title="Chats">
          {called.map(chatRow)}
          {people.slice(0, 6).map((u) => (
            <ListRow key={u.id} leading={<UserAvatar user={u} size={40} />} title={u.name || u.username} subtitle="Start a chat" onClick={() => onPerson(u.id)} />
          ))}
          {inIt.map(chatRow)}
        </Part>
      )}
      {!r && asked && <SkeletonAvatarRows count={4} />}
      {r && r.photos.length > 0 && (
        <Part title="Photos">
          <div className="rm-photo-row">
            {r.photos.map((p) => (
              <button key={p.id} type="button" onClick={() => onPhoto(p, r.photos)} aria-label={`${p.mime.startsWith("video/") ? "Video" : "Photo"} from ${p.author_id === b.me.id ? "you" : shortName(b.users, p.author_id)}`}>
                {p.thumb_url ? <img src={p.thumb_url} alt="" loading="lazy" /> : null}
                {p.mime.startsWith("video/") && <Play aria-hidden className="rm-play" />}
              </button>
            ))}
          </div>
        </Part>
      )}
      {r && r.messages.length > 0 && (
        <Part title="Messages">
          {r.messages.map(({ message: m, room_id }) => {
            const chat = chatOf(b, room_id);
            const topic = chat?.topics.find((t) => t.id === room_id)?.name;
            const who = m.kind === "promptly" ? "Promptly" : m.author_id === b.me.id ? "You" : shortName(b.users, m.author_id);
            const where = roomId ? topic : chat?.group ? (topic ? `${chat.title}, ${topic}` : chat.title) : chat?.title;
            const w = whatOf(m);
            return (
              <ListRow
                key={m.id}
                leading={<UserAvatar user={m.author_id ? b.users[m.author_id] : null} size={40} />}
                title={
                  <>
                    {who}
                    {where && who !== where && <span className="font-normal text-[var(--text-muted)]"> in {where}</span>}
                  </>
                }
                subtitle={<Marked text={plainSnippet(m.body, 600) || saidWords({ body: "", what: w })} words={words} />}
                trailing={shortWhen(m.created_at)}
                onClick={() => onMessage(room_id, m.seq)}
              />
            );
          })}
        </Part>
      )}
      {r && r.files.length > 0 && (
        <Part title="Files">
          {r.files.map((f) => (
            <ListRow key={f.id} leading={<FileText className="h-5 w-5" />} title={<Marked text={f.filename} words={words} />} subtitle={`${f.author_id === b.me.id ? "You" : shortName(b.users, f.author_id)}, ${fileSize(f.size)}`} trailing={shortWhen(f.created_at)} onClick={() => onMessage(f.room_id, f.seq)} />
          ))}
        </Part>
      )}
      {nothing && <p className="ui-small px-6 py-10 text-center">Nothing with “{q.trim()}”.</p>}
      {menu.shown}
      {found.isError && <p className="ui-small px-6 py-10 text-center">The search didn't work just now. Try again.</p>}
    </div>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  );
}
