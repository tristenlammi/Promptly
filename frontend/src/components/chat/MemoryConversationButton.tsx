import { useState } from "react";
import { Brain } from "lucide-react";

import { chatApi } from "@/api/chat";
import { IconButton } from "@/components/shared/IconButton";
import { Popover } from "@/components/shared/Popover";
import { ToggleRow } from "@/components/shared/Toggle";
import { useChatStore } from "@/store/chatStore";

interface Props {
  conversationId: string;
  /** Whether auto-capture is currently paused on this conversation. */
  capturePaused: boolean;
  /** Propagate the new paused state up so the parent can update its cache
   *  without a full refetch. */
  onCapturePausedChange: (next: boolean) => void;
}

/**
 * Phase 9 — Memory header control. Two concerns in one small button:
 *
 * 1. **Transparency**: on hover / click shows which personal memories were
 *    injected into the last reply, replacing the noisy in-stream chip.
 * 2. **Per-conversation pause**: a toggle that stops auto-capture for
 *    sensitive conversations without touching the global memory setting.
 *
 * Only mounted when the user's memory mode is "auto" or "manual" and a
 * conversation id exists (new/unsaved chats have no id to PATCH).
 */
export function MemoryConversationButton({
  conversationId,
  capturePaused,
  onCapturePausedChange,
}: Props) {
  const memoriesUsed = useChatStore((s) => s.memoriesUsed);
  const [open, setOpen] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [button, setButton] = useState<HTMLButtonElement | null>(null);

  const togglePause = async () => {
    if (toggling) return;
    setToggling(true);
    try {
      await chatApi.update(conversationId, {
        memory_capture_paused: !capturePaused,
      });
      onCapturePausedChange(!capturePaused);
    } catch {
      // best-effort — don't surface an error toast for a minor control
    } finally {
      setToggling(false);
    }
  };

  const hasActive = memoriesUsed.length > 0;

  return (
    <>
      <IconButton
        ref={setButton}
        label={capturePaused ? "Memory, paused for this chat" : "Memory"}
        icon={Brain}
        active={open || capturePaused}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      />
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} placement="bottom-end" role="dialog" aria-label="Memory" className="w-80 p-2">
        <div className="px-2 pb-2 pt-1.5">
          <p className="text-sm font-semibold">{hasActive ? "What this answer remembered" : "Memory"}</p>
          {hasActive ? (
            <ul className="mt-1.5 space-y-1.5">
              {memoriesUsed.map((item, i) => (
                <li key={`${i}-${item.id}`} className="text-sm leading-snug text-[var(--text-muted)]">
                  {item.content}
                </li>
              ))}
            </ul>
          ) : (
            <p className="ui-small mt-1">What Promptly remembers about you is used when it helps. The last answer needed none of it.</p>
          )}
        </div>
        <ToggleRow
          title="Remember nothing from this chat"
          detail={capturePaused ? "Nothing new is kept, also not if you ask. What it knew already is still used." : "For something private. What it knew already is still used."}
          checked={capturePaused}
          disabled={toggling}
          onChange={() => void togglePause()}
        />
      </Popover>
    </>
  );
}
