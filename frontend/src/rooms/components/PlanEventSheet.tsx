import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";

import type { CalUser } from "@/api/calendar";
import type { RoomUser } from "@/api/rooms";
import { EventEditor, type EditorTarget } from "@/calendar/components/EventEditor";
import { useBootstrap } from "@/calendar/data";
import { combine, parseYmd } from "@/calendar/dates";
import { toast } from "@/store/toastStore";

interface Props {
  open: boolean;
  onClose: () => void;
  onSaved?: (eventId: string) => void;
  /** ``name`` as people read it: the group's, or who the chat is with. */
  room: { id: string; name: string };
  members: RoomUser[];
  meId: string;
  /** What was filled in already. */
  start: { title: string; day: string; time: string; where: string };
}

/**
 * "More choices" for a plan: the Calendar's own editor, for this chat.
 * Everybody in it is invited and the plan's card is posted here (the server
 * does both on create). Only there while it's open, so a chat doesn't fetch
 * the calendar for nothing.
 */
export function PlanEventSheet(props: Props) {
  return props.open ? <PlanEvent {...props} /> : null;
}

function PlanEvent({ onClose, onSaved, room, members, meId, start: from }: Props) {
  const qc = useQueryClient();
  const boot = useBootstrap();

  useEffect(() => {
    if (!boot.isError) return;
    toast.error("The calendar couldn't be opened. Try again.");
    onClose();
  }, [boot.isError, onClose]);

  const target = useMemo<EditorTarget>(() => {
    const allDay = !from.time;
    const start = allDay ? parseYmd(from.day) : combine(from.day, from.time);
    // Rooms' and Calendar's people are the same shape.
    const guests: CalUser[] = members.filter((u) => u.id !== meId).map((u) => ({ id: u.id, username: u.username, avatar_url: u.avatar_url, color: u.color }));
    return { mode: "new", start, allDay, prefill: { room, guests, ...(from.title ? { title: from.title } : {}), ...(from.where ? { location: from.where } : {}) } };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fixed when it opens
  }, []);

  if (!boot.data) return null;
  return (
    <EventEditor
      target={target}
      b={boot.data}
      onClose={onClose}
      onSaved={(ev) => {
        void qc.invalidateQueries({ queryKey: ["calendar", "room-upcoming", room.id] });
        if (ev) onSaved?.(ev.event_id);
        onClose();
      }}
    />
  );
}
