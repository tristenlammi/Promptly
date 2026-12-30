import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";

import { roomsApi, type Bootstrap, type RoomUser } from "@/api/rooms";
import { Tick } from "@/components/shared/CheckRow";
import { SearchField } from "@/components/shared/Field";
import { ListRow } from "@/components/shared/ListRow";

import { isOutside } from "../apps/model";
import { chatList, peopleWords, personMatches, type Chat } from "../chats";
import { ChatFace, UserAvatar } from "./ui";

export type Pick = { kind: "chat"; id: string; title: string } | { kind: "person"; id: string; title: string };

/** People you can start a chat with: those you share one with, and by two
 *  letters anybody here. */
export function useRoomPeople(term: string) {
  const asked = term.trim().length >= 2 ? term.trim() : "";
  return useQuery({ queryKey: ["rooms", "people", asked], queryFn: () => roomsApi.people(asked), staleTime: 30_000, placeholderData: (was) => was });
}

/** Where to? Your chats, newest first, then people you have none with.
 *  ``own``: only those of Rooms (what goes there can't go to another app). */
export function PickChats({ b, picked, onPick, without, lead, own }: { b: Bootstrap; picked: Pick[]; onPick: (p: Pick) => void; without?: string; lead?: ReactNode; own?: boolean }) {
  const [q, setQ] = useState("");
  const term = q.trim().toLowerCase();
  const words = term.split(/\s+/).filter(Boolean);
  const people = useRoomPeople(q);
  const chats = useMemo(() => {
    const { pinned, rest, quiet } = chatList(own ? { ...b, dms: b.dms.filter((r) => !isOutside(r)), apps: null } : b);
    return [...pinned, ...rest, ...quiet].filter((c) => c.id !== without && c.room.can_send !== false);
  }, [b, without, own]);
  const shown = chats.filter((c) => words.every((w) => `${c.title} ${c.group ? peopleWords(b, c) : ""}`.toLowerCase().includes(w)));
  // A topic, when it's looked for by its name.
  const topics = words.length ? chats.flatMap((c) => c.topics.filter((t) => words.every((w) => t.name.toLowerCase().includes(w))).map((t) => ({ c, t }))) : [];
  const have = new Set(chats.filter((c) => !c.group).flatMap((c) => c.room.members ?? []));
  const others = (people.data ?? []).filter((u) => u.id !== b.me.id && !have.has(u.id) && personMatches(u, words));
  const on = (kind: Pick["kind"], id: string) => picked.some((p) => p.kind === kind && p.id === id);

  const chat = (c: Chat) => (
    <li key={c.id}>
      <ListRow leading={<ChatFace b={b} chat={c} size={40} />} title={c.title} subtitle={c.group ? peopleWords(b, c) : undefined} trailing={<Tick done={on("chat", c.id)} />} selected={on("chat", c.id)} onClick={() => onPick({ kind: "chat", id: c.id, title: c.title })} />
    </li>
  );
  const person = (u: RoomUser) => (
    <li key={u.id}>
      <ListRow leading={<UserAvatar user={u} size={40} />} title={u.name || u.username} trailing={<Tick done={on("person", u.id)} />} selected={on("person", u.id)} onClick={() => onPick({ kind: "person", id: u.id, title: u.name || u.username })} />
    </li>
  );
  return (
    <div className="flex min-h-0 flex-col gap-2">
      {lead}
      <SearchField value={q} onChange={setQ} label="Search chats and people" placeholder="Search" />
      <ul aria-label="Chats and people" className="-mx-2 max-h-[46dvh] overflow-y-auto">
        {shown.map(chat)}
        {topics.map(({ c, t }) => (
          <li key={t.id}>
            <ListRow leading={<ChatFace b={b} chat={c} size={40} />} title={t.name} subtitle={`A topic of ${c.title}`} trailing={<Tick done={on("chat", t.id)} />} selected={on("chat", t.id)} onClick={() => onPick({ kind: "chat", id: t.id, title: `${c.title}, ${t.name}` })} />
          </li>
        ))}
        {others.map(person)}
        {!shown.length && !topics.length && !others.length && <li className="ui-small px-3 py-6 text-center">{people.isFetching ? "Looking…" : term.length < 2 && term ? "Two letters find anybody here." : "Nobody by that name."}</li>}
      </ul>
    </div>
  );
}

/** The rooms these picks stand for: a person's chat is opened if need be. */
export async function roomsOf(picks: Pick[]): Promise<string[]> {
  const out: string[] = [];
  for (const p of picks) out.push(p.kind === "chat" ? p.id : (await roomsApi.openDm([p.id])).id);
  return out;
}
