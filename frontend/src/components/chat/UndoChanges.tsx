import { Check, Undo2 } from "lucide-react";
import { useContext, useState } from "react";

import { askApi } from "@/api/ask";
import type { PersistedToolCall } from "@/api/types";
import { Button } from "@/components/shared/Button";
import { ChatStoreContext } from "@/store/chatStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

/** Under a reply that changed something in an app: one Undo for all of it.
 *  Tools say in ``meta.undo`` that they can be taken back (backend
 *  ``chat/undo.py``); what can't (a message that was sent) has none. */
export function UndoChanges({ messageId, toolCalls }: { messageId: string; toolCalls: PersistedToolCall[] }) {
  const chat = useContext(ChatStoreContext);
  const [busy, setBusy] = useState(false);
  const can = toolCalls.filter((t) => t.meta?.undo);
  if (!can.length) return null;
  if (can.every((t) => t.meta?.undone))
    return (
      <p className="mt-1.5 flex items-center gap-1.5 text-xs text-[var(--text-muted)]" role="status">
        <Check className="h-3.5 w-3.5" aria-hidden /> Undone
      </p>
    );
  const undo = async () => {
    setBusy(true);
    try {
      const tool_calls = await askApi.undo(messageId);
      const s = chat.getState();
      s.setMessages(s.messages.map((m) => (m.id === messageId ? { ...m, tool_calls } : m)));
    } catch (e) {
      toast.error(apiErrorMessage(e, "That couldn't be undone. You can still go back to an earlier version in the app."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" loading={busy} onClick={() => void undo()} className="mt-2">
      <Undo2 className="h-3.5 w-3.5" aria-hidden /> Undo
    </Button>
  );
}
