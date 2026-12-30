import { Search } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { Bootstrap, RoomUser, Space } from "@/api/rooms";
import { defaultColorForUserId, UserAvatar as SharedAvatar } from "@/components/shared/UserAvatar";
import { cn } from "@/utils/cn";

import { AppMark } from "../apps/marks";
import { appName, appOf, isOutside, OWN, several } from "../apps/model";
import { groupTitle } from "../cache";
import type { Chat } from "../chats";
import { EmojiGlyph, customName, useCustomEmoji } from "../customEmoji";
import { EMOJI_GROUPS } from "../emoji";
import { emojiMatches } from "../emojiNames";
import { initials } from "../format";

export function UserAvatar({ user, size = 36, className }: { user: RoomUser | undefined | null; size?: number; className?: string }) {
  return <SharedAvatar name={user?.name || user?.username || "?"} userId={user?.id} avatarUrl={user?.avatar_url} color={user?.color} size={size} title="" className={className} />;
}

/** The face of a chat: the other person, or the group's picture. With other
 *  apps connected it wears the mark of the one it's from. */
export function ChatFace({ b, chat, size = 52, className }: { b: Bootstrap; chat: Pick<Chat, "group" | "room"> & Partial<Pick<Chat, "apps">>; size?: number; className?: string }) {
  const face = <BareFace b={b} chat={chat} size={size} className={className} />;
  if (!several(b)) return face;
  const mark = Math.round(Math.max(16, Math.min(30, size * 0.4)));
  return (
    <span className="rm-face" style={{ width: size, height: size }}>
      {face}
      <span className="rm-face-marks" data-many={(chat.apps?.length ?? 1) > 1 || undefined}>
        {(chat.apps ?? [chat.group ? OWN : appOf(chat.room)]).map((a) => (
          <AppMark key={a} app={a} name={appName(b, a)} size={mark} />
        ))}
      </span>
    </span>
  );
}

function BareFace({ b, chat, size = 52, className }: { b: Bootstrap; chat: Pick<Chat, "group" | "room">; size?: number; className?: string }): ReactNode {
  const { room } = chat;
  if (isOutside(room) && room.group) return <GroupFace group={{ id: room.id, name: room.name, emoji: null, color: defaultColorForUserId(room.id), picture_url: room.avatar_url }} size={size} className={className} />;
  if (chat.group) return <GroupFace group={chat.group} title={groupTitle(b, chat.group)} size={size} className={className} />;
  const other = (chat.room.members ?? []).find((id) => id !== b.me.id);
  return <UserAvatar user={b.users[other ?? b.me.id]} size={size} className={className} />;
}

export function GroupFace({ group, title, size = 52, className }: { group: Pick<Space, "id" | "name" | "emoji" | "color" | "picture_url">; title?: string; size?: number; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (group.picture_url && failed !== group.picture_url) {
    return <img src={group.picture_url} alt="" width={size} height={size} draggable={false} onError={() => setFailed(group.picture_url ?? null)} className={cn("shrink-0 rounded-full object-cover", className)} style={{ width: size, height: size }} />;
  }
  const colour = group.color || "#5B6DD9";
  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold", group.emoji ? "" : "text-white", className)}
      style={{ width: size, height: size, background: group.emoji ? `color-mix(in srgb, ${colour} 24%, var(--surface))` : colour, fontSize: group.emoji ? size * 0.46 : size * 0.42 }}
    >
      {group.emoji || initials(group.name || title || "?").slice(0, 1)}
    </span>
  );
}

const RECENT_EMOJI_KEY = "promptly:rooms:recent-emoji";
const RECENT_EMOJI_MAX = 16;

function readRecentEmoji(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT_EMOJI_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, RECENT_EMOJI_MAX) : [];
  } catch {
    return [];
  }
}

function rememberEmoji(e: string) {
  try {
    const next = [e, ...readRecentEmoji().filter((x) => x !== e)].slice(0, RECENT_EMOJI_MAX);
    localStorage.setItem(RECENT_EMOJI_KEY, JSON.stringify(next));
  } catch {
    /* no storage: no recents */
  }
}

/** The emoji picker: a search box, the ones you used lately, then the lot. */
export function EmojiGrid({ onPick, className }: { onPick: (e: string) => void; className?: string }) {
  const [q, setQ] = useState("");
  // Read once per opening, so the row doesn't reshuffle under your finger.
  const [recent] = useState(readRecentEmoji);
  const pick = (e: string) => {
    rememberEmoji(e);
    onPick(e);
  };
  const query = q.trim();
  // The space's own emoji come first, under the space's name. One from
  // another space (in "Recent") isn't offered here: it wouldn't draw.
  const custom = useCustomEmoji();
  const own = custom.list.map((e) => `:${e.name}:`);
  const usable = (e: string) => !customName(e) || !!custom.byName[customName(e)!];
  const groups = query
    ? [
        {
          name: "Results",
          emoji: [
            ...own.filter((e) => e.includes(query.toLowerCase().replace(/\s+/g, "_"))),
            ...[...new Set(EMOJI_GROUPS.flatMap((g) => g.emoji))].filter((e) => emojiMatches(e, query)),
          ],
        },
      ]
    : [
        ...(recent.filter(usable).length ? [{ name: "Recent", emoji: recent.filter(usable) }] : []),
        ...(own.length ? [{ name: custom.spaceName ?? "Your own", emoji: own }] : []),
        ...EMOJI_GROUPS,
      ];
  const cell =
    "flex h-10 w-10 items-center justify-center rounded-lg text-xl hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] md:h-9 md:w-9";
  return (
    <div className={cn("flex max-h-80 flex-col", className)}>
      <label className="relative m-2 mb-1 block shrink-0">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" aria-hidden />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            // Enter picks the first match.
            if (e.key === "Enter" && query && groups[0]?.emoji[0]) {
              e.preventDefault();
              pick(groups[0].emoji[0]);
            }
          }}
          placeholder="Search emoji"
          aria-label="Search emoji"
          autoComplete="off"
          className="h-10 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] pl-8 pr-3 text-sm text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--highlight)] focus:outline-none md:h-9"
        />
      </label>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain p-2 pt-1">
        {groups.map((g) => (
          <div key={g.name}>
            <p className="px-1 pb-1 text-[13px] font-semibold text-[var(--text-muted)]">{g.name}</p>
            {g.emoji.length === 0 ? (
              <p className="px-1 py-3 text-sm text-[var(--text-muted)]">Nothing matches "{query}". Try another word.</p>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(2.25rem,1fr))] gap-0.5">
                {g.emoji.map((e) => (
                  <button key={e} type="button" aria-label={e} title={customName(e) ? e : undefined} onClick={() => pick(e)} className={cell}>
                    <EmojiGlyph e={e} className="h-6 w-6 object-contain" />
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
