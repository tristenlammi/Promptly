import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Loader2,
  MessagesSquare,
  Pencil,
  Plus,
  Send,
  Trash2,
  X,
} from "lucide-react";

import {
  discussionsApi,
  type DiscussionMessage,
  type DiscussionThread,
} from "@/api/discussions";
import type { WorkspaceItemNode } from "@/api/workspaces";
import { useWorkspaceTree } from "@/hooks/useWorkspaces";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useDiscussionEvents } from "@/hooks/useDiscussionEvents";
import { formatRelativeTime } from "@/components/files/helpers";
import { Callout, ErrorState } from "@/components/shared/Callout";
import { confirm } from "@/components/shared/ConfirmDialog";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";
import { ItemPaneHeader } from "./ItemPaneHeader";

/** Safety net only. Changes arrive over SSE (``useDiscussionEvents``); this
 *  slow refetch exists so a silently-dropped stream still converges rather
 *  than leaving the pane frozen until the user navigates away. */
const SAFETY_REFETCH_MS = 120000;

const threadsKey = (workspaceId: string, itemId: string) =>
  ["workspaces", "discussion-threads", workspaceId, itemId] as const;
const messagesKey = (workspaceId: string, threadId: string) =>
  ["workspaces", "discussion-messages", workspaceId, threadId] as const;

/**
 * A discussion item's pane: a thread list on the left, the selected
 * thread's messages on the right, and a composer pinned to the bottom.
 *
 * **RAG is opt-in here.** Unlike notes (always embedded, filtered at query
 * time), discussion items are created with ``context_enabled = false`` and
 * nothing is vectorised until a member flips the ⚡ in the header. The pane
 * says so explicitly rather than leaving members to guess whether the AI is
 * reading their conversation.
 */
export function WorkspaceDiscussionPane({
  workspaceId,
  node,
  canEdit,
}: {
  workspaceId: string;
  node: WorkspaceItemNode;
  /** Editor+ can post and start threads; viewers get a read-only pane. */
  canEdit: boolean;
}) {
  const itemId = node.id;
  const qc = useQueryClient();
  const isMobile = useIsMobile();
  const currentUserId = useAuthStore((s) => s.user?.id ?? null);
  const isAdmin = useAuthStore((s) => s.user?.role === "admin");

  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);

  const threads = useQuery({
    queryKey: threadsKey(workspaceId, itemId),
    queryFn: () => discussionsApi.listThreads(workspaceId, itemId),
    refetchInterval: SAFETY_REFETCH_MS,
    refetchOnWindowFocus: true,
  });

  // Realtime: patch the caches as events land instead of polling.
  useDiscussionEvents(workspaceId, itemId, (event) => {
    const threads = threadsKey(workspaceId, itemId);
    if (event.type === "message_created" && event.thread_id && event.message) {
      const incoming = event.message as DiscussionMessage;
      qc.setQueryData<DiscussionMessage[]>(
        messagesKey(workspaceId, event.thread_id),
        (prev) => {
          if (!prev) return prev; // not loaded — the query will fetch fresh
          // Dedupe by id: our own POST already appended this one, and a
          // reconnect can redeliver.
          if (prev.some((m) => m.id === incoming.id)) return prev;
          return [...prev, incoming];
        }
      );
      // The rail shows counts + last activity.
      void qc.invalidateQueries({ queryKey: threads });
      return;
    }
    if (event.type === "message_updated" && event.thread_id && event.message) {
      const incoming = event.message as DiscussionMessage;
      qc.setQueryData<DiscussionMessage[]>(
        messagesKey(workspaceId, event.thread_id),
        (prev) => prev?.map((m) => (m.id === incoming.id ? incoming : m))
      );
      return;
    }
    if (event.type === "message_deleted" && event.thread_id) {
      qc.setQueryData<DiscussionMessage[]>(
        messagesKey(workspaceId, event.thread_id),
        (prev) => prev?.filter((m) => m.id !== event.message_id)
      );
      void qc.invalidateQueries({ queryKey: threads });
      return;
    }
    // thread_created / thread_deleted — the rail is the source of truth.
    void qc.invalidateQueries({ queryKey: threads });
  });

  // Default to the most recently active thread so opening the pane lands on
  // the live conversation rather than an empty right-hand column. On mobile
  // we DON'T auto-open — the single column starts on the thread list so the
  // user picks a thread (tapping drills into the messages screen).
  useEffect(() => {
    if (isMobile) return;
    const list = threads.data;
    if (!list || list.length === 0) return;
    if (selectedThreadId && list.some((t) => t.id === selectedThreadId)) return;
    setSelectedThreadId(list[0].id);
  }, [isMobile, threads.data, selectedThreadId]);

  const selectedThread = useMemo(
    () => (threads.data ?? []).find((t) => t.id === selectedThreadId) ?? null,
    [threads.data, selectedThreadId]
  );

  const createThread = useMutation({
    mutationFn: (payload: { title: string; body?: string }) =>
      discussionsApi.createThread(workspaceId, itemId, payload),
    onSuccess: (created) => {
      setSelectedThreadId(created.id);
      setComposing(false);
      void qc.invalidateQueries({ queryKey: threadsKey(workspaceId, itemId) });
    },
    onError: (e) => toast.error(apiErrorMessage(e)),
  });

  const deleteThread = useMutation({
    mutationFn: (threadId: string) =>
      discussionsApi.deleteThread(workspaceId, threadId),
    onSuccess: (_v, threadId) => {
      if (threadId === selectedThreadId) setSelectedThreadId(null);
      void qc.invalidateQueries({ queryKey: threadsKey(workspaceId, itemId) });
    },
    onError: (e) => toast.error(apiErrorMessage(e)),
  });

  const onDeleteThread = async (t: DiscussionThread) => {
    const ok = await confirm({
      title: "Delete thread?",
      message: `“${t.title}” and its ${t.message_count} message${
        t.message_count === 1 ? "" : "s"
      } will be removed for everyone. This can't be undone.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (ok) deleteThread.mutate(t.id);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ItemPaneHeader
        workspaceId={workspaceId}
        itemId={itemId}
        kind="discussion"
        fallbackTitle={node.title || "Discussion"}
        canEdit={canEdit}
      />

      <ContextHint workspaceId={workspaceId} itemId={itemId} />

      <div className="flex min-h-0 flex-1">
        {/* Thread rail. Desktop: a fixed-width left column always visible.
            Mobile: full-width and hidden once a thread is open (the messages
            screen takes over, with its own back button). */}
        <aside
          className={cn(
            "flex flex-col border-r border-[var(--border)] bg-[var(--bg)]",
            isMobile
              ? cn("w-full border-r-0", selectedThreadId && "hidden")
              : "w-64 shrink-0"
          )}
        >
          <div className="flex items-center justify-between gap-2 px-3 py-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Threads
            </span>
            {canEdit && (
              <button
                type="button"
                onClick={() => setComposing((o) => !o)}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs font-medium text-[var(--text)] transition hover:bg-[var(--hover)]"
                title="Start a new thread"
              >
                <Plus className="h-3.5 w-3.5" />
                New
              </button>
            )}
          </div>

          {composing && canEdit && (
            <NewThreadForm
              pending={createThread.isPending}
              onCancel={() => setComposing(false)}
              onSubmit={(title, body) =>
                createThread.mutate({ title, body: body || undefined })
              }
            />
          )}

          <div className="promptly-scroll min-h-0 flex-1 overflow-y-auto">
            {threads.isLoading ? (
              <div className="flex items-center gap-2 px-3 py-3 text-xs text-[var(--text-muted)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
              </div>
            ) : threads.isError ? (
              <p className="px-3 py-3 text-xs text-[var(--danger)]">
                {apiErrorMessage(threads.error)}
              </p>
            ) : (threads.data ?? []).length === 0 ? (
              <p className="px-3 py-3 text-xs text-[var(--text-muted)]">
                {canEdit
                  ? "No threads yet — hit New to start one."
                  : "No threads yet."}
              </p>
            ) : (
              <ul>
                {(threads.data ?? []).map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedThreadId(t.id)}
                      className={cn(
                        "group flex w-full flex-col gap-0.5 px-3 py-2 text-left transition hover:bg-[var(--hover)]",
                        t.id === selectedThreadId && "bg-[var(--hover)]"
                      )}
                    >
                      <span className="flex items-center gap-1.5">
                        <span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--text)]">
                          {t.title}
                        </span>
                        {(t.created_by === currentUserId || isAdmin) && (
                          <span
                            role="button"
                            tabIndex={0}
                            aria-label="Delete thread"
                            title="Delete thread"
                            onClick={(e) => {
                              e.stopPropagation();
                              void onDeleteThread(t);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                e.stopPropagation();
                                void onDeleteThread(t);
                              }
                            }}
                            className="shrink-0 rounded p-0.5 text-[var(--text-muted)] opacity-0 transition hover:bg-[var(--danger-bg)] hover:text-[var(--danger)] group-hover:opacity-100"
                          >
                            <Trash2 className="h-3 w-3" />
                          </span>
                        )}
                      </span>
                      <span className="flex items-center gap-1.5 truncate text-[10px] text-[var(--text-muted)]">
                        <UserAvatar
                          name={t.created_by_name}
                          userId={t.created_by}
                          avatarUrl={t.created_by_avatar_url}
                          color={t.created_by_avatar_color}
                          size={14}
                        />
                        <span className="truncate">
                          {t.created_by_name} · {t.message_count} msg
                          {t.message_count === 1 ? "" : "s"}
                          {" · "}
                          {formatRelativeTime(t.last_message_at ?? t.created_at)}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>

        {/* Messages. On mobile this column is hidden until a thread is
            selected (then it fills the screen); on desktop it's always the
            right-hand pane. */}
        <div
          className={cn(
            "flex min-w-0 flex-1 flex-col",
            isMobile && !selectedThreadId && "hidden"
          )}
        >
          {isMobile && selectedThread && (
            <button
              type="button"
              onClick={() => setSelectedThreadId(null)}
              className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border)] px-3 py-2 text-xs font-medium text-[var(--text-muted)] transition hover:text-[var(--text)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Threads
            </button>
          )}
          {selectedThread ? (
            <ThreadView
              key={selectedThread.id}
              workspaceId={workspaceId}
              itemId={itemId}
              thread={selectedThread}
              canEdit={canEdit}
              currentUserId={currentUserId}
              isAdmin={isAdmin}
            />
          ) : threads.isLoading ? (
            <div className="flex flex-1 items-center justify-center text-sm text-[var(--text-muted)]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading…
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
              <MessagesSquare className="h-6 w-6 text-[var(--text-muted)]/60" />
              <p className="text-sm text-[var(--text-muted)]">
                {(threads.data ?? []).length === 0
                  ? canEdit
                    ? "No threads yet. Start one to get the conversation going."
                    : "No threads yet."
                  : "Pick a thread to read it."}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The opt-in banner. Discussions are the one item kind that stays out of the
 * RAG pool by default, which is surprising enough (every other kind is in)
 * that it's worth stating in the pane rather than hiding behind the ⚡ tooltip.
 * Shown only while context is off — once it's on, the lit ⚡ says it.
 */
function ContextHint({
  workspaceId,
  itemId,
}: {
  workspaceId: string;
  itemId: string;
}) {
  const { data: tree } = useWorkspaceTree(workspaceId);
  const live = findNode(tree ?? [], itemId);
  // Discussions default OFF, so treat "unknown" as off (the opposite of the
  // note/board convention).
  const contextOn = live?.context_enabled === true;
  if (contextOn) return null;
  return (
    <div className="shrink-0 border-b border-[var(--border)] px-3 py-1.5 text-[11px] text-[var(--text-muted)]">
      This discussion is <span className="font-medium">not</span> part of the
      workspace's AI context. Turn on the ⚡ above to let chats in this
      workspace read the conversation.
    </div>
  );
}

function findNode(
  nodes: WorkspaceItemNode[],
  id: string
): WorkspaceItemNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    const sub = findNode(n.children, id);
    if (sub) return sub;
  }
  return null;
}

/** Title (+ optional opening post) form in the thread rail. */
function NewThreadForm({
  pending,
  onSubmit,
  onCancel,
}: {
  pending: boolean;
  onSubmit: (title: string, body: string) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const submit = () => {
    const t = title.trim();
    if (!t || pending) return;
    onSubmit(t, body.trim());
  };
  return (
    <div className="flex flex-col gap-1.5 border-b border-[var(--border)] px-3 pb-2.5">
      <input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value.slice(0, 200))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            submit();
          }
          if (e.key === "Escape") onCancel();
        }}
        placeholder="Thread title"
        aria-label="Thread title"
        className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs text-[var(--text)] outline-none focus:border-[var(--highlight)]"
      />
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value.slice(0, 8000))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
          if (e.key === "Escape") onCancel();
        }}
        rows={2}
        placeholder="First message (optional)"
        aria-label="First message"
        className="resize-y rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs text-[var(--text)] outline-none focus:border-[var(--highlight)]"
      />
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={submit}
          disabled={!title.trim() || pending}
          className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-strong)] px-2.5 py-1 text-xs font-medium text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending && <Loader2 className="h-3 w-3 animate-spin" />}
          Create
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[var(--text-muted)] transition hover:bg-[var(--hover)] hover:text-[var(--text)]"
        >
          <X className="h-3 w-3" />
          Cancel
        </button>
      </div>
    </div>
  );
}

/** The selected thread: header, chronological messages, composer. */
function ThreadView({
  workspaceId,
  itemId,
  thread,
  canEdit,
  currentUserId,
  isAdmin,
}: {
  workspaceId: string;
  itemId: string;
  thread: DiscussionThread;
  canEdit: boolean;
  currentUserId: string | null;
  isAdmin: boolean;
}) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const messages = useQuery({
    queryKey: messagesKey(workspaceId, thread.id),
    queryFn: () => discussionsApi.listMessages(workspaceId, thread.id),
    refetchInterval: SAFETY_REFETCH_MS,
    refetchOnWindowFocus: true,
  });

  // Threads load their newest page; older messages come in on demand
  // (R-176 — the whole thread used to load every time).
  const PAGE = 200;
  const [older, setOlder] = useState<DiscussionMessage[]>([]);
  const [olderDone, setOlderDone] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const list = useMemo(() => {
    const latest = messages.data;
    if (!latest) return latest;
    const seen = new Set(latest.map((m) => m.id));
    return [...older.filter((m) => !seen.has(m.id)), ...latest];
  }, [messages.data, older]);
  const canLoadOlder =
    !olderDone && (older.length > 0 || (messages.data?.length ?? 0) >= PAGE);
  const loadOlder = async () => {
    const first = list?.[0];
    if (!first || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await discussionsApi.listMessages(workspaceId, thread.id, first.created_at);
      if (page.length < PAGE) setOlderDone(true);
      setOlder((o) => [...page, ...o]);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't load earlier messages."));
    } finally {
      setLoadingOlder(false);
    }
  };

  const edit = useMutation({
    mutationFn: (v: { id: string; body: string }) =>
      discussionsApi.editMessage(workspaceId, v.id, v.body),
    onSuccess: (updated) => {
      qc.setQueryData<DiscussionMessage[]>(
        messagesKey(workspaceId, thread.id),
        (prev) => prev?.map((m) => (m.id === updated.id ? updated : m))
      );
      setOlder((o) => o.map((m) => (m.id === updated.id ? updated : m)));
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't save the edit.")),
  });

  // Follow the conversation as it grows (including polled-in messages).
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [list?.length]);

  const post = useMutation({
    mutationFn: (body: string) =>
      discussionsApi.postMessage(workspaceId, thread.id, body),
    onSuccess: () => {
      setDraft("");
      void qc.invalidateQueries({
        queryKey: messagesKey(workspaceId, thread.id),
      });
      // The rail shows message counts / last activity — keep it honest.
      void qc.invalidateQueries({ queryKey: threadsKey(workspaceId, itemId) });
    },
    onError: (e) => toast.error(apiErrorMessage(e)),
  });

  const remove = useMutation({
    mutationFn: (messageId: string) =>
      discussionsApi.deleteMessage(workspaceId, messageId),
    onSuccess: () => {
      void qc.invalidateQueries({
        queryKey: messagesKey(workspaceId, thread.id),
      });
      void qc.invalidateQueries({ queryKey: threadsKey(workspaceId, itemId) });
    },
    onError: (e) => toast.error(apiErrorMessage(e)),
  });

  const submit = () => {
    const body = draft.trim();
    if (!body || post.isPending) return;
    post.mutate(body);
  };

  return (
    <>
      <div className="shrink-0 border-b border-[var(--border)] px-4 py-2">
        <h3 className="truncate text-sm font-semibold text-[var(--text)]">
          {thread.title}
        </h3>
        <p className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
          <UserAvatar
            name={thread.created_by_name}
            userId={thread.created_by}
            avatarUrl={thread.created_by_avatar_url}
            color={thread.created_by_avatar_color}
            size={16}
          />
          <span>
            Started by {thread.created_by_name} ·{" "}
            {formatRelativeTime(thread.created_at)}
          </span>
        </p>
      </div>

      <div
        ref={scrollRef}
        className="promptly-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3"
      >
        {messages.isLoading ? (
          <div className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading messages…
          </div>
        ) : messages.isError ? (
          <ErrorState>{apiErrorMessage(messages.error)}</ErrorState>
        ) : (list ?? []).length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">
            {canEdit
              ? "No messages yet — say something."
              : "No messages in this thread yet."}
          </p>
        ) : (
          <ul className="space-y-3">
            {canLoadOlder && (
              <li>
                <button
                  type="button"
                  onClick={() => void loadOlder()}
                  disabled={loadingOlder}
                  className="text-xs font-medium text-[var(--accent-text)] disabled:opacity-50"
                >
                  {loadingOlder ? "Loading…" : "Load earlier messages"}
                </button>
              </li>
            )}
            {(list ?? []).map((m) => (
              <MessageRow
                key={m.id}
                message={m}
                canDelete={m.author_user_id === currentUserId || isAdmin}
                onDelete={() => remove.mutate(m.id)}
                canEdit={canEdit && m.author_user_id === currentUserId}
                onEdit={(body) => edit.mutate({ id: m.id, body })}
              />
            ))}
          </ul>
        )}
      </div>

      {canEdit ? (
        <div className="shrink-0 border-t border-[var(--border)] bg-[var(--surface)] px-4 py-2.5">
          <div className="flex items-end gap-2">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value.slice(0, 8000))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
              rows={2}
              placeholder="Write a message… (Enter to send, Shift+Enter for a new line)"
              aria-label="Message"
              className="min-h-0 flex-1 resize-y rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-sm text-[var(--text)] outline-none focus:border-[var(--highlight)]"
            />
            <button
              type="button"
              onClick={submit}
              disabled={!draft.trim() || post.isPending}
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--accent-strong)] px-3 py-1.5 text-sm font-medium text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {post.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              Send
            </button>
          </div>
        </div>
      ) : (
        <div className="shrink-0 border-t border-[var(--border)] px-4 py-2.5">
          <Callout tone="info">
            You have read-only access to this workspace, so you can follow the
            discussion but not post.
          </Callout>
        </div>
      )}
    </>
  );
}

/** One message — author, relative timestamp, body with newlines preserved. */
function MessageRow({
  message: m,
  canDelete,
  onDelete,
  canEdit = false,
  onEdit,
}: {
  message: DiscussionMessage;
  canDelete: boolean;
  onDelete: () => void;
  canEdit?: boolean;
  onEdit?: (body: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(m.body);
  const save = () => {
    const body = text.trim();
    if (body && body !== m.body) onEdit?.(body);
    setEditing(false);
  };
  return (
    <li className="group flex gap-2 text-sm">
      <UserAvatar
        name={m.author_name}
        userId={m.author_user_id}
        avatarUrl={m.author_avatar_url}
        color={m.author_avatar_color}
        size={24}
        className="mt-0.5"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
          <span className="font-medium text-[var(--text)]">{m.author_name}</span>
          <span title={new Date(m.created_at).toLocaleString()}>
            {formatRelativeTime(m.created_at)}
          </span>
          {m.edited_at && <span>(edited)</span>}
        </div>
        {editing ? (
          <div className="mt-1 space-y-1">
            <textarea
              value={text}
              autoFocus
              aria-label="Edit message"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  save();
                } else if (e.key === "Escape") {
                  setText(m.body);
                  setEditing(false);
                }
              }}
              rows={Math.min(8, Math.max(2, text.split("\n").length))}
              className="w-full resize-y rounded-input border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm text-[var(--text)] outline-none focus:border-[var(--highlight)]"
            />
            <div className="flex gap-2 text-xs">
              <button type="button" onClick={save} className="font-medium text-[var(--accent-text)]">
                Save
              </button>
              <button
                type="button"
                onClick={() => {
                  setText(m.body);
                  setEditing(false);
                }}
                className="text-[var(--text-muted)]"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="whitespace-pre-wrap break-words text-[var(--text)]">
            {m.body}
          </div>
        )}
      </div>
      {canEdit && !editing && (
        <button
          type="button"
          onClick={() => {
            setText(m.body);
            setEditing(true);
          }}
          title="Edit message"
          aria-label="Edit message"
          className="h-fit shrink-0 rounded p-1 text-[var(--text-muted)] opacity-0 transition hover:bg-[var(--hover)] hover:text-[var(--text)] group-hover:opacity-100 focus:opacity-100"
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
      )}
      {canDelete && (
        <button
          type="button"
          onClick={onDelete}
          title="Delete message"
          aria-label="Delete message"
          className="h-fit shrink-0 rounded p-1 text-[var(--text-muted)] opacity-0 transition hover:bg-[var(--danger-bg)] hover:text-[var(--danger)] group-hover:opacity-100"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      )}
    </li>
  );
}
