/** What you can do with a chat, on a right click or a long press: the same in
 *  the list and in what a search finds. */
import { useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff, CheckCheck, ContactRound, Eye, EyeOff, Moon, Pin, PinOff, Split, UserPlus, Users } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";

import { personUserPath } from "@/api/peopleHub";
import type { Bootstrap } from "@/api/rooms";
import { Menu, useContextMenu, type MenuItem } from "@/components/shared/Menu";

import { setLevel, splitChat } from "../apps/actions";
import { appName, isOutside, several } from "../apps/model";
import { SameSheet } from "../apps/Same";
import { SaveContact, type WhoToSave } from "../apps/SaveContact";
import { hideChat, markChatRead, setMuted, setPinned } from "../chatActions";
import type { Chat } from "../chats";

export function useChatMenu(b: Bootstrap): { open: ReturnType<typeof useContextMenu<Chat>>["open"]; /** Goes once beside the rows. */ shown: ReactNode } {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [saving, setSaving] = useState<WhoToSave | null>(null);
  const [same, setSame] = useState<Chat | null>(null);
  const { open, target: c, menuProps } = useContextMenu<Chat>();
  const items = !c ? [] : c.rooms.some(isOutside) ? outsideItems(qc, b, c, setSaving, setSame) : [...chatItems(qc, b, c, navigate), several(b) && !c.group && { label: "Same person as…", icon: Users, onSelect: () => setSame(c) }];
  return {
    open,
    shown: (
      <>
        <Menu {...menuProps} label={c ? `${c.title}: what to do` : undefined} items={items} />
        <SaveContact b={b} who={saving} onClose={() => setSaving(null)} />
        <SameSheet b={b} chat={same} onClose={() => setSame(null)} />
      </>
    ),
  };
}

function chatItems(qc: ReturnType<typeof useQueryClient>, b: Bootstrap, c: Chat, go: (to: string) => void): MenuItem[] {
  const other = c.group ? undefined : (c.room.members ?? []).filter((id) => id !== b.me.id);
  return [
    c.pinned ? { label: "Take down from the top", icon: PinOff, onSelect: () => void setPinned(qc, c, false) } : { label: "Keep at the top", icon: Pin, onSelect: () => void setPinned(qc, c, true) },
    c.muted ? { label: "Unmute", icon: Bell, onSelect: () => void setMuted(qc, c, false) } : { label: "Mute", icon: BellOff, onSelect: () => void setMuted(qc, c, true) },
    (c.unread > 0 || c.quiet > 0) && { label: "Mark as read", icon: CheckCheck, onSelect: () => markChatRead(qc, c) },
    { type: "divider" },
    other?.length === 1 && { label: "Their page", icon: ContactRound, onSelect: () => go(personUserPath(other[0])) },
    { label: "Hide until somebody writes", icon: EyeOff, onSelect: () => void hideChat(qc, c) },
  ];
}

/** The same for a chat of another app (or a person who has one there). */
function outsideItems(qc: ReturnType<typeof useQueryClient>, b: Bootstrap, c: Chat, save: (w: WhoToSave) => void, same: (c: Chat) => void): MenuItem[] {
  const theirs = c.rooms.find(isOutside)!;
  const joined = c.rooms.length > 1;
  return [
    c.pinned ? { label: "Take down from the top", icon: PinOff, onSelect: () => void setPinned(qc, c, false) } : { label: "Keep at the top", icon: Pin, onSelect: () => void setPinned(qc, c, true) },
    c.level === "quiet" ? { label: "Take out of Quiet", icon: Bell, onSelect: () => void setLevel(qc, c, "show") } : { label: "Move to Quiet", icon: Moon, onSelect: () => void setLevel(qc, c, "quiet") },
    (c.unread > 0 || c.quiet > 0) && { label: "Mark as read", icon: CheckCheck, onSelect: () => markChatRead(qc, c) },
    { type: "divider" },
    !theirs.group && { label: "Save as contact", icon: UserPlus, onSelect: () => save({ roomId: theirs.id, personId: theirs.person_id, name: c.title }) },
    !theirs.group && { label: "Same person as…", icon: Users, onSelect: () => same(c) },
    joined && { label: `Take ${appName(b, theirs.app ?? "")} apart again`, icon: Split, onSelect: () => void splitChat(qc, theirs.id, "They're two chats again") },
    { type: "divider" },
    c.level === "hide" ? { label: "Show this chat again", icon: Eye, onSelect: () => void setLevel(qc, c, "show") } : { label: "Hide this chat", icon: EyeOff, onSelect: () => void setLevel(qc, c, "hide") },
  ];
}
