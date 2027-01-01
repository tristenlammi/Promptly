import { useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { askApi } from "@/api/ask";
import { chatApi } from "@/api/chat";
import type { ChatMessage, PersistedToolCall } from "@/api/types";
import type { AttachedFile } from "@/components/chat/AttachmentPickerModal";
import { useStreamingChat } from "@/hooks/useStreamingChat";
import { useEditorModel } from "@/lib/editorModel";
import { useChatStore } from "@/store/chatStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import type { AskRef } from "./page";
import { askChat, sayChanged } from "./state";

/** Sent with a file and no words. */
const FILE_ONLY = "Here's a file for this.";

export interface AskQuestion {
  text: string;
  files?: AttachedFile[];
  web?: boolean;
  ref: AskRef | null;
}

const unsent = (m: ChatMessage) => m.id.startsWith("optimistic-");

/** The rows from the server, and after them what it doesn't know of yet. */
export function withOwn(server: ChatMessage[], here: ChatMessage[], id: string, answering: boolean): ChatMessage[] {
  const known = new Set(server.map((m) => m.id));
  return [...server, ...here.filter((m) => !known.has(m.id) && (unsent(m) || (answering && m.conversation_id === id)))];
}

/** Tools that change something in an app, so its open page looks again. */
const CHANGES = new Set([
  "use_item", "change_item", "my_tasks", "save_recipe", "calendar_add_event", "calendar_change_event", "create_note", "add_to_note",
  "tick_note_items", "mail_draft_reply", "mail_write", "mail_send_reply", "home_control", "draft_form",
]);
const changed = (t: { name: string; meta?: Record<string, unknown> | null }) => !!t.meta?.undo || t.meta?.approval === "approved" || CHANGES.has(String(t.meta?.tool ?? t.name));

/**
 * What the panel does behind its box. Mounted once and kept: closing the
 * panel or going to another page doesn't end an answer, and the server goes
 * on with it also when the window is closed.
 *
 * What was typed is on the screen before anything is asked of the server; the
 * conversation is found, or made, after that.
 */
export function useAskEngine(open: boolean) {
  const { sendMessage, editAndResend, reattach, cancel, stop } = useStreamingChat(askChat);
  const { providerId, modelId } = useEditorModel();
  const qc = useQueryClient();
  const [ready, setReady] = useState(false);
  const [next, setNext] = useState<AskQuestion | null>(null);
  // Another window asked at the same moment: ours waits a little, then looks.
  const [held, setHeld] = useState(false);
  // The last thing done with the conversation itself: a question waits for it.
  const settled = useRef<Promise<void>>(Promise.resolve());
  const turn = useRef(0);
  const sending = useRef(false);
  const wire = useRef<BroadcastChannel | null>(null);
  const tell = useCallback(() => wire.current?.postMessage("look"), []);

  const show = useCallback(
    async (id: string | null) => {
      const mine = ++turn.current;
      if (!id) {
        if (!askChat.getState().isStreaming) askChat.setState((s) => ({ activeId: null, messages: s.messages.filter(unsent) }));
        setReady(true);
        return;
      }
      const conv = await chatApi.get(id);
      if (mine !== turn.current) return;
      const s = askChat.getState();
      const answering = s.isStreaming && (s.streamingConversationId === id || s.streamingConversationId === null);
      if (s.isStreaming && !answering) cancel();
      askChat.setState({ activeId: id, messages: withOwn(conv.messages, s.messages, id, answering) });
      setReady(true);
      if (answering || sending.current) return;
      const going = await chatApi.activeStreamInfo(id);
      if (mine === turn.current && going.stream_id && !askChat.getState().isStreaming && !sending.current) void reattach(id, going.stream_id).then(tell);
    },
    [cancel, reattach, tell],
  );

  /** One after the other, and a failure doesn't hold up the next. */
  const queue = useCallback((job: () => Promise<void>) => {
    const run = settled.current.then(job);
    settled.current = run.catch(() => undefined);
    return run;
  }, []);

  /** How it stands on the server: another window or device may have gone on. */
  const look = useCallback(
    () =>
      queue(async () => {
        if (!sending.current) await show(await askApi.now());
      }).catch(() => setReady(true)),
    [queue, show],
  );

  const seen = useRef(0);
  useEffect(() => {
    if (!open) return;
    seen.current = Date.now();
    void look();
    const back = () => {
      if (document.visibilityState !== "visible" || Date.now() - seen.current < 10_000) return;
      seen.current = Date.now();
      void look();
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [open, look]);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const line = new BroadcastChannel("promptly-ask");
    wire.current = line;
    line.onmessage = () => void look();
    return () => {
      wire.current = null;
      line.close();
    };
  }, [look]);

  const send = useCallback(
    async (q: AskQuestion) => {
      const text = q.text.trim() || (q.files?.length ? FILE_ONLY : "");
      if (!text) return;
      if (askChat.getState().isStreaming) {
        // One at a time: it goes as soon as this answer is done.
        setNext(q);
        return;
      }
      const row = `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      sending.current = true;
      const now = askChat.getState();
      now.resetStream();
      now.setStreamError(null, null);
      now.setStreaming(true);
      askChat.setState({ streamingConversationId: now.activeId });
      now.appendMessage({
        id: row,
        conversation_id: now.activeId ?? "",
        role: "user",
        content: text,
        attachments: q.files?.length ? q.files : null,
        looking_at: q.ref,
        created_at: new Date().toISOString(),
      });
      // On the server: other windows can look.
      const off = askChat.subscribe((s) => {
        if (s.messages.some((m) => m.id === row)) return;
        off();
        sending.current = false;
        tell();
      });
      try {
        await settled.current;
        let id = askChat.getState().activeId;
        if (!id) {
          id = await askApi.begin();
          askChat.setState({ activeId: id });
        }
        await sendMessage(
          id,
          {
            content: text,
            provider_id: providerId ?? undefined,
            model_id: modelId ?? undefined,
            web_search_mode: q.web ? "always" : "auto",
            attachment_ids: q.files?.map((f) => f.id) ?? [],
            tools_enabled: true,
            looking_at: q.ref,
          },
          {
            optimisticUserId: row,
            onRefused: (e) => {
              if (!isAxiosError(e) || e.response?.status !== 425) return false;
              askChat.getState().removeMessage(row);
              setHeld(true);
              setNext(q);
              return true;
            },
          },
        );
        tell();
      } catch (e) {
        askChat.setState({ isStreaming: false, streamingConversationId: null });
        askChat.getState().setStreamError(apiErrorMessage(e, "That couldn't be sent. Check your connection and try again."));
      } finally {
        off();
        sending.current = false;
      }
    },
    [sendMessage, providerId, modelId, tell],
  );

  // What was asked while an answer was coming in.
  const busy = askChat((s) => s.isStreaming);
  useEffect(() => {
    if (busy || held || !next) return;
    setNext(null);
    void send(next);
  }, [busy, held, next, send]);
  useEffect(() => {
    if (!held) return;
    const soon = setTimeout(() => void look().finally(() => setHeld(false)), 800);
    return () => clearTimeout(soon);
  }, [held, look]);

  /** The last question again: it failed, or was left without an answer. */
  const again = useCallback(() => {
    const s = askChat.getState();
    const last = [...s.messages].reverse().find((m) => m.role === "user");
    if (!last || s.isStreaming) return;
    s.setStreamError(null, null);
    if (unsent(last)) {
      s.removeMessage(last.id);
      void send({ text: last.content, files: (last.attachments as AttachedFile[] | null) ?? undefined, ref: last.looking_at ?? null });
    } else if (s.activeId) {
      void editAndResend(s.activeId, last.id, { content: last.content, provider_id: providerId ?? undefined, model_id: modelId ?? undefined });
    }
  }, [send, editAndResend, providerId, modelId]);

  const empty = useCallback(() => {
    turn.current++;
    cancel();
    setNext(null);
    const s = askChat.getState();
    s.resetStream();
    s.setStreamError(null, null);
    askChat.setState({ activeId: null, messages: [], streamingConversationId: null });
  }, [cancel]);

  /** A clean sheet at once. The old one is kept under Earlier, and an answer
   *  that was coming in is finished there. */
  const fresh = useCallback(() => {
    empty();
    void queue(askApi.fresh)
      .then(tell)
      .catch((e) => {
        toast.error(apiErrorMessage(e, "Couldn't start fresh just now."));
        void look();
      });
  }, [empty, queue, tell, look]);

  const carryOn = useCallback(
    (id: string) => {
      empty();
      setReady(false);
      void queue(async () => {
        await askApi.carryOn(id);
        await show(id);
      })
        .then(tell)
        .catch((e) => {
          toast.error(apiErrorMessage(e, "That conversation couldn't be opened."));
          void look();
        });
    },
    [empty, queue, show, tell, look],
  );

  /** Open as a page in Ask; gives its address. */
  const toChats = useCallback(async (): Promise<string | null> => {
    const id = askChat.getState().activeId;
    if (!id) return null;
    try {
      const chat = await askApi.toChats(id);
      useChatStore.getState().upsertConversation(chat);
      void qc.invalidateQueries({ queryKey: ["conversations"] });
      empty();
      tell();
      return `/chat/${id}`;
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't open it as a page. Try again."));
      return null;
    }
  }, [empty, qc, tell]);

  // An app that was changed looks again: when the tool is done, when a card
  // got its yes, and when something was undone.
  useEffect(() => {
    const said = new Map<string, string>();
    const how = (t: PersistedToolCall) => `${t.ok}:${String(t.meta?.approval ?? "")}:${String(t.meta?.undone ?? "")}`;
    for (const m of askChat.getState().messages) for (const t of m.tool_calls ?? []) said.set(t.id, how(t));
    const go = (id: string, mark: string, t: { name: string; meta?: Record<string, unknown> | null }, quiet: boolean) => {
      if (said.get(id) === mark) return;
      said.set(id, mark);
      if (quiet || !changed(t)) return;
      sayChanged({ tool: String(t.meta?.tool ?? t.name), item: typeof t.meta?.item === "string" ? t.meta.item : undefined });
      void qc.invalidateQueries({ predicate: (query) => !/^(conversation|available-models|providers)/.test(String(query.queryKey[0])) });
    };
    let of = askChat.getState().activeId;
    return askChat.subscribe((s, was) => {
      if (s.toolInvocations !== was.toolInvocations)
        for (const t of s.toolInvocations) if (t.status === "ok") go(t.id, `true:${String(t.meta?.approval ?? "")}:`, t, false);
      if (s.messages !== was.messages) {
        // Another conversation on screen is no news.
        const quiet = s.activeId !== of;
        of = s.activeId;
        for (const m of s.messages) for (const t of m.tool_calls ?? []) go(t.id, how(t), t, quiet || !said.has(t.id));
      }
    });
  }, [qc]);

  return useMemo(
    () => ({ ready, next, dropNext: () => setNext(null), send, again, stop, fresh, carryOn, toChats }),
    [ready, next, send, again, stop, fresh, carryOn, toChats],
  );
}

export type AskEngine = ReturnType<typeof useAskEngine>;
