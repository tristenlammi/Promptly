import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, MessagesSquare, Phone, SlidersHorizontal, SquarePen } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { Navigate, useLocation, useMatch, useNavigate } from "react-router-dom";

import { roomsApi, type MediaItem, type RoomUser } from "@/api/rooms";
import { useAskPage } from "@/components/ask/context";
import { useOwnBar } from "@/components/frame/dockState";
import { NetworkStatusToast } from "@/components/layout/NetworkStatusToast";
import { InstallFromLink } from "@/components/pwa/InstallFromLink";
import { Button } from "@/components/shared/Button";
import { EmptyState } from "@/components/shared/EmptyState";
import { SearchField } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { ListDetail } from "@/components/shared/ListDetail";
import { PageHeader } from "@/components/shared/PageHeader";
import { SkeletonAvatarRows } from "@/components/shared/Skeleton";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useRecordOpen } from "@/hooks/useRecordOpen";
import { useCallStore } from "@/rtc/call/store";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { readAll } from "./apps/actions";
import { AppsRow } from "./apps/AppsRow";
import { AppsSheet } from "./apps/AppsSheet";
import { appMode, connected, OWN, several } from "./apps/model";
import { SameCard } from "./apps/Same";
import { ROOMS_ASK } from "./ask";
import { BOOTSTRAP_KEY, findRoom, totals, upsertRoom } from "./cache";
import { chatList, chatOf } from "./chats";
import { Chat } from "./components/Chat";
import { CallDetail, CallsPage, NewCallSheet } from "./components/Calls";
import { ChatList } from "./components/ChatList";
import { Hints } from "./components/Hints";
import { NewChat } from "./components/NewChat";
import { SearchResults } from "./components/Search";
import { ShareIn } from "./components/ShareIn";
import { setIncomingShare, useIncomingShare } from "./incomingShare";
import { useRoomsEvents } from "./live";
import { startOutbox } from "./outbox";
import { useOver } from "./over";
import { usePresence } from "./presence";
import "./rooms.css";
import { useRoomsStore } from "./store";
import { useMyLive, useSendWhere } from "./whereabouts";

/** Rooms' own colour: only its icon wears it. */
export const ROOMS_ACCENT = "#5865F2";
const LAST_ROOM_KEY = "rooms:last-room";

function lastRoom(): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(LAST_ROOM_KEY) ?? "null") as unknown;
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

/** The phone's visible area: keeps the message box above the keyboard. */
function useVisualViewport(enabled: boolean) {
  const [vv, setVv] = useState<{ h: number; top: number } | null>(null);
  useEffect(() => {
    const v = window.visualViewport;
    if (!enabled || !v) {
      setVv(null);
      return;
    }
    const on = () => setVv({ h: v.height, top: v.offsetTop });
    on();
    v.addEventListener("resize", on);
    v.addEventListener("scroll", on);
    return () => {
      v.removeEventListener("resize", on);
      v.removeEventListener("scroll", on);
    };
  }, [enabled]);
  return vv;
}

/**
 * ``/rooms/*``: Promptly Rooms, the family's messenger. One list of chats
 * (people and groups), and the one that's open beside it, or over it on a
 * phone. As the installed Rooms app (own manifest, scope ``/rooms/``) there's
 * nothing of Promptly around it; inside Promptly it's ``embedded``: a page in
 * the frame, whose bar makes way for the message box while a chat is open.
 */
export function RoomsApp({ embedded = false }: { embedded?: boolean } = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const phone = useIsMobile();
  const roomId = useMatch("/rooms/r/:roomId")?.params.roomId ?? null;
  const callKey = useMatch("/rooms/calls/:callKey")?.params.callKey ?? null;
  const onCalls = location.pathname.startsWith("/rooms/calls");
  // On a phone the message box takes the bar's place.
  useOwnBar(phone && !!roomId);
  useAskPage(ROOMS_ASK);
  useRecordOpen("room", roomId);
  const { data: b, isError, refetch } = useQuery({ queryKey: BOOTSTRAP_KEY, queryFn: roomsApi.bootstrap, staleTime: 30_000 });
  const missed = useCallStore((s) => s.missed);
  const vv = useVisualViewport(phone && !embedded);

  const over = useOver();
  const inQuiet = over.params.get("list") === "quiet";
  const inList = inQuiet ? "?list=quiet" : "";
  const appsParam = b?.apps ? over.params.get("apps") : null;
  const [q, setQ] = useState("");
  const [newChat, setNewChat] = useState<{ with?: RoomUser[] } | null>(null);
  const [newCall, setNewCall] = useState(false);

  // Where you are goes along while you share it, whichever chat is open.
  const myLive = useMyLive();
  useSendWhere(myLive.length > 0);

  useRoomsEvents(roomId);
  // Messages that were still waiting to go when the page last closed.
  const meId = b?.me.id ?? null;
  useEffect(() => (meId ? startOutbox(meId, qc) : undefined), [meId, qc]);
  // "Dad is writing" lapses.
  useEffect(() => {
    const t = window.setInterval(() => useRoomsStore.getState().sweepTyping(), 1000);
    return () => window.clearInterval(t);
  }, []);
  useBadge(totals(b).total);

  // "Share → P Rooms" from another app: the service worker left it for us
  // (``?shared=1``). Take it, then ask which chat it's for.
  const incoming = useIncomingShare();
  useEffect(() => {
    const here = new URLSearchParams(window.location.search);
    if (here.get("shared") !== "1") return;
    here.delete("shared");
    const rest = here.toString();
    window.history.replaceState(window.history.state, "", window.location.pathname + (rest ? `?${rest}` : "") + window.location.hash);
    void import("@/lib/shareTargetStash")
      .then(({ takeShared }) => takeShared("rooms"))
      .then((got) => setIncomingShare(got.files, got.text))
      .catch(() => undefined);
  }, []);

  // An address from before (a notification, a link): a voice room that was
  // put away opens its group's chat.
  const known = !!findRoom(b, roomId);
  const [lost, setLost] = useState<string | null>(null);
  useEffect(() => {
    if (!b || !roomId || known) return;
    let on = true;
    roomsApi.where(roomId).then(
      (id) => {
        if (!on) return;
        if (id !== roomId) navigate(`/rooms/r/${id}${location.search}`, { replace: true });
        else void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      },
      () => on && setLost(roomId),
    );
    return () => {
      on = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- asked once per address
  }, [!!b, roomId, known]);

  useEffect(() => {
    if (!roomId || !known) return;
    try {
      localStorage.setItem(LAST_ROOM_KEY, JSON.stringify(roomId));
    } catch {
      /* storage blocked */
    }
  }, [roomId, known]);

  const list = useMemo(() => chatList(b, roomId), [b, roomId]);
  const chat = useMemo(() => chatOf(b, roomId), [b, roomId]);
  const order = useMemo(() => [...list.pinned, ...list.rest], [list]);

  // On a computer something is always open: the last one, else the newest.
  const idle = !!b && !phone && !roomId && !onCalls;
  useEffect(() => {
    if (!idle || !b) return;
    const last = lastRoom();
    const to = (last && findRoom(b, last)?.room.id) || order[0]?.id;
    // With what is laid over it: a notification may open "Your chat apps".
    if (to) navigate(`/rooms/r/${to}${window.location.search}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as it becomes idle
  }, [idle]);

  // Alt+↑ and Alt+↓: the chat above and below (on a computer).
  useEffect(() => {
    if (phone || !order.length) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
      e.preventDefault();
      const here = chatOf(b, roomId)?.id;
      const at = order.findIndex((c) => c.id === here);
      const next = e.key === "ArrowUp" ? (at <= 0 ? order.length - 1 : at - 1) : (at + 1) % order.length;
      navigate(`/rooms/r/${order[next].id}`);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phone, order, b, roomId, navigate]);

  const openChat = useCallback((id: string) => navigate(`/rooms/r/${id}${inList}`), [navigate, inList]);
  const openPerson = async (id: string) => {
    try {
      const room = await roomsApi.openDm([id]);
      upsertRoom(qc, room);
      openChat(room.id);
    } catch (err) {
      toast.error(apiErrorMessage(err, "That chat couldn't be opened. Try again."));
    }
  };
  const openMessage = (room: string, seq: number) => {
    useRoomsStore.getState().requestJump(room, seq);
    openChat(room);
  };

  // "New message" from Promptly's search box.
  useEffect(() => {
    if (location.pathname !== "/rooms/new") return;
    navigate("/rooms/", { replace: true });
    setNewChat({});
  }, [location.pathname, navigate]);

  const callsOn = b?.voice_available === true;
  if (["/rooms", "/rooms/dm", "/rooms/dm/"].includes(location.pathname)) return <Navigate replace to={{ pathname: "/rooms/", search: location.search, hash: location.hash }} />;
  // Calls are off for you.
  if (onCalls && b && !callsOn) return <Navigate replace to="/rooms/" />;

  let rows: ReactNode;
  if (!b) {
    rows = isError ? <EmptyState title="Rooms can't be reached" action={<Button onClick={() => void refetch()}>Try again</Button>} className="mt-10" /> : <SkeletonAvatarRows count={7} className="px-4 pt-3" label="Loading your chats" />;
  } else if (q.trim() && !inQuiet) {
    rows = <SearchResults b={b} q={q} onChat={openChat} onPerson={(id) => void openPerson(id)} onMessage={openMessage} onPhoto={(p: MediaItem) => openMessage(p.room_id, p.seq)} />;
  } else if (inQuiet) {
    rows = list.quiet.length ? <ChatList b={b} pinned={[]} rest={list.quiet} openId={roomId} search={inList} /> : <EmptyState title="Nothing in Quiet" description="Busy groups and whatever you make quiet gather here." className="mt-10" />;
  } else if (!order.length && several(b) && [OWN, ...connected(b).map((a) => a.id)].every((a) => appMode(b, a) === "hide")) {
    rows = <EmptyState title="Every app is hidden" description="Tap an icon above to bring its chats back." className="mt-10" />;
  } else if (!order.length && !list.quiet.length) {
    rows = (
      <EmptyState
        icon={<MessagesSquare className="h-5 w-5" />}
        title="Your chats will be here"
        description="Write to one person, or start a group for the family. Only the people in a chat can read it."
        action={
          <Button variant="primary" onClick={() => setNewChat({})}>
            Start a chat
          </Button>
        }
        className="mt-10"
      />
    );
  } else {
    rows = (
      <>
        <SameCard b={b} />
        <ChatList b={b} pinned={list.pinned} rest={list.rest} quiet={list.quiet} openId={roomId} onQuiet={() => over.open("list", "quiet")} />
        <Hints />
      </>
    );
  }

  const detail =
    !b || (!roomId && !onCalls) ? null : onCalls ? (
      callKey ? (
        <CallDetail key={callKey} b={b} callKey={callKey} onBack={() => navigate("/rooms/calls")} />
      ) : (
        <CallsPage b={b} onNewCall={() => setNewCall(true)} />
      )
    ) : chat && roomId ? (
      <Chat key={chat.rooms.length > 1 ? chat.key : roomId} b={b} chat={chat} roomId={roomId} phone={phone} />
    ) : lost === roomId ? (
      <EmptyState title="This chat isn't here any more" description="It was deleted, or you're not in it." action={<Button onClick={() => navigate("/rooms/")}>Your chats</Button>} className="m-auto" />
    ) : null;

  const style: CSSProperties = !embedded && vv ? { position: "fixed", left: 0, right: 0, top: vv.top, height: vv.h } : {};
  return (
    <div style={style} className={cn("rm bg-[var(--bg)] text-[var(--text)]", embedded ? "h-full min-h-0" : "pl-safe pr-safe", !embedded && !vv && "h-[100dvh]")}>
      <main id={embedded ? undefined : "main"} data-toast-anchor className="h-full min-h-0">
        <ListDetail
          label="Your chats"
          detailLabel={onCalls ? "Calls" : "Chat"}
          listWidth="clamp(280px, 30%, 356px)"
          open={!!roomId || onCalls}
          onBack={() => navigate(callKey ? "/rooms/calls" : `/rooms/${inList}`)}
          list={
            <>
              <div className="rm-top">
                {inQuiet ? (
                  <PageHeader
                    title={
                      <span className="-ml-2 flex items-center gap-1">
                        <IconButton label="Back to all chats" icon={ArrowLeft} onClick={() => (phone && !roomId ? over.close("list") : navigate(roomId ? `/rooms/r/${roomId}` : "/rooms/"))} />
                        Quiet
                      </span>
                    }
                    end={
                      b && list.quiet.some((c) => c.quiet || c.unread) ? (
                        <Button size="sm" onClick={() => void readAll(qc, list.quiet)}>
                          Mark all read
                        </Button>
                      ) : undefined
                    }
                  />
                ) : (
                <PageHeader
                  title="Rooms"
                  end={
                    <>
                      {b?.apps && <IconButton label="Your chat apps" icon={SlidersHorizontal} onClick={() => over.open("apps", "1")} />}
                      {callsOn && <IconButton label="Calls" icon={Phone} count={missed} counted="missed" active={onCalls} onClick={() => navigate("/rooms/calls")} />}
                      <IconButton label="New chat" icon={SquarePen} onClick={() => setNewChat({})} />
                    </>
                  }
                />
                )}
                {!inQuiet && (
                  <div className="px-4 pb-2">
                    <SearchField value={q} onChange={setQ} label="Search people, messages and photos" placeholder={several(b) ? "Search every app" : "Search"} />
                  </div>
                )}
                {b && !inQuiet && !q.trim() && <AppsRow b={b} />}
                {b && !inQuiet && connected(b).filter((a) => a.account?.state === "asks").map((a) => (
                  <p key={a.id} className="rm-again" role="status">
                    <span>{a.name} needs you to sign in again</span>
                    <Button size="sm" onClick={() => over.open("apps", a.id)}>
                      Sign in
                    </Button>
                  </p>
                ))}
                {b && !inQuiet && connected(b).filter((a) => a.account?.partly).map((a) => (
                  <p key={a.id} className="rm-again" role="status">
                    <span>
                      {a.name}: {a.account!.partly}
                    </span>
                  </p>
                ))}
              </div>
              {rows}
            </>
          }
          detail={detail}
          empty={<EmptyState icon={<MessagesSquare className="h-5 w-5" />} title="No chat open" description="Choose one, or start a new one." className="h-full justify-center" />}
        />
      </main>
      {/* Somebody's chats of several apps are open together. */}
      {roomId && (chat && chat.rooms.length > 1 ? chat.rooms.map((r) => r.id) : [roomId]).map((id, i) => <Here key={id} roomId={id} nth={i} />)}
      {b && incoming && incoming.roomId === null && <ShareIn share={incoming} b={b} />}
      {b && (
        <NewChat
          b={b}
          open={!!newChat}
          start={newChat?.with}
          onClose={() => setNewChat(null)}
          onOpen={(id) => {
            setNewChat(null);
            openChat(id);
          }}
        />
      )}
      {b?.apps && <AppsSheet b={b} open={!!appsParam} start={appsParam} onClose={() => over.close("apps")} />}
      {b && callsOn && <NewCallSheet open={newCall} onClose={() => setNewCall(false)} b={b} />}
      {!embedded && (
        <>
          <InstallFromLink appName="Promptly Rooms" iconSrc="/item-icons/rooms-192.png" description="Chat with your family and friends, as an app of its own." />
          <NetworkStatusToast />
        </>
      )}
    </div>
  );
}

/** Tells the server that this chat is open here. */
function Here({ roomId, nth }: { roomId: string; nth: number }) {
  usePresence(roomId, nth);
  return null;
}

/** New messages in the window's title and on the app's icon. */
function useBadge(total: number) {
  useEffect(() => {
    const before = document.title;
    return () => {
      document.title = before;
      const nav = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
      void nav.clearAppBadge?.().catch(() => undefined);
    };
  }, []);
  useEffect(() => {
    document.title = total > 0 ? `(${total > 99 ? "99+" : total}) Rooms` : "Rooms";
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    try {
      if (total > 0) void nav.setAppBadge?.(total).catch(() => undefined);
      else void nav.clearAppBadge?.().catch(() => undefined);
    } catch {
      /* not supported */
    }
  }, [total]);
}
