/** How loud a chat of another app is: the bell or the moon in its head. */
import { useQueryClient } from "@tanstack/react-query";
import { Bell, EyeOff, Moon } from "lucide-react";
import { useRef, useState } from "react";

import type { ChatMode } from "@/api/roomApps";
import { IconButton } from "@/components/shared/IconButton";
import { Menu, MenuButton, type MenuItem } from "@/components/shared/Menu";

import type { Chat } from "../chats";
import { setLevel } from "./actions";

const LEVELS: { mode: ChatMode; icon: typeof Bell; name: string; words: string }[] = [
  { mode: "show", icon: Bell, name: "Show", words: "Alerts and an orange number" },
  { mode: "quiet", icon: Moon, name: "Quiet", words: "Kept in Quiet, no alerts" },
  { mode: "hide", icon: EyeOff, name: "Hide", words: "Bring it back from Your chat apps" },
];

export function LevelButton({ chat, onHidden, className, words }: { chat: Chat; onHidden: () => void; className?: string; words?: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const Icon = LEVELS.find((l) => l.mode === chat.level)!.icon;
  // Muted in the other app: here it says nothing either, until you want it to.
  const hushed = chat.level === "show" && chat.rooms.some((r) => r.muted);
  const items: MenuItem[] = LEVELS.map((l) => ({
    id: l.mode,
    text: l.name,
    icon: l.icon,
    label: (
      <span className="block py-1 leading-tight">
        {l.name}
        <small className="block whitespace-normal text-[13px] text-[var(--text-muted)]">{hushed && l.mode === "show" ? "No alerts, because you muted it there. Press to hear it here" : l.words}</small>
      </span>
    ),
    checked: chat.level === l.mode,
    onSelect: () => {
      if (l.mode === chat.level && !hushed) return;
      if (l.mode === "hide") onHidden();
      void setLevel(qc, chat, l.mode);
    },
  }));
  if (!words) {
    return (
      <>
        <IconButton ref={btn} label="How loud this chat is" icon={Icon} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} />
        <Menu open={open} onClose={() => setOpen(false)} anchor={btn.current} items={items} label="How loud this chat is" placement="bottom-end" className="w-[272px]" />
      </>
    );
  }
  return (
    <MenuButton label="How loud this chat is" items={items} className={className} placement="bottom-start" menuClassName="w-[272px]">
      <Icon aria-hidden />
      <span>{chat.level === "show" ? (hushed ? "No alerts" : "Alerts") : chat.level === "quiet" ? "Quiet" : "Hidden"}</span>
    </MenuButton>
  );
}
