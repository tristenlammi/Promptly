import { useLocation, useNavigate, useParams } from "react-router-dom";

import { ChatList } from "@/components/chats/ChatList";
import { useOwnAsk, useOwnBar } from "@/components/frame/dockState";
import { ListDetail } from "@/components/shared/ListDetail";
import { useIsMobile } from "@/hooks/useIsMobile";

import { ChatPage } from "./ChatPage";

/**
 * Chats: the list, and beside it the chat that is open, or a new one. On a
 * phone ``/chat`` is the list, and a new chat has something behind it
 * (``?new=1``, ``?folder=…``, ``?temporary=…``, ``?talk=1``).
 *
 * The chat has its own box to write in: on a phone that takes the bar's place,
 * on a computer the dock leaves its own box out.
 */
export function ChatsPage() {
  const { id } = useParams<{ id?: string }>();
  const { search } = useLocation();
  const navigate = useNavigate();
  const phone = useIsMobile();
  const open = !phone || !!id || search.length > 1;
  useOwnBar(phone && open);
  useOwnAsk(open);
  return (
    <ListDetail
      label="Chats"
      detailLabel={id ? "Chat" : "New chat"}
      open={open}
      onBack={() => navigate("/chat")}
      listWidth="clamp(230px, 22vw, 300px)"
      list={<ChatList activeId={id} />}
      detail={
        <div className="flex h-full min-h-0 flex-col">
          <ChatPage />
        </div>
      }
    />
  );
}
