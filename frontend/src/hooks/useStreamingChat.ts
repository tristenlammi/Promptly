import { useCallback, useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import {
  chatApi,
  type EditMessagePayload,
  type RegenerateMessagePayload,
  type SendMessagePayload,
} from "@/api/chat";
import { authHeader } from "@/api/client";
import { memoryApi } from "@/api/memory";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { useChatStore, type ChatStore } from "@/store/chatStore";
import type {
  ChatMessage,
  ContextUsage,
  ConversationDetail,
  ConversationSummary,
  MessageAttachmentSnapshot,
  PersistedToolCall,
  Source,
} from "@/api/types";

/** Land a freshly-persisted message in its conversation's detail cache
 *  (append-if-absent). The visible store list only holds the conversation
 *  on screen, so this is what makes a turn's user message / finished reply
 *  show up instantly when the user browses back to a chat that streamed
 *  while they were elsewhere — without waiting for the invalidation
 *  refetch. */
function appendToConversationCache(
  qc: QueryClient,
  conversationId: string,
  message: ChatMessage
): void {
  qc.setQueryData<ConversationDetail>(
    ["conversation", conversationId],
    (old) =>
      old && !old.messages.some((m) => m.id === message.id)
        ? { ...old, messages: [...old.messages, message] }
        : old
  );
}

/**
 * Parse a ReadableStream<Uint8Array> of SSE data. Yields a decoded string for
 * each complete `data: ...` event. Multi-line events are handled by joining on
 * newlines.
 */
/** Abort the read loop when the server goes silent for this long. The
 *  backend emits an SSE ping comment every ~20s even when the model
 *  produces no tokens, so hitting this means the connection is actually
 *  dead (proxy half-close, phone slept mid-stream, …). Without it a dead
 *  socket left `isStreaming` stuck true forever, freezing chat switching
 *  until a full reload. */
const STREAM_STALL_TIMEOUT_MS = 75_000;

async function* iterateSSE(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal
): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  let buf = "";
  try {
    while (!signal.aborted) {
      let stallTimer: ReturnType<typeof setTimeout> | undefined;
      let result: ReadableStreamReadResult<Uint8Array>;
      try {
        result = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            stallTimer = setTimeout(
              () =>
                reject(
                  new Error(
                    "The connection to the server went quiet — the reply keeps generating in the background and will appear when you reopen this chat."
                  )
                ),
              STREAM_STALL_TIMEOUT_MS
            );
          }),
        ]);
      } finally {
        clearTimeout(stallTimer);
      }
      const { done, value } = result;
      if (done) break;
      buf += decoder.decode(value, { stream: true });

      // SSE events are separated by a blank line.
      let sepIndex: number;
      while ((sepIndex = buf.indexOf("\n\n")) !== -1) {
        const raw = buf.slice(0, sepIndex);
        buf = buf.slice(sepIndex + 2);

        const dataLines: string[] = [];
        for (const line of raw.split("\n")) {
          if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).replace(/^ /, ""));
          }
        }
        if (dataLines.length > 0) {
          yield dataLines.join("\n");
        }
      }
    }
  } finally {
    reader.releaseLock();
    // On a stall-timeout exit the connection is still open server-side —
    // close it so the browser doesn't hold a dead socket. Harmless on the
    // normal paths (already-closed streams reject, which we swallow).
    void stream.cancel().catch(() => {});
  }
}

interface SSEPayload {
  event?: string;
  delta?: string;
  done?: boolean;
  error?: string;
  /** Structured classification for known upstream failure modes
   *  (e.g. ``"openrouter_privacy_blocked"``). Set alongside ``error``
   *  by the backend when the raw message matches a recognised
   *  pattern; the UI uses it to pick a richer error card. */
  error_code?: string;
  /** Short human-readable title for the classified error — used as
   *  the card heading when ``error_code`` is set. */
  error_title?: string;
  /** Optional external URL a user can click through to resolve the
   *  underlying account/config issue. Rendered as a button in the
   *  classified error card. */
  error_help_url?: string;
  /** Seconds to wait before retrying — set on ``rate_limited`` errors
   *  when the provider returned a ``retry-after`` header. Drives the
   *  card's retry countdown. */
  retry_after?: number;
  message_id?: string;
  created_at?: string;
  /** On the ``done`` payload: the authoritative persisted reply text.
   *  Can differ from the accumulated deltas — the backend strips leaked
   *  tool-call markup and may swap in a synthesis-retry answer at the
   *  persistence boundary. Preferred over the local accumulation when
   *  present; absent on older backends (falls back to the deltas). */
  content?: string;
  stream_id?: string;
  // Search citations (attached to the ``tool_finished`` payload of
  // search-category tools and to the final ``done`` payload as the
  // deduped union of every search hit produced this turn).
  sources?: Source[] | null;
  // title_updated event
  title?: string;
  // vision_warning event (non-vision model + image attachment, etc.)
  message?: string;
  // memory_used event — which saved facts were injected this turn, shown
  // in the composer's memory popover. Memory *writes* are deliberately
  // silent: no chip, no tool card, nothing in scrollback.
  facts?: string[];
  ids?: string[];
  previous?: Record<string, { content: string; category?: string | null }>;
  suggested?: number;
  count?: number;
  // tool_started / tool_finished events (Phase A1)
  id?: string;
  name?: string;
  ok?: boolean;
  attachments?: MessageAttachmentSnapshot[] | null;
  meta?: Record<string, unknown> | null;
  // tool_finished extras (Tool Activity Card): wall-clock duration,
  // benign-failure class ("per_turn_cap" / "timeout"), and — on the
  // final ``done`` payload — the persisted per-turn tool log.
  elapsed_ms?: number | null;
  error_kind?: string | null;
  tool_calls?: PersistedToolCall[] | null;
  // tool_progress structured payload (run_agents per-agent state).
  data?: Record<string, unknown> | null;
  // vision_relay_started / vision_relay_finished events. Driven by the
  // chat router when a non-vision chat model receives an image
  // attachment and the admin has configured a vision-capable relay
  // model under Settings, This Promptly, Models, What does what. Each image attached
  // to the triggering turn produces one started/finished pair.
  index?: number;
  filename?: string;
  relay_provider_name?: string;
  relay_model_id?: string;
  caption?: string | null;
  // Assistant performance metrics (attached to the `done` payload).
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  context_usage?: ContextUsage | null;
  ttft_ms?: number | null;
  total_ms?: number | null;
  model_id?: string | null;
  cost_usd?: number | null;
  // ``true`` when the upstream stopped because it hit the output-token
  // ceiling (finish_reason "length") rather than finishing naturally —
  // the reply is cut off mid-thought. Attached to the `done` payload.
  truncated?: boolean;
}

interface SendMessageOptions {
  /** If set, the store already contains an optimistic user message with this
   *  id (added by the caller for instant UI feedback). When the POST returns,
   *  we'll swap the optimistic message for the real persisted one in-place
   *  so React keeps the same DOM node and nothing flickers. */
  optimisticUserId?: string;
  /** The server said no. True: the caller deals with it, no error is shown. */
  onRefused?: (err: unknown) => boolean;
}

interface UseStreamingChatResult {
  sendMessage: (
    conversationId: string,
    payload: SendMessagePayload,
    options?: SendMessageOptions
  ) => Promise<void>;
  /** Edit a previously-sent user message and stream a fresh assistant reply.
   *  Caller is expected to have already truncated any stale assistant rows
   *  from the store before invoking this; the returned user_message will be
   *  swapped in via replaceMessage so React keeps the same DOM node. */
  editAndResend: (
    conversationId: string,
    messageId: string,
    payload: EditMessagePayload
  ) => Promise<void>;
  /** Re-stream an assistant reply (optionally with a different model /
   *  provider). The hook truncates any messages after ``messageId``
   *  server-side and delivers a fresh stream for the replaced turn. */
  regenerate: (
    conversationId: string,
    messageId: string,
    payload?: RegenerateMessagePayload
  ) => Promise<void>;
  /** Resume a truncated assistant reply, appending the continuation onto
   *  the same message so it reads as one answer. */
  continueGenerate: (
    conversationId: string,
    messageId: string,
    payload?: RegenerateMessagePayload
  ) => Promise<void>;
  /** Re-attach to a generation that's still running on the backend (the
   *  user navigated away mid-reply and came back). Replays the buffered
   *  transcript from the start, then tails the live token stream. The
   *  user-message is assumed to already be in the conversation history
   *  (the caller's GET /conversations/<id> populated it). */
  reattach: (conversationId: string, streamId: string) => Promise<void>;
  /** Drop the local reader without touching the server — used when a new
   *  turn takes over the stream slot. The backend keeps generating, which
   *  is deliberate: the takeover cares about this tab's single stream
   *  slot, not about ending the reply. For the Stop button, use
   *  {@link stop}. */
  cancel: () => void;
  /** Stop the reply the user is watching: halt generation server-side and
   *  keep the text produced so far as a real message. */
  stop: () => Promise<void>;
}

/**
 * Hook that drives the chat send + SSE stream lifecycle. All state flows
 * through the chatStore so the UI can subscribe granularly.
 */
/** Events that can follow a reply's ``done``: the chat's new title and
 *  memory saves / proposals. The backend sends ``done`` as soon as the reply
 *  is saved and runs the titler and memory capture afterwards (they used
 *  to hold the composer in "Stop" for seconds), so these are read by the
 *  main loop *and* by the background reader that keeps going after
 *  ``done``. Returns true when it handled the event. */
function handleAfterReplyEvent(
  data: SSEPayload,
  conversationId: string,
  qc: QueryClient
): boolean {
  // Memory changes are never silent (R-019): every save shows with
  // Undo, and a save held back because the turn read outside content
  // (a web page, a connector, a file) is offered for one-click saving.
  if (data.event === "memory_saved" && data.facts?.length) {
    const ids: string[] = (data.ids ?? []).filter(Boolean);
    const facts: string[] = data.facts;
    toast.info(
      facts.length === 1 ? `“${facts[0]}”` : facts.map((f) => `• ${f}`).join("\n"),
      {
        title: facts.length === 1 ? "Saved to memory" : `Saved ${facts.length} things to memory`,
        duration: 10_000,
        action: ids.length
          ? {
              label: "Undo",
              onClick: () => {
                // A fact that was changed goes back to what it said; only a
                // new one is removed.
                const previous = data.previous ?? {};
                void Promise.all([
                  memoryApi.bulkRemove(ids.filter((id) => !previous[id])),
                  ...ids.filter((id) => previous[id]).map((id) => memoryApi.update(id, { content: previous[id].content, category: previous[id].category ?? null })),
                ]).then(() => toast.success("Undone"));
              },
            }
          : undefined,
      }
    );
    return true;
  }
  if (data.event === "memory_learned") {
    // Worked out from earlier chats once they'd gone quiet. Said once, quietly.
    const count = data.count ?? 0;
    const waiting = data.suggested ?? 0;
    const lines = (data.facts ?? []).map((f) => `• ${f}`);
    if (count > 5) lines.push(`…and ${count - 5} more`);
    if (waiting) lines.push(`${waiting} waiting for you to approve`);
    toast.info(lines.join("\n"), {
      title: count ? `Learned ${count} thing${count === 1 ? "" : "s"} from your chats` : "A suggestion for your memory",
      duration: 10_000,
      action: { label: "Review", onClick: () => { window.location.assign("/settings/you/memory"); } },
    });
    return true;
  }
  if (data.event === "memory_proposed" && data.facts?.length) {
    for (const p of data.facts as unknown as { content: string; category?: string | null }[]) {
      toast.info(`“${p.content}”`, {
        title: "Save to memory?",
        duration: 20_000,
        action: {
          label: "Save",
          onClick: () => {
            void memoryApi
              .create(p.content, { category: p.category ?? null })
              .then(() => toast.success("Saved to memory"))
              .catch(() => toast.error("Couldn't save that to memory."));
          },
        },
      });
    }
    return true;
  }
  if (data.event === "memory_removed" && data.facts?.length) {
    // The background pass dropped facts it judged outdated ("I no longer
    // use Vim"). Never silent, and one click puts them back (R-267).
    const facts = data.facts as unknown as { id: string; content: string; category?: string | null }[];
    toast.info(facts.map((f) => `“${f.content}”`).join("\n"), {
      title: facts.length === 1 ? "Removed from memory" : `Removed ${facts.length} things from memory`,
      duration: 12_000,
      action: {
        label: "Undo",
        onClick: () => {
          void Promise.all(facts.map((f) => memoryApi.restore(f.id))).then(() => toast.success("Restored to memory"));
        },
      },
    });
    return true;
  }
  if (data.event === "title_updated" && data.title) {
    // Backend auto-generated the chat title after the first turn —
    // reflect it everywhere the UI reads titles from.
    const nextTitle = data.title;
    const current = useChatStore
      .getState()
      .conversations.find((c) => c.id === conversationId);
    if (current) {
      useChatStore.getState().upsertConversation({
        ...current,
        title: nextTitle,
      });
    }
    qc.setQueryData<ConversationSummary>(
      ["conversation", conversationId],
      (old) => (old ? { ...old, title: nextTitle } : old)
    );
    // Arrives after the send's own list refresh now — refresh again so
    // the sidebar picks the title up.
    qc.invalidateQueries({ queryKey: ["conversations"] });
    return true;
  }
  return false;
}

/** Keep reading a stream after its ``done`` for the late extras. Never
 *  touches streaming state — the turn is already over. Any failure just
 *  ends it: a missed title shows on the next refetch. */
async function readAfterReply(
  sse: AsyncGenerator<string>,
  conversationId: string,
  qc: QueryClient
): Promise<void> {
  try {
    for (;;) {
      const step = await sse.next();
      if (step.done) return;
      let data: SSEPayload;
      try {
        data = JSON.parse(step.value) as SSEPayload;
      } catch {
        continue;
      }
      handleAfterReplyEvent(data, conversationId, qc);
    }
  } catch {
    // Aborted (a new turn took over) or the connection dropped — fine.
  }
}

/** ``chat``: whose messages these are, the chat page's unless said otherwise
 *  (the Ask panel has its own). */
export function useStreamingChat(chat: ChatStore = useChatStore): UseStreamingChatResult {
  const qc = useQueryClient();
  const abortRef = useRef<AbortController | null>(null);
  // Which server-side stream the local reader is attached to. Needed by
  // ``stop`` — aborting the fetch tells the backend nothing, so we have to
  // name the stream we want halted.
  const liveRef = useRef<{ conversationId: string; streamId: string } | null>(
    null
  );

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  useEffect(() => {
    return () => cancel();
  }, [cancel]);

  // Shared SSE drain loop. Called after either the send-message POST or
  // the edit-and-resend POST has returned a stream_id. The store has
  // already been mutated to reflect the user-facing message at this
  // point; this just streams the assistant reply on top.
  const drainStream = useCallback(
    async (
      conversationId: string,
      streamId: string,
      ac: AbortController
    ): Promise<void> => {
      const store = chat.getState();
      liveRef.current = { conversationId, streamId };
      // Tag the stream with its conversation so the UI can scope streaming
      // state to it — switching to a different conversation mid-stream must
      // show *that* conversation, not this streaming one.
      chat.setState({ streamingConversationId: conversationId });

      // ``asks=1``: this page shows a card the reply stops at, and can
      // answer it (``tool_ask`` below), so the server may wait for one.
      const resp = await fetch(`${chatApi.streamUrl(streamId)}?asks=1`, {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          ...authHeader(),
        },
        signal: ac.signal,
      });
      if (!resp.ok || !resp.body) {
        const body = resp.body ? await resp.text() : "";
        throw new Error(
          `Stream failed: ${resp.status} ${resp.statusText}${body ? ` — ${body}` : ""}`
        );
      }

      let finalMessage: ChatMessage | null = null;
      let finalSources: Source[] | null = null;
      let finalAttachments: MessageAttachmentSnapshot[] | null = null;

      // ---- Delta batching ----
      // Writing to the store on *every* token (often many per second)
      // forces a re-render + full markdown re-parse of the growing
      // bubble each time, which locks up the main thread on long
      // replies. Instead we buffer incoming tokens and flush at most
      // once per animation frame (~60fps), so render frequency is
      // decoupled from token frequency. ``flushDelta`` is also called
      // synchronously before we read ``streamingContent`` on ``done``
      // and in the ``finally`` so nothing is left unflushed.
      let pendingDelta = "";
      let rafHandle: number | null = null;
      const flushDelta = () => {
        rafHandle = null;
        if (pendingDelta) {
          chat.getState().appendStreamingDelta(pendingDelta);
          pendingDelta = "";
        }
      };
      const scheduleFlush = () => {
        if (rafHandle == null) {
          rafHandle =
            typeof requestAnimationFrame === "function"
              ? requestAnimationFrame(flushDelta)
              : (setTimeout(flushDelta, 16) as unknown as number);
        }
      };
      const cancelScheduledFlush = () => {
        if (rafHandle != null) {
          if (typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(rafHandle);
          } else {
            clearTimeout(rafHandle);
          }
          rafHandle = null;
        }
      };

      const sse = iterateSSE(resp.body, ac.signal);
      let replyDone = false;
      try {
        for (;;) {
        const step = await sse.next();
        if (step.done) break;
        const raw = step.value;
        let data: SSEPayload;
        try {
          data = JSON.parse(raw) as SSEPayload;
        } catch {
          continue;
        }

        if (data.error && !data.event) {
          // When the backend classified the error we pass structured
          // metadata so the chat error card can render buttons/links
          // instead of the raw provider dump. Unknown errors fall
          // through with ``meta=null`` and render as a plain banner.
          const meta = data.error_code
            ? {
                code: data.error_code,
                title: data.error_title ?? null,
                helpUrl: data.error_help_url ?? null,
                retryAfter: data.retry_after ?? null,
              }
            : null;
          store.setStreamError(data.error, meta);
          continue;
        }

        if (data.event === "vision_warning" && data.message) {
          store.addVisionWarning(data.message);
          continue;
        }
        if (
          data.event === "memory_used" &&
          data.facts &&
          data.facts.length > 0
        ) {
          // Phase 3.2 — in-chat transparency: which memories were injected.
          const items = data.facts.map(
            (content: string, i: number) => ({
              id: data.ids?.[i] ?? "",
              content,
            })
          );
          store.setMemoriesUsed(items);
          continue;
        }
        // Title and memory updates. They usually arrive *after* ``done`` now
        // (the reply no longer waits for them), but older backends and
        // replays send them before it.
        if (handleAfterReplyEvent(data, conversationId, qc)) continue;
        if (data.event === "vision_relay_started" && data.id) {
          store.startVisionRelay({
            id: data.id,
            index: data.index ?? 1,
            filename: data.filename ?? "image",
            relayProviderName: data.relay_provider_name ?? "Vision relay",
            relayModelId: data.relay_model_id ?? "",
          });
          continue;
        }
        if (data.event === "vision_relay_finished" && data.id) {
          store.finishVisionRelay(data.id, {
            ok: !!data.ok,
            caption: data.caption ?? null,
            error: data.error ?? null,
          });
          continue;
        }
        if (data.event === "tool_started" && data.id && data.name) {
          store.startToolInvocation(data.id, data.name);
          continue;
        }
        if (data.event === "tool_progress" && data.id && data.message) {
          store.updateToolProgress(data.id, data.message, data.data ?? null);
          continue;
        }
        if (data.event === "tool_ask" && data.id && data.name && data.meta) {
          store.askToolInvocation(data.id, data.name, data.meta as Record<string, unknown>);
          continue;
        }
        if (data.event === "tool_finished" && data.id) {
          // A tool filed a proposal (workspace write-back, file changes):
          // show its card now rather than on the next poll.
          if ((data.meta as { proposal_id?: string } | undefined)?.proposal_id) {
            void qc.invalidateQueries({ queryKey: ["chat", "proposals", conversationId] });
          }
          store.finishToolInvocation(data.id, {
            ok: !!data.ok,
            error: data.error ?? null,
            errorKind: data.error_kind ?? null,
            elapsedMs: data.elapsed_ms ?? null,
            attachments: data.attachments ?? null,
            meta: data.meta ?? null,
          });
          // Mirror the tool's attachments onto the in-flight bubble so
          // the chip renders next to the streaming text immediately,
          // not just after `done` lands.
          if (data.ok && data.attachments && data.attachments.length > 0) {
            store.appendStreamingAttachments(data.attachments);
          }
          // Phase D2: search tools (``web_search``, ``fetch_url``)
          // return citations on ``data.sources``. Merge them into the
          // in-flight source list so the SourcesFooter + inline ``[n]``
          // citation chips can render against the streaming text, not
          // just once the assistant message lands.
          if (data.ok && data.sources && data.sources.length > 0) {
            store.appendStreamingSources(data.sources);
            finalSources = chat.getState().streamingSources;
          }
          continue;
        }
        if (data.event === "tool_error" && data.error) {
          // The MAX_TOOL_HOPS guard. Surface as a stream error so the
          // existing red banner picks it up — no need for a bespoke UI.
          store.setStreamError(data.error);
          continue;
        }

        if (data.delta) {
          pendingDelta += data.delta;
          scheduleFlush();
        }
        if (data.done) {
          // Flush any buffered tokens before we snapshot the content
          // for the persisted message, otherwise the final bubble can
          // drop the last frame's worth of text.
          cancelScheduledFlush();
          flushDelta();
          // Prefer the persisted text from the done payload — the backend
          // strips leaked tool-call markup and may substitute a
          // synthesis-retry answer, so the accumulated deltas can be
          // stale/dirty. Older backends omit the field → keep the deltas.
          const currentContent =
            data.content ?? chat.getState().streamingContent;
          if (data.sources) finalSources = data.sources;
          if (data.attachments) finalAttachments = data.attachments;
          if (data.message_id && data.created_at) {
            finalMessage = {
              id: data.message_id,
              conversation_id: conversationId,
              role: "assistant",
              content: currentContent,
              sources: finalSources,
              tool_calls: data.tool_calls ?? null,
              attachments: finalAttachments,
              created_at: data.created_at,
              prompt_tokens: data.prompt_tokens ?? null,
              completion_tokens: data.completion_tokens ?? null,
              context_usage: data.context_usage ?? null,
              ttft_ms: data.ttft_ms ?? null,
              total_ms: data.total_ms ?? null,
              model_id: data.model_id ?? null,
              cost_usd: data.cost_usd ?? null,
              truncated: data.truncated ?? false,
            };
          }
          replyDone = true;
          break;
        }
        }
      } finally {
        // Whether we finished cleanly, broke on ``done``, or threw /
        // aborted mid-stream, make sure no animation-frame callback is
        // left pending (it would otherwise fire after the store was
        // reset and re-append stale text) and that any buffered tokens
        // land so a cancelled-but-partial reply keeps its last frame.
        cancelScheduledFlush();
        flushDelta();
      }

      if (replyDone) void readAfterReply(sse, conversationId, qc);

      if (finalMessage) {
        // Only append into the visible list if the user is still on this
        // conversation. If they've switched away, the completed reply is
        // picked up when they return (the conversation query is invalidated
        // in the send's finally block) — appending here would inject this
        // conversation's reply into whatever they're now viewing.
        if (chat.getState().activeId === conversationId) {
          store.appendMessage(finalMessage);
        }
        // Either way, land it in the detail cache so browsing back shows
        // the reply instantly instead of waiting on the refetch.
        appendToConversationCache(qc, conversationId, finalMessage);
      }
    },
    [qc, chat]
  );

  const sendMessage = useCallback(
    async (
      conversationId: string,
      payload: SendMessagePayload,
      options?: SendMessageOptions
    ) => {
      const store = chat.getState();
      cancel();
      const ac = new AbortController();
      abortRef.current = ac;

      // `resetStream` zeroes streamingContent/sources/tool state and flips
      // isStreaming to false. The caller may have already set
      // isStreaming=true (to show the thinking indicator before this hook
      // runs) — re-assert it here, and tag the turn with its conversation
      // immediately (not just at drain time) so the streaming UI stays
      // scoped to this chat during the send POST round-trip.
      store.resetStream();
      store.setStreaming(true);
      chat.setState({ streamingConversationId: conversationId });

      try {
        const { stream_id, user_message } = await chatApi.sendMessage(
          conversationId,
          payload
        );
        if (options?.optimisticUserId) {
          // No-ops if the user browsed away and the optimistic row was
          // hydrated out of the visible list — the cache write below still
          // records the turn against its conversation.
          store.replaceMessage(options.optimisticUserId, user_message);
        } else if (chat.getState().activeId === conversationId) {
          store.appendMessage(user_message);
        }
        appendToConversationCache(qc, conversationId, user_message);

        await drainStream(conversationId, stream_id, ac);
      } catch (err) {
        if (ac.signal.aborted) {
          // Caller cancelled — partial content is already in streamingContent.
          return;
        }
        if (options?.onRefused?.(err)) return;
        const msg = apiErrorMessage(err, "Couldn't send that. Try again.");
        store.setStreamError(msg);
      } finally {
        // A newer turn may have taken over the stream slot after
        // cancel()ing this one (a send in another chat, a reattach
        // takeover). cancel() nulls abortRef, so the slot is still ours
        // only when abortRef is exactly this turn's controller — never
        // tear down a successor's live streaming state.
        if (abortRef.current === ac) {
          abortRef.current = null;
          chat.getState().setStreaming(false);
          chat.setState({
            streamingContent: "",
            streamingSources: null,
            streamingAttachments: null,
            toolInvocations: [],
            visionRelayInvocations: [],
            streamingConversationId: null,
          });
        }
        qc.invalidateQueries({ queryKey: ["conversations"] });
        qc.invalidateQueries({ queryKey: ["conversation", conversationId] });
      }
    },
    [cancel, drainStream, qc, chat]
  );

  const editAndResend = useCallback(
    async (
      conversationId: string,
      messageId: string,
      payload: EditMessagePayload
    ) => {
      const store = chat.getState();
      cancel();
      const ac = new AbortController();
      abortRef.current = ac;

      store.resetStream();
      store.setStreaming(true);
      chat.setState({ streamingConversationId: conversationId });

      try {
        // POST the edit. Phase 2.6 — the backend now inserts the edited
        // turn as a *sibling* (new id) rather than rewriting in place,
        // and returns that new ``user_message`` + a fresh stream_id.
        const { stream_id, user_message } = await chatApi.editMessage(
          conversationId,
          messageId,
          payload
        );

        // Reflect the edit locally: swap the old turn out for the new
        // sibling and drop everything after it (truncate by the *new*
        // id, since the old one is no longer in the list). The drain
        // below appends the fresh reply; the finally-block conversation
        // refetch then backfills the ‹ 2/3 › version metadata.
        store.replaceMessage(messageId, user_message);
        store.truncateAfter(user_message.id);

        await drainStream(conversationId, stream_id, ac);
      } catch (err) {
        if (ac.signal.aborted) return;
        const msg = apiErrorMessage(err, "Couldn't send that. Try again.");
        store.setStreamError(msg);
      } finally {
        // A newer turn may have taken over the stream slot after
        // cancel()ing this one (a send in another chat, a reattach
        // takeover). cancel() nulls abortRef, so the slot is still ours
        // only when abortRef is exactly this turn's controller — never
        // tear down a successor's live streaming state.
        if (abortRef.current === ac) {
          abortRef.current = null;
          chat.getState().setStreaming(false);
          chat.setState({
            streamingContent: "",
            streamingSources: null,
            streamingAttachments: null,
            toolInvocations: [],
            visionRelayInvocations: [],
            streamingConversationId: null,
          });
        }
        qc.invalidateQueries({ queryKey: ["conversations"] });
        qc.invalidateQueries({ queryKey: ["conversation", conversationId] });
      }
    },
    [cancel, drainStream, qc, chat]
  );

  const reattach = useCallback(
    async (conversationId: string, streamId: string) => {
      const store = chat.getState();
      cancel();
      const ac = new AbortController();
      abortRef.current = ac;

      // Drop any stale streaming state from a previous turn — the
      // backend will replay this stream's events from index 0 so we
      // start from a known-clean slate.
      store.resetStream();
      store.setStreaming(true);
      chat.setState({ streamingConversationId: conversationId });

      try {
        await drainStream(conversationId, streamId, ac);
      } catch (err) {
        if (ac.signal.aborted) return;
        const msg = apiErrorMessage(err, "Couldn't send that. Try again.");
        store.setStreamError(msg);
      } finally {
        // A newer turn may have taken over the stream slot after
        // cancel()ing this one (a send in another chat, a reattach
        // takeover). cancel() nulls abortRef, so the slot is still ours
        // only when abortRef is exactly this turn's controller — never
        // tear down a successor's live streaming state.
        if (abortRef.current === ac) {
          abortRef.current = null;
          chat.getState().setStreaming(false);
          chat.setState({
            streamingContent: "",
            streamingSources: null,
            streamingAttachments: null,
            toolInvocations: [],
            visionRelayInvocations: [],
            streamingConversationId: null,
          });
        }
        qc.invalidateQueries({ queryKey: ["conversations"] });
        qc.invalidateQueries({ queryKey: ["conversation", conversationId] });
      }
    },
    [cancel, drainStream, qc, chat]
  );

  const regenerate = useCallback(
    async (
      conversationId: string,
      assistantMessageId: string,
      payload: RegenerateMessagePayload = {}
    ) => {
      const store = chat.getState();
      cancel();
      const ac = new AbortController();
      abortRef.current = ac;

      store.resetStream();
      store.setStreaming(true);
      chat.setState({ streamingConversationId: conversationId });

      try {
        // Kicks off the fresh stream on the server. The returned
        // ``user_message`` is the unchanged prompt that triggered the
        // reply — we don't need to splice it in, but we do need to
        // drop the stale assistant turn(s) locally so the UI matches
        // the server's "clean tail" state before streaming resumes.
        const { stream_id, user_message } = await chatApi.regenerateMessage(
          conversationId,
          assistantMessageId,
          payload
        );

        // Everything from the prompt's id forward stays, but the
        // assistant reply (and any trailing tool-sidecar rows) must
        // go — drainStream will replace them with the new content
        // as it arrives.
        store.truncateAfter(user_message.id);

        await drainStream(conversationId, stream_id, ac);
      } catch (err) {
        if (ac.signal.aborted) return;
        const msg = apiErrorMessage(err, "Couldn't send that. Try again.");
        store.setStreamError(msg);
      } finally {
        // A newer turn may have taken over the stream slot after
        // cancel()ing this one (a send in another chat, a reattach
        // takeover). cancel() nulls abortRef, so the slot is still ours
        // only when abortRef is exactly this turn's controller — never
        // tear down a successor's live streaming state.
        if (abortRef.current === ac) {
          abortRef.current = null;
          chat.getState().setStreaming(false);
          chat.setState({
            streamingContent: "",
            streamingSources: null,
            streamingAttachments: null,
            toolInvocations: [],
            visionRelayInvocations: [],
            streamingConversationId: null,
          });
        }
        qc.invalidateQueries({ queryKey: ["conversations"] });
        qc.invalidateQueries({ queryKey: ["conversation", conversationId] });
      }
    },
    [cancel, drainStream, qc, chat]
  );

  const continueGenerate = useCallback(
    async (
      conversationId: string,
      assistantMessageId: string,
      payload: RegenerateMessagePayload = {}
    ) => {
      const store = chat.getState();
      cancel();
      const ac = new AbortController();
      abortRef.current = ac;

      // Snapshot the truncated reply BEFORE we touch the store so we can
      // seed the streaming buffer with it — the continuation streams onto
      // the end and the server appends to the same row, so the final
      // bubble reads as one continuous answer.
      const target = store.messages.find((m) => m.id === assistantMessageId);
      const partial = target?.content ?? "";
      const partialSources = target?.sources ?? null;
      const partialAttachments = target?.attachments ?? null;

      store.resetStream();
      store.setStreaming(true);
      chat.setState({ streamingConversationId: conversationId });

      try {
        const { stream_id, user_message } = await chatApi.continueMessage(
          conversationId,
          assistantMessageId,
          payload
        );

        // Drop the partial assistant row from the list; the streaming
        // bubble (seeded below) renders in its place and `done` re-adds
        // the merged message under the same id.
        store.truncateAfter(user_message.id);
        chat.setState({
          streamingContent: partial,
          streamingSources: partialSources,
          streamingAttachments: partialAttachments,
        });

        await drainStream(conversationId, stream_id, ac);
      } catch (err) {
        if (ac.signal.aborted) return;
        const msg = apiErrorMessage(err, "Couldn't send that. Try again.");
        store.setStreamError(msg);
      } finally {
        // A newer turn may have taken over the stream slot after
        // cancel()ing this one (a send in another chat, a reattach
        // takeover). cancel() nulls abortRef, so the slot is still ours
        // only when abortRef is exactly this turn's controller — never
        // tear down a successor's live streaming state.
        if (abortRef.current === ac) {
          abortRef.current = null;
          chat.getState().setStreaming(false);
          chat.setState({
            streamingContent: "",
            streamingSources: null,
            streamingAttachments: null,
            toolInvocations: [],
            visionRelayInvocations: [],
            streamingConversationId: null,
          });
        }
        qc.invalidateQueries({ queryKey: ["conversations"] });
        qc.invalidateQueries({ queryKey: ["conversation", conversationId] });
      }
    },
    [cancel, drainStream, qc, chat]
  );

  const stop = useCallback(async () => {
    const live = liveRef.current;
    const store = chat.getState();
    // Fall back to the conversation the stream was tagged with. The gap
    // this covers: Stop pressed during the send POST, before the drain
    // loop has a stream id. The turn is already enqueued server-side by
    // then, so without this it would keep generating unstoppably.
    const conversationId =
      live?.conversationId ?? store.streamingConversationId ?? store.activeId;

    // Drop the reader first so no further tokens paint while we tear down.
    cancel();
    liveRef.current = null;

    const finish = () => {
      // ``cancel`` nulled abortRef, so the turn's own finally block skips
      // its teardown (it can't tell itself from a successor). Owning the
      // teardown here is what actually takes the UI out of the streaming
      // state — without it the composer sits on the Stop button forever.
      chat.getState().setStreaming(false);
      chat.setState({
        streamingContent: "",
        streamingSources: null,
        streamingAttachments: null,
        toolInvocations: [],
        visionRelayInvocations: [],
        streamingConversationId: null,
      });
      if (conversationId) {
        qc.invalidateQueries({ queryKey: ["conversations"] });
        qc.invalidateQueries({ queryKey: ["conversation", conversationId] });
      }
    };

    try {
      let streamId = live?.streamId ?? null;
      if (!streamId && conversationId) {
        streamId = await chatApi.activeStream(conversationId);
      }
      if (!streamId) return;
      const saved = await chatApi.stopStream(streamId);
      // Held until the server answers so the partial swaps straight into a
      // real bubble — clearing first would blank the reply for a round trip
      // and read as "Stop threw my answer away".
      if (saved && conversationId) {
        if (chat.getState().activeId === conversationId) {
          chat.getState().appendMessage(saved);
        }
        appendToConversationCache(qc, conversationId, saved);
      }
    } catch (err) {
      // The reply is already stopped locally; a failed call just means the
      // backend may still be finishing it. Don't surface an error card over
      // an action the user meant to be quiet.
      console.warn("Stopping the stream server-side failed", err);
    } finally {
      finish();
    }
  }, [cancel, qc, chat]);

  return {
    sendMessage,
    editAndResend,
    regenerate,
    continueGenerate,
    reattach,
    cancel,
    stop,
  };
}
