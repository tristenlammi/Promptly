/**
 * "Waiting for you": the people who wrote last, by email, in Rooms and in
 * chats of other apps (``backend/app/rooms/waiting.py`` says who). At most
 * three, the longest first: who and since when, never what they wrote. A press
 * opens the chat with the box ready; they leave as soon as you answer.
 */
import { useQueryClient } from "@tanstack/react-query";
import { Check, Reply } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { waitingApi, type TodayData, type WaitingPerson } from "@/api/today";
import type { BoardTile, Room } from "@/components/board/Board";
import { listRows } from "@/components/board/layout";
import { IconButton } from "@/components/shared/IconButton";
import { Mark } from "@/components/shared/Mark";
import { Tile } from "@/components/shared/Tile";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { BELL_KEY } from "@/hooks/useBell";
import { Sheet } from "@/items/ui";
import { AppMark } from "@/rooms/apps/marks";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { hhmm } from "./parts";

const MOST = 3;
const ROW = 50;
const MORE = 26;
export const WAITING_MARK = <Mark icon={Reply} colour="#5B6472" size={22} />;

/** "since yesterday", "since Monday", "since 15:56". */
export function since(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return `since ${hhmm(`${at.getHours()}:${at.getMinutes()}`)}`;
  if (days === 1) return "since yesterday";
  return `since ${at.toLocaleDateString([], days < 7 ? { weekday: "long" } : { day: "numeric", month: "short" })}`;
}

/** How many go in a tile of this size: three at most. */
export function waitingIn(room: Pick<Room, "h" | "set">, all: number): number {
  const most = Math.min(MOST, all);
  if (!room.set) return most;
  const space = 84 * room.h - 78;
  return Math.max(1, Math.min(most, Math.floor((space - (all > most ? MORE : 0)) / ROW)));
}

export function waitingTile(data: TodayData): Omit<BoardTile, "key" | "label"> | undefined {
  const w = data.sections.waiting;
  if (!w?.people.length) return undefined;
  const n = w.people.length;
  return { w: 1, h: listRows(Math.min(MOST, n), ROW, n > MOST ? MORE : 0), full: true, body: (room) => <WaitingTile people={w.people} room={room} /> };
}

/** What the tile names needn't be said again under "Needs you"… */
export const namedIn = (data: TodayData): Set<string> => new Set((data.sections.waiting?.people ?? []).map((p) => p.key));

/** …nor counted again under Rooms, which keeps the groups and what just came. */
export function withoutNamed(data: TodayData, named: Set<string>): TodayData {
  const r = data.sections.rooms;
  const left = r?.rooms.filter((x) => !named.has(`room:${x.id}`)) ?? [];
  if (!r || left.length === r.rooms.length) return data;
  const total = r.total - r.rooms.filter((x) => !left.includes(x)).reduce((n, x) => n + x.unread, 0);
  return { ...data, sections: { ...data.sections, rooms: left.length ? { ...r, rooms: left, total } : undefined } };
}

function WaitingTile({ people, room }: { people: WaitingPerson[]; room: Room }) {
  const qc = useQueryClient();
  const [gone, setGone] = useState<string[]>([]);
  const [all, setAll] = useState(false);
  // The bell too: "Needs you" doesn't ask again about somebody who needs no reply.
  const again = () => Promise.all([qc.invalidateQueries({ queryKey: BELL_KEY }), qc.invalidateQueries({ queryKey: ["today"] })]);
  const back = (key: string) => setGone((g) => g.filter((k) => k !== key));

  const undo = async (p: WaitingPerson, was: unknown[]) => {
    try {
      await waitingApi.undo(p.key, was);
      back(p.key);
      await again();
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't undo that."));
    }
  };
  const noReply = async (p: WaitingPerson) => {
    setGone((g) => [...g, p.key]);
    try {
      const was = await waitingApi.noReply(p.key);
      toast.success(`No reply needed for ${p.name}`, { action: { label: "Undo", onClick: () => void undo(p, was) } });
      await again();
      // Should they write again, they're back.
      back(p.key);
    } catch (err) {
      back(p.key);
      toast.error(apiErrorMessage(err, "That didn't work. Try again."));
    }
  };

  const left = people.filter((p) => !gone.includes(p.key));
  const shown = left.slice(0, waitingIn(room, left.length));
  const more = left.length - shown.length;
  return (
    <Tile mark={WAITING_MARK} title="Waiting for you">
      {!shown.length && <p className="tl-second">Nobody is waiting.</p>}
      <div role="list">
        {shown.map((p) => (
          <Person key={p.key} p={p} onNoReply={() => void noReply(p)} />
        ))}
      </div>
      {more > 0 && (
        <button type="button" className="tl-more self-start hover:text-[var(--text)]" onClick={() => setAll(true)}>
          and {more} more
        </button>
      )}
      {all && (
        <Sheet open onClose={() => setAll(false)} title="Waiting for you" size="sm">
          <div role="list" className="pb-2">
            {left.map((p) => (
              <Person key={p.key} p={p} onNoReply={() => void noReply(p)} />
            ))}
            {!left.length && <p className="tl-second">Nobody is waiting.</p>}
          </div>
        </Sheet>
      )}
    </Tile>
  );
}

function Person({ p, onNoReply }: { p: WaitingPerson; onNoReply: () => void }) {
  return (
    <div role="listitem" className="tl-who">
      <Link to={p.url} state={{ from: "/today" }} className="tl" title={p.app_name}>
        <span className="tl-face">
          <UserAvatar name={p.name} avatarUrl={p.avatar_url} color={p.color ?? "#5B6472"} size={34} title="" />
          <AppMark app={p.app} name={p.app_name} size={16} />
        </span>
        <span className="tl-words">
          <span className="font-medium">{p.name}</span>
          <span className="tl-second">
            {p.where ? `${p.where}, ` : ""}
            {since(p.since)}
          </span>
        </span>
        <span className="sr-only">, {p.app_name}</span>
      </Link>
      <IconButton label={`No reply needed: ${p.name}`} icon={Check} onClick={onNoReply} />
    </div>
  );
}
