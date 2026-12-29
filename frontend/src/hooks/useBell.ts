/**
 * The bell: one list of what's new, the same on every device
 * (``GET /api/bell``). All apps, the list itself, the count on the dock and
 * the board's "Needs you" all read this one.
 *
 * It's kept fresh by the live stream (the server says ``bell`` when something
 * came, was read elsewhere or was dealt with in its app), after your own
 * changes in an app that has lines here, on coming back to the window, and
 * every minute.
 */
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { bellApi, type Bell, type BellBack, type BellLine } from "@/api/bell";
import { apiClient } from "@/api/client";
import { badgesStale } from "@/hooks/useNavBadges";
import { subscribeRoomsStream } from "@/rooms/stream";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

export const BELL_KEY = ["bell"] as const;
const POLL_MS = 60_000;

/** Your own changes here can take a line away. */
const WRITES = /^\/?(?:api\/)?(mail|rooms|porch|calls|items|calendar|workspaces)(?:\/|$)/;
const CHANGING = new Set(["post", "put", "patch", "delete"]);
/** What can make a line of Rooms go: read or taken back, a chat muted, left or gone. */
const LESS: ReadonlySet<string> = new Set(["read", "message_delete", "space", "space_delete", "room", "room_delete"]);

let client: QueryClient | null = null;
let timer = 0;

/** Look again in a moment; several in a row are one look. */
export function bellStale(ms = 400): void {
  if (!client || timer) return;
  timer = window.setTimeout(() => {
    timer = 0;
    void client?.invalidateQueries({ queryKey: BELL_KEY });
  }, ms);
}

let watching = false;
function watchWrites(): void {
  if (watching) return;
  watching = true;
  apiClient.interceptors.response.use((res) => {
    if (CHANGING.has((res.config?.method ?? "get").toLowerCase()) && WRITES.test(res.config?.url ?? "")) bellStale(800);
    return res;
  });
}

export function useBell() {
  const signedIn = useAuthStore((s) => Boolean(s.user));
  return useQuery<Bell>({
    queryKey: BELL_KEY,
    queryFn: bellApi.get,
    enabled: signedIn,
    staleTime: 10_000,
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

export const useBellCount = () => useBell().data?.unread ?? 0;

/** What needs you, most pressing first: the board's tile. */
export function needsYou(lines: BellLine[], covered: string[] = []): BellLine[] {
  return lines.filter((l) => l.rank !== null && !(l.about && covered.includes(l.about))).sort((a, b) => a.rank! - b.rank!);
}

/** The notifications on this device of what was read or dealt with. */
async function closeNotes(tags: Set<string>): Promise<void> {
  if (!tags.size || !("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    for (const n of (await reg?.getNotifications()) ?? []) if (tags.has(n.tag) || tags.has(n.tag.split("|")[0])) n.close();
  } catch {
    // None here.
  }
}

const tagsOf = (bell: Bell | undefined) => new Set((bell?.lines ?? []).filter((l) => l.unread).flatMap((l) => [...l.tags, ...l.keys.filter((k) => /^(room|call):/.test(k))]));

/** ``/mail?open=a/b`` is where the page is now. */
export function isAt(url: string | null, at: { pathname: string; search: string }): boolean {
  if (!url) return false;
  const want = new URL(url, "http://x");
  if (want.pathname.replace(/\/$/, "") !== at.pathname.replace(/\/$/, "")) return false;
  const have = new URLSearchParams(at.search);
  return [...want.searchParams].every(([k, v]) => have.get(k) === v);
}

/** Keeps it live; once, in the dock. */
export function useBellLive(): void {
  const qc = useQueryClient();
  const signedIn = useAuthStore((s) => Boolean(s.user));
  const { data } = useBell();
  const at = useLocation();

  useEffect(() => {
    client = qc;
    watchWrites();
  }, [qc]);

  // Only a page on screen holds the stream: a browser allows few of them.
  useEffect(() => {
    if (!signedIn) return;
    let stop: (() => void) | null = null;
    const listen = () => {
      if (document.visibilityState === "hidden") {
        stop?.();
        stop = null;
      } else if (!stop) {
        stop = subscribeRoomsStream({
          onEvent: (ev) => {
            if (ev.type === "bell") {
              bellStale();
              badgesStale();
            } else if (LESS.has(ev.type)) bellStale();
          },
          onReconnect: () => bellStale(),
        });
      }
    };
    listen();
    document.addEventListener("visibilitychange", listen);
    return () => {
      document.removeEventListener("visibilitychange", listen);
      stop?.();
    };
  }, [signedIn]);

  // Read or dealt with, here or elsewhere: its notification goes too.
  const before = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!data) return;
    const now = tagsOf(data);
    void closeNotes(new Set([...before.current].filter((t) => !now.has(t))));
    before.current = now;
  }, [data]);

  // You went there: read. A room says so itself, message by message.
  const here = useMemo(() => (data?.lines ?? []).filter((l) => l.unread && l.kind !== "message" && isAt(l.url, at)).flatMap((l) => l.keys), [data, at]);
  const asked = useRef("");
  useEffect(() => {
    const keys = here.join();
    if (!keys || keys === asked.current || document.visibilityState === "hidden") return;
    asked.current = keys;
    void bellApi.read(here).then(
      (next) => qc.setQueryData(BELL_KEY, next),
      () => undefined,
    );
  }, [here, qc]);
}

/** What can be done with the lines. Shows first, and goes back if it didn't work. */
export function useBellActions(onLeave?: () => void) {
  const qc = useQueryClient();
  const navigate = useNavigate();

  const change = async <T extends Bell>(show: (bell: Bell) => Bell, send: () => Promise<T>, sorry: string): Promise<T | null> => {
    await qc.cancelQueries({ queryKey: BELL_KEY });
    const was = qc.getQueryData<Bell>(BELL_KEY);
    if (was) qc.setQueryData(BELL_KEY, show(was));
    try {
      const now = await send();
      qc.setQueryData(BELL_KEY, { lines: now.lines, unread: now.unread });
      return now;
    } catch (e) {
      if (was) qc.setQueryData(BELL_KEY, was);
      toast.error(apiErrorMessage(e, sorry));
      bellStale();
      return null;
    }
  };

  const recount = (lines: BellLine[]): Bell => ({ lines, unread: lines.filter((l) => l.unread).length });
  const read = (keys: string[] | null) =>
    change(
      (b) => recount(b.lines.map((l) => (keys === null || l.keys.some((k) => keys.includes(k)) ? { ...l, unread: false } : l))),
      () => bellApi.read(keys),
      "Couldn't mark that as read.",
    );
  const back = (undo: BellBack[]) => change((b) => b, () => bellApi.unread(undo), "Couldn't undo that.");

  return {
    /** Go to the thing. */
    open(line: BellLine) {
      if (line.unread) void read(line.keys);
      const tile = line.anchor && window.location.pathname === "/today" ? document.getElementById(`today-${line.anchor}`) : null;
      if (tile) {
        onLeave?.();
        tile.scrollIntoView({ behavior: "smooth", block: "center" });
        tile.querySelector<HTMLElement>("a, button")?.focus({ preventScroll: true });
      } else if (line.url) {
        onLeave?.();
        navigate(line.url);
      }
    },
    /** One of its buttons. */
    async press(line: BellLine, action: string) {
      const done = await change((b) => recount(b.lines.filter((l) => l.id !== line.id)), () => bellApi.do(line.id, action), "That didn't work. Try again.");
      if (!done) return;
      badgesStale();
      // The app itself, if it's open, and the board.
      void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== BELL_KEY[0] && q.isActive() });
      if (done.said && action !== "room_read") toast.success(done.said);
    },
    async callBack(line: BellLine) {
      if (!line.call) return;
      if (line.unread) void read(line.keys);
      onLeave?.();
      const { calls } = await import("@/rtc/call/actions");
      void calls.start(line.call.room_id, line.call.media);
    },
    async readAll() {
      const done = await read(null);
      if (done?.undo.length) toast.success("Marked as read", { action: { label: "Undo", onClick: () => void back(done.undo) } });
    },
  };
}
