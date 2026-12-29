/**
 * A call's line in the chat (the server's system message with ``meta.call``),
 * in each person's own words: "Call, 12 min", "Missed call from Alice", "No
 * answer". Missed calls are red, like a phone's list.
 */
import { Phone, PhoneMissed, PhoneOff, Video } from "lucide-react";

import type { CallLineMeta } from "@/api/dmCalls";
import type { Message, RoomUser } from "@/api/rooms";

import { calls } from "../actions";
import { callLineWords } from "../words";

export function callMetaOf(m: Pick<Message, "meta">): CallLineMeta | null {
  const c = m.meta?.call as CallLineMeta | undefined;
  return c && typeof c === "object" && typeof c.id === "string" ? c : null;
}

export function CallLine({
  m,
  meta,
  meId,
  users,
  group,
  time,
  canCall,
}: {
  m: Message;
  meta: CallLineMeta;
  meId: string;
  users: Record<string, RoomUser>;
  group: boolean;
  time: string;
  canCall: boolean;
}) {
  const w = callLineWords(meta, meId, users, group);
  const Icon = w.missed ? PhoneMissed : meta.outcome === "cancelled" ? PhoneOff : meta.media === "video" ? Video : Phone;
  return (
    <div data-seq={m.seq} data-id={m.id} className="rm-line" data-missed={w.missed || undefined} data-testid="call-line">
      <Icon aria-hidden />
      <span>
        {w.text} <time>{time}</time>
      </span>
      {w.again && canCall && (
        <button type="button" className="ui-reach" onClick={() => void calls.start(m.room_id, meta.media)}>
          {w.again}
        </button>
      )}
    </div>
  );
}
