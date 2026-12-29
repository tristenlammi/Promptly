import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Lock, Users } from "lucide-react";

import { chatApi } from "@/api/chat";
import type { ConversationDetail } from "@/api/types";
import { confirm } from "@/components/shared/ConfirmDialog";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { Button } from "@/components/shared/Button";

/**
 * Creator-only toggle for a workspace chat's visibility. "Private" keeps the
 * chat to its creator; "Shared" lets every workspace member read it (sending
 * stays creator-only — the backend send path is owner-only). Flipping it
 * refreshes the workspace tree so the chat appears/disappears for others.
 */
export function ChatVisibilityToggle({
  conversationId,
  visibility,
  compact,
}: {
  conversationId: string;
  visibility: "private" | "workspace";
  compact?: boolean;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const shared = visibility === "workspace";

  const toggle = async () => {
    if (busy) return;
    const next = shared ? "private" : "workspace";
    // Sharing exposes the chat to the whole workspace — confirm first so it's
    // never an accidental one-click reveal. Un-sharing needs no gate.
    if (next === "workspace") {
      const ok = await confirm({
        title: "Share this chat with the workspace?",
        message: (
          <>
            Everyone in this workspace will be able to{" "}
            <strong>open and read</strong> this chat, from its beginning.
            Only you can write in it.
            <br />
            <br />
            You can switch it back to private at any time.
          </>
        ),
        confirmLabel: "Share with workspace",
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      await chatApi.update(conversationId, { visibility: next });
      qc.setQueryData<ConversationDetail>(
        ["conversation", conversationId],
        (old) => (old ? { ...old, visibility: next } : old)
      );
      // The chat now shows / hides for other members in the rail.
      void qc.invalidateQueries({ queryKey: ["workspaces", "tree"] });
      toast.success(
        next === "workspace"
          ? "Shared with the workspace (members can read it)"
          : "Chat is private to you again"
      );
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't change the chat's visibility."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button size="sm" variant="ghost" onClick={() => void toggle()} loading={busy} aria-pressed={shared} aria-label={shared ? "Shared with the workspace" : "Private"} title={shared ? "Everyone in the workspace can read it. Press to keep it to yourself" : "Only you can read it. Press to share it with the workspace"} leftIcon={shared ? <Users className="h-4 w-4" /> : <Lock className="h-4 w-4" />}>
      {!compact && (shared ? "Shared" : "Private")}
    </Button>
  );
}
