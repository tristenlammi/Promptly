import { useQueryClient } from "@tanstack/react-query";
import { Archive, Download, Folder, FolderMinus, LayoutGrid, Pin, PinOff } from "lucide-react";
import { useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useNavigate } from "react-router-dom";

import { chatApi } from "@/api/chat";
import { apiErrorMessage } from "@/utils/apiError";
import type { ConversationSummary } from "@/api/types";
import { Menu, type MenuItem } from "@/components/shared/Menu";
import type { PopoverAnchor } from "@/components/shared/Popover";
import { useChatFoldersQuery } from "@/hooks/useChatFolders";
import { hideConversationFromHistory, useArchiveConversation, useUpdateConversation } from "@/hooks/useConversations";
import { useWorkspaces } from "@/hooks/useWorkspaces";
import { toast } from "@/store/toastStore";

type View = "main" | "folder" | "workspace" | "save";

async function save(id: string, format: "markdown" | "json" | "pdf") {
  try {
    const { blob, filename } = await chatApi.exportConversation(id, format);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Safari drops the download when the address goes away at once.
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  } catch (e) {
    toast.error(apiErrorMessage(e, "Couldn't save this chat. Try again."));
  }
}

/** What you can do with a chat: one menu for the whole list, by right-click,
 *  a long press or a row's own button. */
export function useChatMenu(activeId: string | undefined) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const update = useUpdateConversation();
  const archive = useArchiveConversation();
  const { data: folders } = useChatFoldersQuery();
  const [state, set] = useState<{ chat: ConversationSummary; anchor: PopoverAnchor; view: View; open: boolean; lift?: boolean } | null>(null);
  const { data: workspaces } = useWorkspaces({ archived: false });
  const chat = state?.chat;

  /** ``held``: the row under the finger, which then comes forward. */
  const open = (from: ReactMouseEvent | HTMLElement, c: ConversationSummary, held = false) => {
    if ("preventDefault" in from) {
      from.preventDefault();
      // Android says "right-click" for a finger that stays down.
      if ((from.nativeEvent as PointerEvent).pointerType === "touch") return open(from.currentTarget as HTMLElement, c, true);
    }
    const anchor = from instanceof HTMLElement ? from : { x: from.clientX, y: from.clientY };
    set({ chat: c, anchor, view: "main", open: true, lift: held });
  };
  const close = () => set((s) => (s ? { ...s, open: false } : s));
  /** The next menu, in the same place. */
  const turn = (view: View) => () => set((s) => (s ? { ...s, view, open: true } : s));

  const pin = (c: ConversationSummary) => update.mutate({ id: c.id, payload: { pinned: !c.pinned } });
  const putAway = (c: ConversationSummary) => {
    const gone = () => {
      if (activeId === c.id) navigate("/chat");
    };
    archive.mutate(c.id, {
      onSuccess: gone,
      onError: async (err) => {
        // One we can see but that isn't ours: only out of our own list.
        const status = (err as { response?: { status?: number } })?.response?.status;
        if (status !== 404 && status !== 403) return;
        try {
          await hideConversationFromHistory(c.id);
          gone();
        } catch {
          /* it stays in the list */
        }
      },
    });
  };
  const move = async (payload: { folder_id: string | null } | { workspace_id: string | null }) => {
    if (!chat) return;
    try {
      await update.mutateAsync({ id: chat.id, payload });
      void qc.invalidateQueries({ queryKey: ["folder_id" in payload ? "chat-folders" : "workspaces"] });
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't move this chat. Try again."));
    }
  };

  let items: MenuItem[] = [];
  if (chat && state.view === "main")
    items = [
      { label: chat.pinned ? "Unpin" : "Pin", icon: chat.pinned ? PinOff : Pin, onSelect: () => pin(chat) },
      { label: "Move to a folder", icon: Folder, onSelect: turn("folder"), disabled: !folders?.length },
      { label: "Move to a workspace", icon: LayoutGrid, onSelect: turn("workspace") },
      { label: "Save as a file", icon: Download, onSelect: turn("save") },
      { type: "divider" },
      { label: "Archive", icon: Archive, onSelect: () => putAway(chat) },
    ];
  else if (chat && state.view === "folder")
    items = [
      { type: "label", label: "Move to a folder" },
      ...(folders ?? []).map((f): MenuItem => ({ label: f.name, checked: f.id === chat.folder_id, onSelect: () => void move({ folder_id: f.id }) })),
      { type: "divider" },
      !!chat.folder_id && { label: "Out of its folder", icon: FolderMinus, onSelect: () => void move({ folder_id: null }) },
    ];
  else if (chat && state.view === "workspace")
    items = workspaces?.length
      ? [{ type: "label", label: "Move to a workspace" }, ...workspaces.map((w): MenuItem => ({ label: w.title || "Untitled", checked: w.id === chat.workspace_id, onSelect: () => void move({ workspace_id: w.id }) }))]
      : [{ label: "You have no workspaces yet", disabled: true }];
  else if (chat)
    items = [
      { type: "label", label: "Save as a file" },
      { label: "PDF", onSelect: () => void save(chat.id, "pdf") },
      { label: "Text (Markdown)", onSelect: () => void save(chat.id, "markdown") },
      { label: "Data (JSON)", onSelect: () => void save(chat.id, "json") },
    ];

  const menu = <Menu key={state?.view} open={!!state?.open} onClose={close} anchor={state?.anchor ?? null} items={items} lift={state?.lift} label={chat?.title?.trim() || "Chat"} />;
  return { open, pin, putAway, menu };
}

/** A long press opens the menu; the tap that ends it doesn't open the chat. */
export function useLongPress(run: (held: HTMLElement) => void) {
  const timer = useRef(0);
  const fired = useRef(false);
  const stop = () => window.clearTimeout(timer.current);
  return {
    onTouchStart: (e: React.TouchEvent) => {
      fired.current = false;
      const t = e.touches[0];
      if (!t) return;
      const held = e.currentTarget as HTMLElement;
      stop();
      timer.current = window.setTimeout(() => {
        fired.current = true;
        run(held);
      }, 500);
    },
    onTouchEnd: stop,
    onTouchCancel: stop,
    onTouchMove: stop,
    onClickCapture: (e: React.MouseEvent) => {
      if (!fired.current) return;
      fired.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}
