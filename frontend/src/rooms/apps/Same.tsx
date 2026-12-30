/** One person, one chat: Promptly proposes, you say so. And by hand, from a
 *  chat's own menu. Never by itself, and taken apart again at any time. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { roomAppsApi, type SamePerson } from "@/api/roomApps";
import type { Bootstrap } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { SearchField } from "@/components/shared/Field";
import { ListRow } from "@/components/shared/ListRow";
import { toast } from "@/store/toastStore";

import { allChats, dmChat, type Chat } from "../chats";
import { ChatFace } from "../components/ui";
import { SAME_KEY } from "../live";
import { joinChats } from "./actions";
import { appMode, appName, appOf, several } from "./model";

const FIRST = (name: string) => name.split(/\s+/)[0];

function asked(why: SamePerson["why"], name: string): string {
  if (why === "name") return `Same name. Is this the same ${FIRST(name)}?`;
  return `The same ${why === "number" ? "number" : why === "email" ? "email address" : "profile"}. One chat for ${FIRST(name)}?`;
}

/** At most one at a time, under the apps' marks. */
export function SameCard({ b }: { b: Bootstrap }) {
  const qc = useQueryClient();
  const on = several(b);
  const { data } = useQuery({ queryKey: SAME_KEY, queryFn: roomAppsApi.suggestions, enabled: on, staleTime: 5 * 60_000, retry: false });
  const [gone, setGone] = useState<string[]>([]);
  const next = data?.find((s) => !gone.includes(s.rooms.join()) && s.rooms.every((id) => b.dms.some((r) => r.id === id && appMode(b, appOf(r)) !== "hide")));
  if (!on || !next) return null;
  const rooms = next.rooms.map((id) => b.dms.find((r) => r.id === id)!);
  const done = () => setGone((g) => [...g, next.rooms.join()]);
  const no = async () => {
    done();
    try {
      await roomAppsApi.notSame(next.rooms);
    } catch {
      toast.error("That didn't work. Try again.");
    }
  };
  return (
    <section className="rm-same" aria-label="Maybe one person">
      <span className="rm-same-faces">
        {rooms.map((r) => (
          <ChatFace key={r.id} b={b} chat={dmChat(b, r, true)} size={34} />
        ))}
      </span>
      <p>
        <b>{asked(next.why, next.name)}</b>
        <small>{rooms.map((r) => appName(b, appOf(r))).join(" and ")}</small>
      </p>
      <span className="rm-same-do">
        <Button size="sm" onClick={() => void joinChats(qc, [...next.rooms], next.name).then((ok) => ok && done())}>
          Yes, one chat
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void no()}>
          No
        </Button>
      </span>
    </section>
  );
}

/** "Same person as…": your chats with one person at another app. */
export function SameSheet({ b, chat, onClose, onJoined }: { b: Bootstrap; chat: Chat | null; onClose: () => void; onJoined?: () => void }) {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const words = q.trim().toLowerCase();
  const others = useMemo(() => {
    if (!chat) return [];
    const mine = new Set(chat.apps);
    const all = allChats(b).filter((c) => !c.group && !c.last?.group && (c.room.members?.length ?? 0) === 2 && c.key !== chat.key && !c.apps.some((a) => mine.has(a)));
    const near = FIRST(chat.title).toLowerCase();
    return all.sort((x, y) => Number(!x.title.toLowerCase().includes(near)) - Number(!y.title.toLowerCase().includes(near)));
  }, [b, chat]);
  const shown = others.filter((c) => c.title.toLowerCase().includes(words));
  return (
    <Dialog open={!!chat} onClose={onClose} title={`Who else is ${chat?.title ?? "this"}?`} description="Their chats become one. You can take them apart again." size="sm">
      <div className="flex flex-col gap-2 pb-2">
        {others.length > 7 && <SearchField value={q} onChange={setQ} label="Search people" placeholder="Search" />}
        <ul className="-mx-2 max-h-[46dvh] overflow-y-auto" aria-label="People in your other apps">
          {shown.map((c) => (
            <li key={c.key}>
              <ListRow
                leading={<ChatFace b={b} chat={c} size={40} />}
                title={c.title}
                subtitle={c.apps.map((a) => appName(b, a)).join(" and ")}
                onClick={() =>
                  void joinChats(qc, [...chat!.rooms, ...c.rooms].map((r) => r.id), chat!.title).then((ok) => {
                    if (!ok) return;
                    setQ("");
                    onJoined?.();
                    onClose();
                  })
                }
              />
            </li>
          ))}
          {!shown.length && <li className="ui-small px-3 py-6 text-center">Nobody in another app.</li>}
        </ul>
      </div>
    </Dialog>
  );
}
