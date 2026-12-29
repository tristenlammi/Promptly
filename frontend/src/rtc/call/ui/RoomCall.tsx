/**
 * Calls in a chat's own screen (Rooms): the phone and camera at its top, and
 * the bar while a call is on that you're not in here. Ringing one person
 * rings them; a call in a group just starts, and whoever wants comes in.
 */
import { Phone, PhoneCall, Video } from "lucide-react";

import type { Bootstrap, Room } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { useAuthStore } from "@/store/authStore";

import { hasAndroidCallsApp } from "../../voice/androidApp";
import { calls } from "../actions";
import { inCallHere, useCallStore } from "../store";
import { callName } from "../words";

/** Calls are possible in this chat (one person's, or a group's main chat). */
export function canCallIn(b: Bootstrap, room: Room | undefined | null): boolean {
  if (!room || room.kind === "voice" || b.voice_available !== true) return false;
  return !room.space_id || b.spaces.some((s) => s.id === room.space_id && (s.main_room_id === room.id || s.rooms.length === 1));
}

function useRoomCall(roomId: string) {
  return useCallStore((s) => Object.values(s.live).find((c) => c.room_id === roomId && c.live) ?? null);
}

export function CallHeaderButtons({ b, room, title }: { b: Bootstrap; room: Room; title: string }) {
  const here = useCallStore((s) => (inCallHere(s) ? s.roomId : null));
  const live = useRoomCall(room.id);
  if (!canCallIn(b, room) || room.blocked || room.can_send === false) return null;
  if (here === room.id) return <IconButton label="Back to the call" icon={PhoneCall} active onClick={() => calls.expand()} />;
  const on = !!live && live.in_call.length > 0;
  const group = !!room.space_id;
  return (
    <>
      <IconButton data-testid="room-call-audio" label={on ? "Join the call" : group ? `Start a call in ${title}` : `Call ${title}`} icon={Phone} onClick={() => void calls.start(room.id, "audio")} />
      <IconButton data-testid="room-call-video" label={on ? "Join the call with video" : group ? `Start a video call in ${title}` : `Video call ${title}`} icon={Video} onClick={() => void calls.start(room.id, "video")} />
    </>
  );
}

export function CallInProgressBar({ b, room, title }: { b: Bootstrap; room: Room; title: string }) {
  const call = useRoomCall(room.id);
  const here = useCallStore((s) => inCallHere(s) && s.callId === call?.id);
  const self = useAuthStore((s) => s.user?.id);
  // Ringing you: the incoming call says it all.
  const ringingMe = useCallStore((s) => !!call && !!s.incoming[call.id]);
  if (!call || here || ringingMe || !canCallIn(b, room) || call.in_call.length === 0) return null;
  const elsewhere = !!self && call.in_call.includes(self);
  // This phone's Promptly app has the call (answered on its ring): show the video here.
  const inApp = elsewhere && hasAndroidCallsApp() && call.participants.some((p) => p.user_id === self && p.in_call && p.device === "android");
  const names = call.in_call.filter((id) => id !== self).map((id) => callName(b.users[id], true));
  const kind = call.media === "video" ? "a video call" : "a call";
  const who = !names.length ? "Somebody is" : names.length > 3 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more are` : `${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} are` : `${names[0]} is`}`;
  return (
    <div role="status" className="rm-strip" data-testid="call-in-progress">
      <PhoneCall className="rm-on-call" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{inApp ? "You're in this call in the Promptly app" : elsewhere ? "You're in this call on another device" : `${who} in ${kind}`}</span>
      <Button data-testid="call-join" size="sm" variant={elsewhere ? "secondary" : "primary"} aria-label={inApp ? "Show the call" : elsewhere ? "Bring the call here" : `Join the call in ${title}`} onClick={() => void (inApp ? calls.watch(call.id) : calls.answer(call.id, { video: false, roomId: room.id, media: call.media }))}>
          {inApp ? "Show it" : elsewhere ? "Bring it here" : "Join"}
        </Button>
    </div>
  );
}
