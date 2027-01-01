import { Archive, ChevronRight, Clock, FolderPlus, Ghost, MoreHorizontal, Pencil, Plus, Search, Star, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";

import type { ChatFolder } from "@/api/folders";
import type { ConversationSummary } from "@/api/types";
import { FolderEditModal } from "@/components/layout/FolderEditModal";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { IconButton } from "@/components/shared/IconButton";
import { MenuButton } from "@/components/shared/Menu";
import { PageHeader } from "@/components/shared/PageHeader";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { useChatFoldersQuery, useDeleteFolder } from "@/hooks/useChatFolders";
import { useConversationsQuery, useFolderConversations } from "@/hooks/useConversations";
import { useChatStore } from "@/store/chatStore";
import { useFolderUiStore } from "@/store/folderUiStore";
import { useUIStore } from "@/store/uiStore";
import { cn } from "@/utils/cn";
import { BUCKET_ORDER, groupByBucket, type DateBucket } from "@/utils/dateGroups";

import { useChatMenu, useLongPress } from "./useChatMenu";

const WHEN: Record<DateBucket, string> = {
  Today: "Today",
  Yesterday: "Yesterday",
  "Previous 7 Days": "Last 7 days",
  "Previous 30 Days": "Last 30 days",
  Older: "Older",
};

export const byPinnedThenRecent = (a: ConversationSummary, b: ConversationSummary) =>
  Number(!!b.pinned) - Number(!!a.pinned) || b.updated_at.localeCompare(a.updated_at);

/** Where a new chat begins. On a phone the bare address is the list. */
export const NEW_CHAT = "/chat?new=1";

/** Your chats: folders, pinned ones, then by day. */
export function ChatList({ activeId }: { activeId: string | undefined }) {
  const navigate = useNavigate();
  const openBox = useUIStore((s) => s.openBox);
  const query = useConversationsQuery();
  const all = useChatStore((s) => s.conversations);
  const { data: folders } = useChatFoldersQuery();
  const [editing, setEditing] = useState<{ folder: ChatFolder | null } | null>(null);
  const menu = useChatMenu(activeId);
  // A workspace's chats are in the workspace.
  const mine = useMemo(() => all.filter((c) => !c.workspace_id && !c.archived_at), [all]);
  const loose = useMemo(() => {
    const known = new Set((folders ?? []).map((f) => f.id));
    return mine.filter((c) => !c.folder_id || !known.has(c.folder_id));
  }, [mine, folders]);
  const pinned = loose.filter((c) => c.pinned);
  const days = groupByBucket(loose.filter((c) => !c.pinned));
  const empty = !query.isLoading && loose.length === 0 && !folders?.length;
  const row = (c: ConversationSummary) => <ChatRow key={c.id} chat={c} active={c.id === activeId} menu={menu} />;

  return (
    <>
      <PageHeader
        title="Ask"
        end={<IconButton label="Find a chat" icon={Search} onClick={() => openBox()} />}
        more={[
          { label: "New folder", icon: FolderPlus, onSelect: () => setEditing({ folder: null }) },
          { type: "divider" },
          { label: "Chat that isn't kept", icon: Ghost, onSelect: () => navigate("/chat?temporary=ephemeral") },
          { label: "Chat for one hour", icon: Clock, onSelect: () => navigate("/chat?temporary=one_hour") },
          { type: "divider" },
          { label: "Archived chats", icon: Archive, onSelect: () => navigate("/archive") },
        ]}
      />
      <nav aria-label="Your chats" className="px-2 pb-4">
        <Link to={NEW_CHAT} className="ui-row mb-1 font-medium">
          <span className="grid h-7 w-7 flex-none place-items-center rounded-[9px] bg-[var(--well)] max-md:bg-[var(--accent)] max-md:text-[var(--on-accent)]">
            <Plus className="h-4 w-4" aria-hidden />
          </span>
          New chat
        </Link>
        {(folders ?? []).map((f) => (
          <FolderRow key={f.id} folder={f} chats={mine} activeId={activeId} onEdit={() => setEditing({ folder: f })} row={row} />
        ))}
        {query.isLoading && loose.length === 0 && <SkeletonRows count={7} label="Loading your chats" />}
        {pinned.length > 0 && <Group name="Pinned">{pinned.map(row)}</Group>}
        {BUCKET_ORDER.map((b) => {
          const list = days.get(b);
          return list?.length ? (
            <Group key={b} name={WHEN[b]}>
              {list.map(row)}
            </Group>
          ) : null;
        })}
        {empty && <p className="ui-small px-2.5 py-3">Your chats with Promptly come here.</p>}
        {query.isError && loose.length === 0 && (
          <div className="px-2.5 py-3">
            <p className="ui-small mb-2">Your chats couldn&apos;t be loaded.</p>
            <Button size="sm" onClick={() => void query.refetch()}>
              Try again
            </Button>
          </div>
        )}
        {query.hasNextPage && <More busy={query.isFetchingNextPage} onMore={() => void query.fetchNextPage()} />}
      </nav>
      {menu.menu}
      <FolderEditModal open={!!editing} folder={editing?.folder ?? null} onClose={() => setEditing(null)} />
    </>
  );
}

function Group({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section aria-label={name} className="mt-3">
      <h2 className="ui-small px-2.5 pb-1 font-medium">{name}</h2>
      {children}
    </section>
  );
}

function ChatRow({ chat, active, menu }: { chat: ConversationSummary; active: boolean; menu: ReturnType<typeof useChatMenu> }) {
  const press = useLongPress((row) => menu.open(row, chat, true));
  const title = chat.title?.trim() || "New chat";
  return (
    <div className="ui-rowbox group" data-selected={active ? "" : undefined} onContextMenu={(e) => menu.open(e, chat)} {...press}>
      <Link to={`/chat/${chat.id}`} aria-current={active ? "true" : undefined} className="ui-row">
        {chat.starred && <Star className="h-3.5 w-3.5 flex-none fill-current text-[var(--text-muted)]" aria-label="Starred" />}
        <span className="min-w-0 flex-1 truncate text-[13.5px]">{title}</span>
        {chat.temporary_mode === "one_hour" && <Left until={chat.expires_at ?? null} />}
      </Link>
      <button
        type="button"
        aria-label={`More about ${title}`}
        aria-haspopup="menu"
        onClick={(e) => menu.open(e.currentTarget, chat)}
        className="ui-ib mr-1 flex-none [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:focus-visible:opacity-100 [@media(hover:hover)]:group-hover:opacity-100"
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}

/** How long a chat that isn't kept is still there. */
function Left({ until }: { until: string | null }) {
  const [, again] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => again((n) => n + 1), 30_000);
    return () => window.clearInterval(t);
  }, []);
  const ms = until ? new Date(until).getTime() - Date.now() : null;
  const words = ms === null ? "" : ms <= 0 ? "0 min" : `${Math.max(1, Math.round(ms / 60_000))} min`;
  return (
    <span className="ui-small inline-flex flex-none items-center gap-1 tabular-nums" title={words ? `Deleted in ${words}` : "Not kept"}>
      <Clock className="h-3 w-3" aria-hidden />
      {words}
    </span>
  );
}

function FolderRow({ folder, chats, activeId, onEdit, row }: { folder: ChatFolder; chats: ConversationSummary[]; activeId: string | undefined; onEdit: () => void; row: (c: ConversationSummary) => ReactNode }) {
  const navigate = useNavigate();
  const open = useFolderUiStore((s) => !!s.expanded[folder.id]);
  const toggle = useFolderUiStore((s) => s.toggle);
  const expand = useFolderUiStore((s) => s.expand);
  const del = useDeleteFolder();
  const query = useFolderConversations(folder.id, open);
  // What the server has in it, with what this window already knows on top (a
  // chat just moved in or out).
  const inside = useMemo(() => {
    const byId = new Map<string, ConversationSummary>();
    for (const c of query.data?.pages.flat() ?? []) byId.set(c.id, c);
    for (const c of chats) byId.set(c.id, c);
    return [...byId.values()].filter((c) => c.folder_id === folder.id && !c.archived_at).sort(byPinnedThenRecent);
  }, [query.data, chats, folder.id]);
  // The one that is open is always to be seen.
  const holds = !!activeId && chats.some((c) => c.id === activeId && c.folder_id === folder.id);
  useEffect(() => {
    if (holds) expand(folder.id);
  }, [holds, expand, folder.id]);

  const add = () => {
    expand(folder.id);
    navigate(`/chat?folder=${folder.id}`);
  };
  const remove = async () => {
    const ok = await confirm({
      title: `Delete "${folder.name}"?`,
      message: "The folder is removed, but its chats aren't: they move back to your main chat list.",
      confirmLabel: "Delete folder",
      danger: true,
    });
    if (ok) del.mutate(folder.id);
  };
  const count = folder.chat_count ?? inside.length;
  return (
    <div>
      <div className="ui-rowbox">
        <button type="button" onClick={() => toggle(folder.id)} aria-expanded={open} className="ui-row">
          <ChevronRight className={cn("h-4 w-4 flex-none text-[var(--text-muted)] transition-transform duration-[var(--motion-base)]", open && "rotate-90")} aria-hidden />
          <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{folder.name}</span>
          {count > 0 && <span className="ui-small tabular-nums">{count}</span>}
        </button>
        <IconButton label={`New chat in ${folder.name}`} icon={Plus} onClick={add} />
        <MenuButton
          label={`More about ${folder.name}`}
          items={[
            { label: "Edit", icon: Pencil, onSelect: onEdit },
            { label: "Delete folder", icon: Trash2, danger: true, onSelect: () => void remove() },
          ]}
        />
      </div>
      {open && (
        <div className="mb-1 ml-[18px] border-l border-[var(--line)] pl-1.5">
          {inside.map(row)}
          {inside.length === 0 && (query.isLoading ? <SkeletonRows count={2} label="Loading" /> : <p className="ui-small px-2.5 py-1.5">Nothing in here yet.</p>)}
          {query.hasNextPage && <More busy={query.isFetchingNextPage} onMore={() => void query.fetchNextPage()} />}
        </div>
      )}
    </div>
  );
}

/** Older ones come when the end is in sight; also a button. */
function More({ busy, onMore }: { busy: boolean; onMore: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const run = useRef(onMore);
  run.current = onMore;
  useEffect(() => {
    const el = ref.current;
    if (!el || busy || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((seen) => seen.some((e) => e.isIntersecting) && run.current(), { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [busy]);
  return (
    <div ref={ref} className="px-1 pt-1">
      <Button size="sm" variant="ghost" onClick={onMore} disabled={busy}>
        {busy ? "Loading" : "Older chats"}
      </Button>
    </div>
  );
}
