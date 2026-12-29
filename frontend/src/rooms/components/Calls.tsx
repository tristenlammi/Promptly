/**
 * Calls: your call history (missed ones in red, those you haven't seen in
 * bold) with a button on every row to call back, each call's own page, and
 * a picker to call somebody.
 *
 * Calls ring through ``calls`` (``rtc/call/actions.ts``). Opening the page
 * clears the missed-calls badge on every device (``POST /calls/missed/seen``);
 * the rows you hadn't seen stay bold until you leave it.
 */
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { Loader2, MessageSquare, Phone, PhoneCall, PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing, Trash2, Video } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";

import { CALL_HISTORY_KEY, dmCallsApi, type CallablePerson, type CallHistoryEntry, type CallHistoryPage, type CallMedia } from "@/api/dmCalls";
import type { Bootstrap, RoomUser } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Dialog } from "@/components/shared/Dialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { SearchField } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { ListRow } from "@/components/shared/ListRow";
import { PageHeader } from "@/components/shared/PageHeader";
import { SkeletonAvatarRows } from "@/components/shared/Skeleton";
import { calls } from "@/rtc/call/actions";
import { setMissed } from "@/rtc/call/live";
import { useCallStore } from "@/rtc/call/store";
import { CALL_GREEN } from "@/rtc/call/ui/bits";
import { historyWords } from "@/rtc/call/words";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { userName } from "../cache";
import { chatOf, nameList } from "../chats";
import { dayLabel, shortWhen, timeOf } from "../format";
import { ChatFace, UserAvatar } from "./ui";

type Users = Record<string, RoomUser>;

// ------------------------------------------------------------------ data

type HistoryData = InfiniteData<CallHistoryPage, string | null>;

export function useCallHistory(enabled = true) {
  return useInfiniteQuery({
    queryKey: CALL_HISTORY_KEY,
    queryFn: ({ pageParam }) => dmCallsApi.history(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    staleTime: 15_000,
    enabled,
  });
}

function flatten(data: InfiniteData<CallHistoryPage, unknown> | undefined): { entries: CallHistoryEntry[]; users: Users } {
  const entries: CallHistoryEntry[] = [];
  const users: Users = {};
  const seen = new Set<string>();
  for (const p of data?.pages ?? []) {
    Object.assign(users, p.users);
    for (const e of p.calls) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      entries.push(e);
    }
  }
  return { entries, users };
}

/** Several calls in a row with the same people, all missed or all not,
 *  on the same day, are one row: "Ben (3)". */
interface CallGroup {
  key: string;
  entries: CallHistoryEntry[];
}

function groupCalls(entries: CallHistoryEntry[]): CallGroup[] {
  const out: CallGroup[] = [];
  for (const e of entries) {
    const last = out[out.length - 1];
    const head = last?.entries[0];
    if (
      head &&
      !head.live &&
      !e.live &&
      head.room_id === e.room_id &&
      (head.outcome === "missed") === (e.outcome === "missed") &&
      dayLabel(head.started_at) === dayLabel(e.started_at)
    ) {
      last.entries.push(e);
    } else {
      out.push({ key: e.id, entries: [e] });
    }
  }
  return out;
}

/** The name of a call's other side: a person, or a group. */
export function callTitle(e: Pick<CallHistoryEntry, "group" | "name" | "who" | "room_id">, users: Users, b?: Bootstrap): string {
  const chat = e.group ? chatOf(b, e.room_id) : null;
  if (chat) return chat.title;
  if (e.group && e.name) return e.name;
  const names = e.who.map((id) => userName(users, id));
  if (!names.length) return "Just you";
  return names.length <= 3 ? nameList(names) : `${names.slice(0, 2).join(", ")} and ${names.length - 2} others`;
}

/** Take calls out of the cached history at once (the server is told too). */
function dropFromCache(qc: ReturnType<typeof useQueryClient>, ids: Set<string>): void {
  qc.setQueryData<HistoryData>(CALL_HISTORY_KEY, (d) =>
    d ? { ...d, pages: d.pages.map((p) => ({ ...p, calls: p.calls.filter((c) => !ids.has(c.id)) })) } : d,
  );
}

async function removeCalls(qc: ReturnType<typeof useQueryClient>, ids: string[]): Promise<boolean> {
  dropFromCache(qc, new Set(ids));
  try {
    await Promise.all(ids.map((id) => dmCallsApi.hide(id)));
    toast.success(ids.length === 1 ? "Removed from your call history" : `Removed ${ids.length} calls from your call history`);
    return true;
  } catch (err) {
    toast.error(apiErrorMessage(err, "Couldn't remove it. Try again."));
    void qc.invalidateQueries({ queryKey: CALL_HISTORY_KEY });
    return false;
  }
}

/** While the Calls tab is open and in front: the badge's calls are seen. Only once the
 *  list is in: asked for at the same moment, "seen" could reach the server first, and the
 *  list then came back with nothing marked new (no bold, no red) for calls you hadn't seen. */
function useSeeMissed(active: boolean) {
  const missed = useCallStore((s) => s.missed);
  useEffect(() => {
    if (!active) return;
    let busy = false;
    const see = () => {
      if (busy || document.visibilityState !== "visible" || useCallStore.getState().missed <= 0) return;
      busy = true;
      dmCallsApi
        .seen()
        .then(setMissed, () => undefined)
        .finally(() => {
          busy = false;
        });
    };
    see();
    document.addEventListener("visibilitychange", see);
    window.addEventListener("focus", see);
    return () => {
      document.removeEventListener("visibilitychange", see);
      window.removeEventListener("focus", see);
    };
  }, [active, missed]);
}

/** Start a call to a conversation from the history (rings it, or joins its live call). */
function callBack(e: CallHistoryEntry, media: CallMedia): void {
  void calls.start(e.room_id, media);
}

// ------------------------------------------------------------------ bits

function CallAvatar({ b, e, users, size }: { b: Bootstrap; e: Pick<CallHistoryEntry, "who" | "room_id" | "group">; users: Users; size: number }) {
  const chat = e.group ? chatOf(b, e.room_id) : null;
  return chat ? <ChatFace b={b} chat={chat} size={size} /> : <UserAvatar user={users[e.who[0]]} size={size} />;
}

function DirectionIcon({ e, className }: { e: CallHistoryEntry; className?: string }) {
  const Icon =
    e.outcome === "missed"
      ? PhoneMissed
      : e.outcome === "live"
        ? PhoneCall
        : e.outcome === "cancelled"
          ? PhoneOff
          : e.direction === "outgoing"
            ? PhoneOutgoing
            : PhoneIncoming;
  return <Icon className={cn("h-3.5 w-3.5 shrink-0", className)} aria-hidden />;
}

function CallBackButton({ e, title }: { e: CallHistoryEntry; title: string }) {
  const video = e.media === "video";
  return <IconButton label={e.can_call ? `${video ? "Video call" : "Call"} ${title}` : `You can't call ${title} from here`} icon={video ? Video : Phone} disabled={!e.can_call} onClick={() => callBack(e, e.media)} data-testid="calls-call-back" />;
}

// ------------------------------------------------------------------ the list

export function CallsPage({ b, onNewCall }: { b: Bootstrap; onNewCall: () => void }) {
  const qc = useQueryClient();
  const q = useCallHistory();
  const [filter, setFilter] = useState<"all" | "missed">("all");
  useSeeMissed(q.isSuccess);

  const { entries, users } = useMemo(() => flatten(q.data), [q.data]);
  const allUsers = useMemo(() => ({ ...users, ...b.users }), [users, b.users]);
  const groups = useMemo(() => groupCalls(filter === "missed" ? entries.filter((e) => e.outcome === "missed") : entries), [entries, filter]);

  // More pages as you reach the bottom.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !q.hasNextPage) return;
    const io = new IntersectionObserver((xs) => {
      if (xs.some((x) => x.isIntersecting) && !q.isFetchingNextPage) void q.fetchNextPage();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [q, q.hasNextPage, q.isFetchingNextPage]);

  const clearAll = async () => {
    if (
      !(await confirm({
        title: "Clear your call history?",
        message: "This removes every call from your list. Nobody else's list changes.",
        confirmLabel: "Clear history",
        danger: true,
      }))
    )
      return;
    qc.setQueryData<HistoryData>(CALL_HISTORY_KEY, (d) => (d ? { ...d, pages: d.pages.map((p) => ({ ...p, calls: p.calls.filter((c) => c.live) })) } : d));
    try {
      await dmCallsApi.clearHistory();
      toast.success("Call history cleared");
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't clear it. Try again."));
    }
    void qc.invalidateQueries({ queryKey: CALL_HISTORY_KEY });
  };

  let body: ReactNode;
  if (q.isLoading) body = <SkeletonAvatarRows count={6} label="Loading your calls" />;
  else if (q.isError) body = <EmptyState title="Your calls can't be loaded" action={<Button onClick={() => void q.refetch()}>Try again</Button>} />;
  else if (!groups.length)
    body =
      filter === "missed" && entries.length > 0 ? (
        <EmptyState icon={<PhoneMissed className="h-5 w-5" />} title="No missed calls" />
      ) : (
        <EmptyState icon={<Phone className="h-5 w-5" />} title="No calls yet" description="Call somebody from their chat, or with the button above. In a group a call doesn't ring: whoever has time joins." />
      );
  else
    body = (
      <ul data-testid="calls-list" aria-label="Calls">
        {groups.map((g) => (
          <li key={g.key}>
            <CallRow b={b} g={g} users={allUsers} />
          </li>
        ))}
      </ul>
    );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="Calls"
        sections={[
          { value: "all", label: "All" },
          { value: "missed", label: "Missed" },
        ]}
        section={filter}
        onSection={setFilter}
        more={[{ label: "Clear the history", icon: Trash2, danger: true, disabled: !entries.length, onSelect: () => void clearAll() }]}
        action={{ label: "Call somebody", icon: PhoneCall, onClick: onNewCall }}
      />
      <div className="promptly-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-24">
        <div className="mx-auto max-w-2xl">
          {body}
          <div ref={sentinel} aria-hidden className="h-px" />
          {q.isFetchingNextPage && <SkeletonAvatarRows count={2} label="Loading more calls" />}
        </div>
      </div>
    </div>
  );
}

function CallRow({ b, g, users }: { b: Bootstrap; g: CallGroup; users: Users }) {
  const e = g.entries[0];
  const w = historyWords(e);
  const title = callTitle(e, users, b);
  const isNew = g.entries.some((x) => x.new);
  const n = g.entries.length;
  return (
    <div data-testid="calls-row" data-missed={w.missed ? "true" : undefined} data-new={isNew ? "true" : undefined}>
      <ListRow
        to={`/rooms/calls/${g.key}`}
        leading={<CallAvatar b={b} e={e} users={users} size={44} />}
        title={
          <span className={cn(w.missed && "text-[var(--danger)]", isNew && "font-bold")}>
            {title}
            {n > 1 && <span className="font-normal"> ({n})</span>}
          </span>
        }
        subtitle={
          <span className={cn(w.missed && "text-[var(--danger)]")}>
            <DirectionIcon e={e} className="mr-1.5 inline align-[-2px]" />
            {w.text}
            {w.detail ? `, ${w.detail}` : ""}
          </span>
        }
        trailing={shortWhen(e.started_at)}
        action={
          e.live ? (
            <Button size="sm" onClick={() => void calls.start(e.room_id, e.media)} style={{ background: CALL_GREEN, color: "#fff" }}>
              Join
            </Button>
          ) : (
            <CallBackButton e={e} title={title} />
          )
        }
      />
    </div>
  );
}

// ------------------------------------------------------------------ one call

export function CallDetail({ b, callKey, onBack }: { b: Bootstrap; callKey: string; onBack: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const q = useCallHistory();
  useSeeMissed(q.isSuccess);
  const { entries, users } = useMemo(() => flatten(q.data), [q.data]);
  const allUsers = useMemo(() => ({ ...users, ...b.users }), [users, b.users]);
  const group = useMemo(() => groupCalls(entries).find((g) => g.key === callKey || g.entries.some((x) => x.id === callKey)) ?? null, [entries, callKey]);
  const e = group?.entries[0] ?? null;

  // Not loaded yet: page on until it turns up (an old call opened by its link).
  useEffect(() => {
    if (!e && q.hasNextPage && !q.isFetchingNextPage && !q.isLoading) void q.fetchNextPage();
  }, [e, q]);

  const header = <PageHeader title="Call" onBack={onBack} backLabel="Back to calls" />;

  if (!e) {
    const waiting = q.isLoading || q.isFetchingNextPage || q.hasNextPage;
    return (
      <div className="flex h-full min-h-0 flex-col">
        {header}
        {waiting ? <SkeletonAvatarRows count={4} className="px-5" label="Loading the call" /> : <EmptyState icon={<Phone className="h-5 w-5" />} title="This call isn't in your history" description="It may have been removed." action={<Button onClick={onBack}>Back to calls</Button>} className="mt-10" />}
      </div>
    );
  }

  const title = callTitle(e, allUsers, b);
  const ids = new Set(group!.entries.map((x) => x.id));
  // Every call you have with these people (loaded so far), newest first.
  const withThem = entries.filter((x) => x.room_id === e.room_id);
  const live = withThem.find((x) => x.live) ?? null;
  const why = e.can_call ? null : e.group ? "You're not in this group any more." : "You can't call each other here.";
  const removeGroup = async () => {
    if (await removeCalls(qc, [...ids])) navigate("/rooms/calls", { replace: true });
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="call-detail">
      {header}
      <div className="promptly-scroll min-h-0 flex-1 overflow-y-auto px-4 pb-24">
        <div className="mx-auto flex max-w-xl flex-col items-center gap-3 pb-6 pt-4 text-center">
          <CallAvatar b={b} e={e} users={allUsers} size={88} />
          <div>
            <p className="text-lg font-semibold">{title}</p>
            {e.group && <p className="ui-small">{nameList(e.who.map((id) => userName(allUsers, id)))}</p>}
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            {live ? (
              <Button leftIcon={<PhoneCall className="h-4 w-4" />} onClick={() => void calls.start(e.room_id, live.media)} style={{ background: CALL_GREEN, color: "#fff" }}>
                Join the call
              </Button>
            ) : (
              <>
                <Button variant="primary" leftIcon={<Phone className="h-4 w-4" />} disabled={!e.can_call} onClick={() => callBack(e, "audio")} data-testid="call-detail-call">
                  Call
                </Button>
                <Button leftIcon={<Video className="h-4 w-4" />} disabled={!e.can_call} onClick={() => callBack(e, "video")} data-testid="call-detail-video">
                  Video call
                </Button>
              </>
            )}
            {e.can_call && (
              <Button leftIcon={<MessageSquare className="h-4 w-4" />} onClick={() => navigate(`/rooms/r/${e.room_id}`)}>
                Message
              </Button>
            )}
          </div>
          {why && <p className="ui-small">{why}</p>}
        </div>

        <section aria-labelledby="calls-with" className="mx-auto max-w-xl">
          <h2 id="calls-with" className="ui-heading px-2 pb-1">
            {e.group ? "Calls in this group" : `Calls with ${title}`}
          </h2>
          <ul>
            {withThem.map((x, i) => {
              const w = historyWords(x);
              const day = dayLabel(x.started_at);
              const showDay = i === 0 || dayLabel(withThem[i - 1].started_at) !== day;
              return (
                <li key={x.id} data-testid="call-detail-entry">
                  {showDay && <p className="ui-small px-2 pb-1 pt-3">{day}</p>}
                  <ListRow
                    selected={ids.has(x.id)}
                    leading={<DirectionIcon e={x} className={cn("h-[18px] w-[18px]", w.missed && "text-[var(--danger)]")} />}
                    title={<span className={cn(w.missed && "text-[var(--danger)]", x.new && "font-semibold")}>{w.text}</span>}
                    subtitle={`${timeOf(x.started_at)}${w.detail ? `, ${w.detail}` : ""}${x.group && x.started_by && x.direction === "incoming" ? `, ${userName(allUsers, x.started_by)} started it` : ""}`}
                    action={
                      !x.live && (
                        <IconButton
                          label={`Remove the ${w.text.toLowerCase()} at ${timeOf(x.started_at)} from your call history`}
                          icon={Trash2}
                          onClick={() => {
                            void removeCalls(qc, [x.id]).then((ok) => {
                              if (ok && ids.has(x.id) && ids.size === 1) navigate("/rooms/calls", { replace: true });
                            });
                          }}
                        />
                      )
                    }
                  />
                </li>
              );
            })}
          </ul>
          {!e.live && (
            <div className="mt-5 flex flex-col items-center gap-1">
              <Button variant="ghost" leftIcon={<Trash2 className="h-4 w-4" />} onClick={() => void removeGroup()} data-testid="call-detail-remove">
                {ids.size === 1 ? "Remove from your history" : `Remove these ${ids.size} calls`}
              </Button>
              <p className="ui-small">Only from your list. The others keep theirs.</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ new call

export function NewCallSheet({ open, onClose, b }: { open: boolean; onClose: () => void; b: Bootstrap }) {
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setTerm(text.trim()), 200);
    return () => window.clearTimeout(t);
  }, [text]);
  useEffect(() => {
    if (!open) setText("");
  }, [open]);

  // Suggestions: the people you message one-to-one, most recent first.
  const recentIds = useMemo(() => {
    const out: string[] = [];
    for (const r of [...b.dms].sort((x, y) => (y.last_message_at ?? "").localeCompare(x.last_message_at ?? ""))) {
      if (r.kind !== "dm" || r.can_send === false) continue;
      const other = (r.members ?? []).find((id) => id !== b.me.id);
      if (other && !out.includes(other)) out.push(other);
      if (out.length >= 8) break;
    }
    return out;
  }, [b]);
  const suggestions = useQuery({
    queryKey: ["calls", "people", "ids", recentIds],
    queryFn: () => dmCallsApi.callable(recentIds),
    enabled: open && !term && recentIds.length > 0,
    staleTime: 60_000,
  });
  const found = useQuery({
    queryKey: ["calls", "people", "q", term],
    queryFn: () => dmCallsApi.people(term),
    enabled: open && !!term,
    staleTime: 30_000,
  });
  const order = new Map(recentIds.map((id, i) => [id, i]));
  const people: CallablePerson[] = term
    ? (found.data ?? [])
    : [...(suggestions.data ?? [])].sort((x, y) => (order.get(x.user.id) ?? 99) - (order.get(y.user.id) ?? 99));
  const loading = term ? found.isLoading : suggestions.isLoading && recentIds.length > 0;

  const go = (p: CallablePerson, media: CallMedia) => {
    onClose();
    void calls.startWith([p.user.id], media);
  };

  return (
    <Dialog open={open} onClose={onClose} title="Call somebody" size="md">
      <SearchField autoFocus value={text} onChange={setText} label="Who do you want to call?" placeholder="Who?" data-testid="new-call-search" />
      <div className="-mx-2 mt-2 min-h-[8rem]">
        {loading ? (
          <div className="flex justify-center p-6">
            <Loader2 className="h-5 w-5 animate-spin text-[var(--text-muted)]" aria-label="Finding people" />
          </div>
        ) : people.length === 0 ? (
          <p className="ui-small px-3 py-6 text-center">{term ? `Nobody called “${term}” that you can call.` : "Type a name."}</p>
        ) : (
          <ul aria-label="People">
            {people.map((p) => {
              const name = b.users[p.user.id]?.name || p.said || p.name;
              return (
                <li key={p.user.id} data-testid="new-call-person">
                  <ListRow
                    leading={<UserAvatar user={p.user} size={40} />}
                    title={name}
                    subtitle={name !== p.user.username ? p.user.username : undefined}
                    action={
                      <>
                        <IconButton label={`Call ${name}`} icon={Phone} onClick={() => go(p, "audio")} />
                        <IconButton label={`Video call ${name}`} icon={Video} onClick={() => go(p, "video")} />
                      </>
                    }
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
