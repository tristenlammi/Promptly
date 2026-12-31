/** What you can do with a group's topics and voice rooms: make one, go into
 *  one, and for who looks after the group rename, move and remove it. */
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Pencil, SlidersHorizontal, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useMatch, useNavigate } from "react-router-dom";

import { roomsApi, type Bootstrap, type Room, type Space } from "@/api/rooms";
import type { MenuItem } from "@/components/shared/Menu";
import { promptText } from "@/components/shared/PromptDialog";
import { joinVoice } from "@/rtc/ui/uiStore";
import { useVoiceStore } from "@/rtc/voice/store";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { BOOTSTRAP_KEY, patchRoom, removeRoom, upsertRoom } from "./cache";
import { isManager, type Chat } from "./chats";
import { newTopic, newVoiceRoom } from "./components/Info";
import { VoiceRoomSettings } from "./components/VoiceRoomSettings";
import { movePlace } from "./places";

/** Why you can't go into it now, or null. The server says no as well. */
export function shutWords(room: Room, inside: number, manager: boolean): string | null {
  if (manager) return null;
  if (room.voice?.join_role === "admin") return "Only the people who look after the group can go in.";
  const limit = room.voice?.user_limit ?? 0;
  return limit > 0 && inside >= limit ? `${room.name} is full. Try again when somebody leaves.` : null;
}

/** Into a voice room, unless you're in it already. */
export function goIn(room: Room, manager: boolean): void {
  const s = useVoiceStore.getState();
  if ((s.roomId === room.id && s.status !== "idle" && s.status !== "lost") || s.joiningRoomId === room.id) return;
  if (shutWords(room, s.channels[room.id]?.length ?? 0, manager)) return;
  void joinVoice(room.id);
}

const refresh = (qc: QueryClient) => qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });

/** Make a topic or a voice room, and open it. */
export function useMakePlace(group: Space | null): { topic: () => void; voice: () => void } {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const make = async (ask: (g: Space) => Promise<Room | null>) => {
    const room = group && (await ask(group));
    if (!room) return;
    if (!upsertRoom(qc, room)) await refresh(qc);
    // Beside the one you were in, not a step further.
    navigate(`/rooms/r/${room.id}`, { replace: !window.location.pathname.startsWith("/rooms/g/") });
  };
  return { topic: () => void make(newTopic), voice: () => void make(newVoiceRoom) };
}

/** The menu of a place, and the dialog it opens. */
export function usePlaceMenu(b: Bootstrap, chat: Chat): { items: (room: Room) => MenuItem[]; shown: ReactNode } {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const openId = useMatch("/rooms/r/:roomId")?.params.roomId ?? null;
  const [setting, setSetting] = useState<string | null>(null);
  const may = isManager(chat);

  const rename = async (room: Room) => {
    const name = await promptText({ title: `Rename ${room.name}`, label: "Name", initialValue: room.name, maxLength: 80, confirmLabel: "Rename" });
    if (!name || name === room.name) return;
    try {
      const got = await roomsApi.updateRoom(room.id, { name });
      patchRoom(qc, room.id, (r) => ({ ...r, name: got?.name ?? name }));
    } catch (err) {
      toast.error(apiErrorMessage(err, "The name couldn't be changed. Try again."));
    }
  };

  const move = async (room: Room, step: -1 | 1) => {
    const moves = movePlace(room.kind === "voice" ? chat.voice : chat.topics, room.id, step);
    for (const m of moves) patchRoom(qc, m.id, (r) => ({ ...r, position: m.position }));
    try {
      for (const m of moves) await roomsApi.updateRoom(m.id, { position: m.position });
    } catch (err) {
      toast.error(apiErrorMessage(err, "The order couldn't be kept. Try again."));
      await refresh(qc);
    }
  };

  const remove = async (room: Room) => {
    try {
      await roomsApi.deleteRoom(room.id);
      if (openId === room.id) navigate(`/rooms/r/${chat.id}`, { replace: true });
      removeRoom(qc, room.id);
      await refresh(qc);
      toast.success(`${room.name} is removed`, {
        duration: 30_000,
        action: {
          label: "Undo",
          onClick: () =>
            void roomsApi.restoreRoom(room.id).then(
              () => refresh(qc),
              (err) => toast.error(apiErrorMessage(err, "It's too late to bring it back.")),
            ),
        },
      });
    } catch (err) {
      toast.error(apiErrorMessage(err, "That didn't work. Try again."));
    }
  };

  const items = (room: Room): MenuItem[] => {
    if (!may || room.id === chat.id) return [];
    const same = room.kind === "voice" ? chat.voice : chat.topics;
    const at = same.findIndex((r) => r.id === room.id);
    return [
      { label: "Rename", icon: Pencil, onSelect: () => void rename(room) },
      at > 0 && { label: "Move up", icon: ArrowUp, onSelect: () => void move(room, -1) },
      at < same.length - 1 && { label: "Move down", icon: ArrowDown, onSelect: () => void move(room, 1) },
      room.kind === "voice" && { label: "Who and how", icon: SlidersHorizontal, onSelect: () => setSetting(room.id) },
      { type: "divider" },
      { label: "Remove for everyone", icon: Trash2, danger: true, onSelect: () => void remove(room) },
    ];
  };

  const room = chat.voice.find((r) => r.id === setting) ?? null;
  return { items, shown: <VoiceRoomSettings b={b} room={room} onClose={() => setSetting(null)} /> };
}
