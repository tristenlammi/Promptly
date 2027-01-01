import { apiClient } from "./client";
import type { ConversationSummary, PersistedToolCall } from "./types";

/** The Ask panel's own few calls. What is said in it goes through the chat's
 *  (`chatApi`): underneath it is an ordinary chat. */
export interface EarlierAsk {
  id: string;
  title: string | null;
  updated_at: string;
}

export const askApi = {
  /** The conversation that's going on, if there is one. */
  async now(): Promise<string | null> {
    const { data } = await apiClient.get<{ id: string | null }>("/chat/ask");
    return data.id;
  },
  /** The same, made if there is none. Two windows get the same one. */
  async begin(): Promise<string> {
    const { data } = await apiClient.post<{ id: string }>("/chat/ask");
    return data.id;
  },
  async fresh(): Promise<void> {
    await apiClient.post("/chat/ask/fresh");
  },
  async earlier(): Promise<EarlierAsk[]> {
    const { data } = await apiClient.get<EarlierAsk[]>("/chat/ask/earlier");
    return data;
  },
  async carryOn(id: string): Promise<void> {
    await apiClient.post(`/chat/ask/${id}/carry-on`);
  },
  /** Open as a page in Ask: from here on a chat like any other. */
  async toChats(id: string): Promise<ConversationSummary> {
    const { data } = await apiClient.post<ConversationSummary>(`/chat/ask/${id}/to-chats`);
    return data;
  },
  /** Take back everything one reply changed. */
  async undo(messageId: string): Promise<PersistedToolCall[]> {
    const { data } = await apiClient.post<{ tool_calls: PersistedToolCall[] }>(`/chat/messages/${messageId}/undo`);
    return data.tool_calls;
  },
};
