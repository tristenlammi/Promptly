import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import {
  AlarmClock, Archive, ArrowLeft, CalendarPlus, Check, CheckCheck, CheckSquare, ChevronDown, ChevronUp, Forward, Inbox, ListFilter, Loader2, Mail, MailOpen, Paperclip, Pen, Plus, Reply, ReplyAll, Search, Send, Settings, Share2, Sparkles, Star, Tag, Trash2, UserPlus, X, type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import { Link as RouterLink, useLocation, useNavigate } from "react-router-dom";

import { ShareWaysSheet } from "@/components/share/ShareWaysSheet";
import { sendInRooms } from "@/rooms/incomingShare";

import { ModelSelector } from "@/components/chat/ModelSelector";
import { ContextMenu, type ContextMenuItem } from "@/components/files/ContextMenu";
import { Skeleton } from "@/components/shared/Skeleton";
import { useBottomBarInset } from "@/components/shared/ToastViewport";
import { prefersReducedMotion } from "@/components/shared/usePresence";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { useAuthStore } from "@/store/authStore";
import { BoardButton } from "@/components/frame/BoardButton";
import { useInFrame, useOwnAsk, useOwnBar } from "@/components/frame/dockState";
import { useIsMobile } from "@/hooks/useIsMobile";
import { Sheet as SharedSheet } from "@/items/ui";
import "@/items/ui/items.css";
import { useSelectedModel } from "@/store/modelStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { mailApi, personName, shortWhen, type ListFile, type Person, type InviteAnswer, type KnownPerson, type MailAccount, type MailInvite, type Conversation, type MailLabel, type Message, type OutgoingSend, type ThreadAction, type ThreadRow } from "./api";
import { AccountPicker, AccountSheet, MailboxSheet } from "./AccountSheet";
import { AliasNotes, replyAlias, sendAsNote, useThreadAliases } from "./Aliases";
import { asParagraphs, Composer, draftId, loadDraft, type Draft } from "./Composer";
import { AttachmentViewer, DownloadButton, SaveToFiles, useSavedAttachments } from "./AttachmentViewer";
import { readComposeLink } from "./composeLink";
import { FileChips, ListFileViewer } from "./FileChips";
import { addressWith, CHIPS_FULL, CHIPS_SPLIT, layoutInUse, openInAddress, sameEmail } from "./listFiles";
import { useThreadDrag } from "./DragMove";
import { LabelPicker, LabelPill, LabelsSheet, NewLabelSheet, RuleSheet, type LabelTarget } from "./Labels";
import { labelRows, labelsInside, readFolded, saveFolded, unfolded } from "./labelTree";
import { MessageBody } from "./MessageBody";
import { EditMailboxSheet, EventSheet, MailSettingsSheet, ReminderSheet, SnoozeSheet } from "./Sheets";

const ROLES: { role: string; label: string; icon: LucideIcon }[] = [
  { role: "inbox", label: "Inbox", icon: Inbox },
  { role: "snoozed", label: "Snoozed", icon: AlarmClock },
  { role: "sent", label: "Sent", icon: Send },
  { role: "archive", label: "Archive", icon: Archive },
  { role: "trash", label: "Trash", icon: Trash2 },
];
const UNDO_MS = 5000;
const LEAVE_MS = 200;
// As many as the server takes at once.
const MAX_PICKED = 500;
const NONE: ReadonlySet<string> = new Set();
// Drafts open side by side. More than this and none of them has room.
const MAX_DRAFTS = 3;

interface Filters {
  unread: boolean;
  files: boolean;
  from: string;
  since: "" | "week" | "month" | "year";
}
const NO_FILTERS: Filters = { unread: false, files: false, from: "", since: "" };
const SINCE_DAYS = { week: 7, month: 31, year: 365 };

type ThreadPages = InfiniteData<{ threads: ThreadRow[]; next: string | null }>;
// Small enough to show the moment you ask, and take back if the mailbox says no.
const SHOWN_AT_ONCE: ReadonlySet<ThreadAction> = new Set<ThreadAction>(["star", "unstar", "read", "unread", "no_reply"]);

function flagged(row: ThreadRow, action: ThreadAction): ThreadRow {
  if (action === "star") return { ...row, starred: true };
  if (action === "unstar") return { ...row, starred: false };
  if (action === "read") return { ...row, unread: 0 };
  if (action === "unread") return { ...row, unread: Math.max(1, row.unread) };
  if (action === "no_reply") return { ...row, needs_reply: false };
  return row;
}

const SHORTCUTS: [string, string][] = [
  ["c", "Write a new email"],
  ["/", "Search"],
  ["j  k", "Next and previous conversation"],
  ["r", "Reply"],
  ["a", "Reply all"],
  ["f", "Forward"],
  ["s", "Star, or remove the star"],
  ["u", "Mark as unread and go back to the list"],
  ["e", "Archive"],
  ["#  Delete", "Move to Trash"],
  ["Ctrl+A", "Select everything in the list"],
  ["Ctrl+Enter", "Send what you're writing"],
  ["Esc", "Put away what you're writing, clear a selection, or close a conversation"],
  ["?", "Show this list"],
];

interface View {
  role: string;
  account?: string;
  label?: string;
  needsReply?: boolean;
}

const SWIPE_AT = 0.35;

interface Open {
  account_id: string;
  key: string;
}

type People = Record<string, KnownPerson>;

const idOf = (row: Open) => `${row.account_id}/${row.key}`;
const conversations = (n: number) => `${n} conversation${n === 1 ? "" : "s"}`;

/** The contact's own picture when you know them, otherwise their initial. Yours is your Promptly picture. */
function Avatar({ person, people, own = false, size = 36 }: { person: Person; people: People; own?: boolean; size?: number }) {
  const known = people[person.addr.toLowerCase()];
  const user = useAuthStore((s) => s.user);
  if (own && user?.avatar_url) return <UserAvatar name={personName(person)} avatarUrl={user.avatar_url} color="#D97757" size={size} className="shrink-0" />;
  return <UserAvatar name={known?.name || personName(person)} avatarUrl={known?.photo ?? undefined} color="#D97757" size={size} className="shrink-0" />;
}

function shownName(person: Person, people: People): string {
  return people[person.addr.toLowerCase()]?.name || personName(person);
}

export function MailApp() {
  const isMobile = useIsMobile();
  const qc = useQueryClient();
  const { data: overview, isLoading } = useQuery({ queryKey: ["mail-overview"], queryFn: mailApi.overview, refetchInterval: (q) => (q.state.data?.outgoing?.length ? 3000 : 20_000) });
  // Split (the list beside the email) or the full-width list: your choice, kept on the
  // server so it's the same on every computer. A phone is always list, then email.
  const { data: mailSettings, isLoading: settingsLoading } = useQuery({ queryKey: ["mail-settings"], queryFn: mailApi.settings, retry: 1 });
  const full = layoutInUse(mailSettings?.layout, isMobile) === "full";
  const fullNow = useRef(full);
  fullNow.current = full;
  const navigate = useNavigate();
  const [view, setView] = useState<View>({ role: "inbox" });
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<Open | null>(null);
  // What you're writing: several at once, one open and the rest minimised along the bottom.
  const [drafts, setDrafts] = useState<{ id: string; n: number; draft: Draft }[]>([]);
  const [activeDraft, setActiveDraft] = useState<string | null>(null);
  const draftsNow = useRef(drafts);
  draftsNow.current = drafts;
  const draftCount = useRef(0);
  const [selectMode, setSelectMode] = useState(false);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [help, setHelp] = useState(false);
  const [adding, setAdding] = useState(false);
  const [managing, setManaging] = useState(false);
  const [labelsOpen, setLabelsOpen] = useState(false);
  const [folded, setFolded] = useState(readFolded);
  const [menu, setMenu] = useState<{ row: ThreadRow; x: number; y: number } | null>(null);
  const [placeMenu, setPlaceMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  // Picked with Ctrl or Shift, to act on together. What's left the list drops out by itself.
  const [picked, setPicked] = useState<ReadonlySet<string>>(NONE);
  const anchor = useRef<string | null>(null);
  const [labelling, setLabelling] = useState<LabelTarget[] | null>(null);
  const [ruleFor, setRuleFor] = useState<LabelTarget | null>(null);
  const [snoozing, setSnoozing] = useState<Open[] | null>(null);
  const [editing, setEditing] = useState<MailAccount | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // An attachment opened from its name on the list, with the same email's others.
  const [viewing, setViewing] = useState<{ files: ListFile[]; start: number } | null>(null);
  // Full list: the email you just closed, so you can see where you were.
  const [lastOpen, setLastOpen] = useState<string | null>(null);
  const panel = useRef<HTMLElement>(null);
  const hidden = useRef(new Set<string>());
  // Closing up before it's gone, so the list settles rather than jumps.
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const [hiddenTick, setHiddenTick] = useState(0);
  const leavingTimers = useRef(new Map<string, number>());
  const [naming, setNaming] = useState<ThreadRow[] | null>(null);
  const accounts = useMemo(() => overview?.accounts ?? [], [overview]);
  const location = useLocation();
  const undoTimer = useRef<number | null>(null);
  const undoToast = useRef<string | null>(null);
  // Archived or binned and still inside the undo time: one run, one notice.
  const away = useRef<{ action: "archive" | "trash"; rows: Open[]; last: Open[]; timer: number; shown: string } | null>(null);
  // Notices sit above the Ask bar (and the folders bar under it on the
  // list) on a phone, not over them.
  const inFrame = useInFrame();
  useBottomBarInset(open || inFrame ? 60 : 116, isMobile);
  useOwnBar(isMobile && accounts.length > 0);
  useOwnAsk(accounts.length > 0);
  // Moves still inside their undo time, by conversation: call one to send it now.
  const waiting = useRef(new Map<string, (closing?: boolean) => void>());
  const [prefill, setPrefill] = useState<string | null>(null);
  const [eventFor, setEventFor] = useState<(Open & { subject: string }) | null>(null);
  const [remindFor, setRemindFor] = useState<(Open & { subject: string }) | null>(null);
  const labels = useMemo(() => overview?.labels ?? [], [overview]);

  /** Start writing, or go back to what you'd started: one draft per email you're answering. */
  const write = useCallback((d: Draft) => {
    const id = draftId(d);
    const has = draftsNow.current.some((x) => x.id === id);
    if (!has && draftsNow.current.length >= MAX_DRAFTS) {
      toast.info("That's three on the go. Send or close one first.");
      return;
    }
    draftCount.current += 1;
    const n = draftCount.current;
    if (!has) setDrafts((v) => [...v, { id, n, draft: d }]);
    // Already open, and this one arrives with words in it: those are what you asked for.
    else if (d.html) setDrafts((v) => v.map((x) => (x.id === id ? { id, n, draft: d } : x)));
    setActiveDraft(id);
  }, []);
  const closeDraft = useCallback((id: string) => {
    setDrafts((v) => v.filter((x) => x.id !== id));
    setActiveDraft((a) => (a === id ? null : a));
  }, []);
  // A reply is written in the conversation it answers, next to the newest email, unless you
  // chose its own window in Mail settings. Phones keep the sheet over the email.
  const inlineReplies = !isMobile && mailSettings?.reply_in !== "window";
  // The ones you've taken out of their conversation, into a window.
  const [popped, setPopped] = useState<ReadonlySet<string>>(new Set());
  const openKey = open?.key;
  const inPlace = (d: { id: string; draft: Draft }) => inlineReplies && !!openKey && !popped.has(d.id) && d.draft.thread_key === openKey && Boolean(d.draft.reply_to || d.draft.forward_of);
  // The draft the dock has open. One written in the conversation isn't the dock's.
  const dockActive = drafts.some((d) => d.id === activeDraft && !inPlace(d)) ? activeDraft : null;
  // A draft changes place when you open another email, or come back to the one it answers.
  // The box it was in saves its words as it goes: carry them over. Nothing written, and
  // you've left the conversation: there's nothing to keep along the bottom.
  const placed = useRef(new Map<string, boolean>());
  // Attachments aren't saved with the words, so the box hands them over as it goes.
  const carried = useRef(new Map<string, Partial<Draft>>());
  useEffect(() => {
    const next = new Map(drafts.map((d) => [d.id, inPlace(d)]));
    const moved = drafts.filter((d) => placed.current.has(d.id) && placed.current.get(d.id) !== next.get(d.id));
    placed.current = next;
    for (const d of moved) {
      const kept = carried.current.get(d.id) ?? {};
      carried.current.delete(d.id);
      const saved = loadDraft(d.draft);
      const written = popped.has(d.id) || Object.keys(saved).length > 0 || (kept.files?.length ?? 0) + (kept.fromFiles?.length ?? 0) > 0;
      const leftBehind = !next.get(d.id);
      if (leftBehind && !written) { closeDraft(d.id); continue; }
      if (written) {
        draftCount.current += 1;
        const n = draftCount.current;
        setDrafts((v) => v.map((x) => (x.id === d.id ? { ...x, n, draft: { ...x.draft, ...saved, ...kept } } : x)));
      }
      if (leftBehind) setActiveDraft((a) => (popped.has(d.id) ? d.id : a === d.id ? null : a));
    }
    // Sent, closed or thrown away: the next reply to that email starts in its conversation.
    if ([...popped].some((id) => !next.has(id))) setPopped((v) => new Set([...v].filter((id) => next.has(id))));
  }, [drafts, openKey, inlineReplies, popped, closeDraft]); // eslint-disable-line react-hooks/exhaustive-deps

  // Arrived from a notification, Today, Ctrl+K or a task, maybe with a draft from Chat.
  // Where the effect below has sent the address and it hasn't arrived yet. Those arrivals
  // are ours: following them would put back an email you've already moved on from
  // (j, j in quick succession).
  const ours = useRef<string[]>([]);
  useEffect(() => {
    const at = openInAddress(location.search);
    const mine = ours.current.indexOf(at ? idOf(at) : "");
    if (mine >= 0) {
      ours.current = ours.current.slice(mine + 1);
      return;
    }
    ours.current = [];
    if (at) {
      setOpen((o) => (o && o.account_id === at.account_id && o.key === at.key ? o : at));
      const hash = new URLSearchParams(location.hash.slice(1)).get("draft");
      if (hash) {
        setPrefill(hash);
        window.history.replaceState(window.history.state, "", location.pathname + location.search);
      }
    } else if (fullNow.current) {
      // Full list: the browser's Back took the address back to the list.
      setOpen(null);
    }
  }, [location.search, location.hash, location.pathname]);

  // Full list: the open email is in the address, so Back closes it and a reload or a
  // link opens it again. Opening one from the list is a step Back can undo; moving
  // to the next one isn't a new step.
  // Nothing synced yet: the address you arrived with is followed, never overwritten.
  const synced = useRef<{ at: string | null; open: Open | null }>({ at: null, open });
  useEffect(() => {
    const was = synced.current;
    synced.current = { at: location.key, open };
    if (!full) return;
    // The address moved by itself (Back, a link): the effect above follows it.
    if (was.at !== location.key && was.open === open) return;
    const at = openInAddress(location.search);
    if (at ? !!open && at.account_id === open.account_id && at.key === open.key : !open) return;
    const fromList = !!(location.state as { mailFromList?: boolean } | null)?.mailFromList;
    ours.current.push(open ? idOf(open) : "");
    if (open) navigate({ pathname: location.pathname, search: addressWith(location.search, open) }, at ? { replace: true, state: location.state } : { state: { mailFromList: true } });
    else if (fromList) navigate(-1);
    else navigate({ pathname: location.pathname, search: addressWith(location.search, null) }, { replace: true });
  }, [open, full, location, navigate]);

  // Full list: reading happens in the panel, so that's where the keyboard goes. Closing
  // it hands the keyboard back to the email you were on, without moving the list.
  const wasOpen = useRef<Open | null>(null);
  useEffect(() => {
    const before = wasOpen.current;
    wasOpen.current = open;
    if (!full) return;
    if (open) panel.current?.focus({ preventScroll: true });
    else if (before) {
      setLastOpen(idOf(before));
      document.querySelector<HTMLElement>(`[data-mail-row="${CSS.escape(idOf(before))}"] button`)?.focus({ preventScroll: true });
    }
  }, [open, full]);

  // A new draft from a link (Passwords' account deletion request): filled in, never sent.
  const composed = useRef("");
  useEffect(() => {
    if (!overview) return;
    const link = readComposeLink(location.search, location.hash);
    if (!link || composed.current === location.key) return;
    composed.current = location.key;
    window.history.replaceState(window.history.state, "", location.pathname);
    const from = accounts.find((a) => a.id === link.from)?.id ?? accounts[0]?.id ?? "";
    write({ account_id: from, to: link.to, subject: link.subject, html: asParagraphs(link.body) });
  }, [overview, accounts, write, location.search, location.hash, location.pathname, location.key]);

  useEffect(() => {
    const t = window.setTimeout(() => setSearch(typed.trim()), 250);
    return () => window.clearTimeout(t);
  }, [typed]);

  const listKey = ["mail-threads", view.role, view.account, view.label, view.needsReply, search];
  const list = useInfiniteQuery({
    queryKey: listKey,
    queryFn: ({ pageParam }) => mailApi.threads({ role: view.role, account: view.account, label: view.label, needs_reply: view.needsReply || undefined, q: search || undefined, before: pageParam ?? undefined }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    refetchInterval: 20_000,
    enabled: accounts.length > 0,
  });
  const allRows = useMemo(
    () => (list.data?.pages.flatMap((p) => p.threads) ?? []).filter((t) => !hidden.current.has(`${t.account_id}/${t.key}`)),
    [list.data, hiddenTick], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Narrowing down what a search found. It works on what's loaded: more arrives as you scroll.
  const filtering = !!search && (filters.unread || filters.files || !!filters.from || !!filters.since);
  const rows = useMemo(() => {
    if (!filtering) return allRows;
    const since = filters.since ? Date.now() - SINCE_DAYS[filters.since] * 86_400_000 : 0;
    return allRows.filter((t) => (!filters.unread || t.unread > 0)
      && (!filters.files || t.attachments)
      && (!filters.from || t.from.addr.toLowerCase() === filters.from)
      && (!since || new Date(t.at).getTime() >= since));
  }, [allRows, filtering, filters]);
  const senders = useMemo(() => {
    const seen = new Map<string, string>();
    for (const t of allRows) if (t.from.addr && !seen.has(t.from.addr.toLowerCase())) seen.set(t.from.addr.toLowerCase(), personName(t.from));
    return [...seen].sort((a, b) => a[1].localeCompare(b[1]));
  }, [allRows]);

  const pickedRows = useMemo(() => rows.filter((r) => picked.has(idOf(r))), [rows, picked]);

  // A selection belongs to the list you made it in.
  useEffect(() => {
    setPicked(NONE);
    setSelectMode(false);
    setLastOpen(null);
    anchor.current = null;
  }, [view.role, view.label, view.account, view.needsReply, search]);
  useEffect(() => {
    if (!search) setFilters(NO_FILTERS);
  }, [search]);
  // Once what you picked has been dealt with, tapping opens emails again.
  const hadPicked = useRef(false);
  useEffect(() => {
    if (hadPicked.current && picked.size === 0) setSelectMode(false);
    hadPicked.current = picked.size > 0;
  }, [picked]);

  // Older mail arrives as you get near the end of the list.
  const scroller = useRef<HTMLDivElement>(null);
  const older = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  useEffect(() => {
    const el = older.current;
    if (!el || !hasNextPage || isFetchingNextPage || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((seen) => {
      if (seen.some((x) => x.isIntersecting)) void fetchNextPage();
    }, { root: scroller.current, rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, rows.length, open, isMobile]);

  // Names and pictures from your Contacts, for whoever's on screen.
  const addresses = useMemo(() => [...new Set(rows.map((r) => r.from.addr.toLowerCase()))].sort(), [rows]);
  const { data: people = {} as People } = useQuery({
    queryKey: ["mail-known-people", addresses],
    queryFn: () => mailApi.knownPeople(addresses),
    enabled: addresses.length > 0,
    staleTime: 5 * 60_000,
  });

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["mail-threads"] });
    void qc.invalidateQueries({ queryKey: ["mail-overview"] });
    void qc.invalidateQueries({ queryKey: ["mail-conversation"] });
  }, [qc]);

  /** A star or a read mark shows straight away. Call what this gives back to undo that. */
  const showNow = useCallback((many: Open[], action: ThreadAction) => {
    const ids = new Set(many.map(idOf));
    const before = [...qc.getQueriesData({ queryKey: ["mail-threads"] }), ...qc.getQueriesData({ queryKey: ["mail-conversation"] })];
    // An answer already on its way would put the old mark back.
    void qc.cancelQueries({ queryKey: ["mail-threads"] });
    void qc.cancelQueries({ queryKey: ["mail-conversation"] });
    qc.setQueriesData<ThreadPages>({ queryKey: ["mail-threads"] }, (old) => (old
      ? { ...old, pages: old.pages.map((page) => ({ ...page, threads: page.threads.map((t) => (ids.has(idOf(t)) ? flagged(t, action) : t)) })) }
      : old));
    // Not "unread": the open conversation would only mark itself read again.
    if (action === "star" || action === "unstar" || action === "read") {
      for (const at of many) {
        qc.setQueryData<Conversation>(["mail-conversation", at.account_id, at.key], (old) => (old
          ? { ...old, messages: old.messages.map((m, i) => (action === "read" ? { ...m, seen: true } : action === "unstar" ? { ...m, starred: false } : i === old.messages.length - 1 ? { ...m, starred: true } : m)) }
          : old));
      }
    }
    return () => {
      for (const [key, data] of before) qc.setQueryData(key, data);
    };
  }, [qc]);

  const act = useCallback(async (row: Open, action: ThreadAction) => {
    const takeBack = SHOWN_AT_ONCE.has(action) ? showNow([row], action) : null;
    try {
      await mailApi.act(row.account_id, row.key, action);
      refresh();
    } catch (e) {
      takeBack?.();
      toast.error(apiErrorMessage(e, "Couldn't do that."));
    }
  }, [refresh, showNow]);

  const leave = useCallback((id: string) => {
    setLeaving((v) => new Set(v).add(id));
    leavingTimers.current.set(id, window.setTimeout(() => {
      leavingTimers.current.delete(id);
      hidden.current.add(id);
      setHiddenTick((n) => n + 1);
    }, LEAVE_MS));
  }, []);

  const stay = useCallback((id: string) => {
    // The server can answer before the row has finished closing.
    const timer = leavingTimers.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    leavingTimers.current.delete(id);
    hidden.current.delete(id);
    setHiddenTick((n) => n + 1);
    setLeaving((v) => {
      const next = new Set(v);
      next.delete(id);
      return next;
    });
  }, []);

  /** Send what's been archived or binned so far, now. */
  const flushAway = useCallback((closing = false) => {
    const b = away.current;
    if (!b) return;
    away.current = null;
    window.clearTimeout(b.timer);
    waiting.current.delete("away");
    toast.dismiss(b.shown);
    if (closing) {
      mailApi.actManyAsPageCloses(b.rows, b.action);
      return;
    }
    const ids = b.rows.map(idOf);
    void (async () => {
      try {
        await mailApi.actMany(b.rows, b.action);
        // Kept off the list until the new list is here, or it flashes back.
        await qc.invalidateQueries({ queryKey: ["mail-threads"] });
        void qc.invalidateQueries({ queryKey: ["mail-overview"] });
        void qc.invalidateQueries({ queryKey: ["mail-conversation"] });
      } catch (e) {
        toast.error(apiErrorMessage(e, "Couldn't do that."));
      } finally {
        ids.forEach(stay);
      }
    })();
  }, [qc, stay]);

  /** Off the list at once. It only really happens once the undo has passed.
   *  Several in a row (swiping down the list) share one notice that counts
   *  them; its Undo puts back the last one. */
  const moveAway = useCallback((what: Open | Open[], action: "archive" | "trash", _label?: string) => {
    const many = Array.isArray(what) ? what : [what];
    many.map(idOf).forEach(leave);
    setPicked(NONE);
    setOpen((o) => (o && many.some((r) => r.key === o.key) ? null : o));
    // The other kind of move, or a very long run: the earlier ones go now.
    if (away.current && (away.current.action !== action || away.current.rows.length + many.length > MAX_PICKED)) flushAway();
    const before = away.current;
    if (before) window.clearTimeout(before.timer);
    const rows = before ? [...before.rows, ...many] : many;
    const n = rows.length;
    const words = action === "archive" ? (n > 1 ? `Archived ${conversations(n)}` : "Archived") : (n > 1 ? `Moved ${conversations(n)} to Trash` : "Moved to Trash");
    const timer = window.setTimeout(() => flushAway(), UNDO_MS);
    let shown = before?.shown ?? "";
    if (shown) toast.update(shown, { message: words });
    else {
      shown = toast.success(words, {
        // Ours to take down: it stays for as long as Undo still works.
        duration: 0,
        action: {
          label: "Undo",
          onClick: () => {
            // Undo is for the last one you moved; the ones before it go now.
            const b = away.current;
            if (!b) return;
            b.last.map(idOf).forEach(stay);
            b.rows = b.rows.filter((r) => !b.last.includes(r));
            if (b.rows.length) flushAway();
            else {
              away.current = null;
              window.clearTimeout(b.timer);
              waiting.current.delete("away");
            }
          },
        },
      });
    }
    away.current = { action, rows, last: many, timer, shown };
    waiting.current.set("away", flushAway);
  }, [leave, stay, flushAway]);

  const sendAway = useCallback((chosen: Open[], action: "archive" | "trash") => {
    const n = chosen.length;
    moveAway(chosen, action, action === "archive" ? (n > 1 ? `Archived ${conversations(n)}` : "Archived") : (n > 1 ? `Moved ${conversations(n)} to Trash` : "Moved to Trash"));
  }, [moveAway]);

  // Going to look for it means you've finished with Undo, and it has to be there.
  useEffect(() => {
    for (const send of [...waiting.current.values()]) send();
  }, [view.role, view.label, view.account]);

  // Closing the app or leaving it on a phone mustn't lose what you just did.
  useEffect(() => {
    const closing = () => {
      for (const send of [...waiting.current.values()]) send(true);
    };
    const hiddenNow = () => {
      if (document.visibilityState === "hidden") closing();
    };
    window.addEventListener("pagehide", closing);
    document.addEventListener("visibilitychange", hiddenNow);
    return () => {
      window.removeEventListener("pagehide", closing);
      document.removeEventListener("visibilitychange", hiddenNow);
    };
  }, []);

  /** Into a label, or back to the Inbox, straight away: undo puts it back where it was. */
  const moveNow = useCallback(async (many: (Open & { labels: string[] })[], labelId: string | null, words: string, cameFrom: "inbox" | "archive" | "trash", fromLabel?: string) => {
    const ids = many.map(idOf);
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    if (undoToast.current) toast.dismiss(undoToast.current);
    undoToast.current = null;
    ids.forEach(leave);
    setPicked(NONE);
    setOpen((o) => (o && many.some((r) => r.key === o.key) ? null : o));
    const put = async (which: Open[], label: string | null, action: ThreadAction) => {
      if (label) await mailApi.labelMany(which, label);
      else await mailApi.actMany(which, action);
    };
    const settled = async () => {
      await qc.invalidateQueries({ queryKey: ["mail-threads"] });
      void qc.invalidateQueries({ queryKey: ["mail-overview"] });
    };
    try {
      await put(many, labelId, "inbox");
      await settled();
    } catch (e) {
      ids.forEach(stay);
      toast.error(apiErrorMessage(e, "Couldn't move that."));
      return;
    }
    ids.forEach(stay);
    const shown = toast.success(words, {
      action: {
        label: "Undo",
        onClick: () => {
          if (undoToast.current === shown) {
            if (undoTimer.current) window.clearTimeout(undoTimer.current);
            undoToast.current = null;
          }
          // Each back where it was, which isn't always the same place.
          const places = new Map<string | null, Open[]>();
          for (const row of many) {
            const place = row.labels[0] ?? fromLabel ?? null;
            places.set(place, [...(places.get(place) ?? []), row]);
          }
          void (async () => {
            for (const [place, which] of places) await put(which, place, cameFrom);
            await settled();
          })().catch((e) => toast.error(apiErrorMessage(e, "Couldn't put that back.")));
        },
      },
    });
    undoToast.current = shown;
    undoTimer.current = window.setTimeout(() => {
      toast.dismiss(shown);
      if (undoToast.current === shown) undoToast.current = null;
    }, UNDO_MS);
  }, [leave, stay, qc]);

  // What you sent from here and could still take back, so Undo in Sent reopens it too.
  const heldBack = useRef(new Map<string, Draft>());
  const takeBack = useCallback(async (id: string) => {
    try {
      await mailApi.undoSend(id);
      const snapshot = heldBack.current.get(id);
      heldBack.current.delete(id);
      if (snapshot) write(snapshot);
      else toast.success("Not sent.");
    } catch (e) {
      toast.error(apiErrorMessage(e, "Too late: that's already gone."));
    }
    refresh();
  }, [refresh, write]);

  const sent = useCallback((id: string, seconds: number, snapshot: Draft) => {
    closeDraft(draftId(snapshot));
    heldBack.current.set(id, snapshot);
    refresh();
    let shown = "";
    const timer = window.setTimeout(() => { toast.dismiss(shown); refresh(); }, seconds * 1000);
    shown = toast.info("Sending…", {
      // Undo is there for exactly as long as the email is held back.
      duration: seconds * 1000 + 1000,
      action: {
        label: "Undo",
        onClick: () => {
          window.clearTimeout(timer);
          void mailApi.undoSend(id).then(() => { heldBack.current.delete(id); write(snapshot); refresh(); }).catch((e) => toast.error(apiErrorMessage(e, "Too late: that's already gone.")));
        },
      },
    });
  }, [refresh, write, closeDraft]);

  const snooze = useCallback(async (many: Open[], when: Date) => {
    setSnoozing(null);
    setPicked(NONE);
    setOpen((o) => (o && many.some((r) => r.key === o.key) ? null : o));
    try {
      for (const at of many) await mailApi.snooze(at.account_id, at.key, when);
      toast.success(`Snoozed until ${when.toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}.`);
      refresh();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't snooze that."));
      refresh();
    }
  }, [refresh]);

  const cameFrom: "inbox" | "archive" | "trash" = view.role === "archive" || view.role === "trash" ? view.role : "inbox";
  const moveToLabel = useCallback((many: (Open & { labels: string[] })[], labelId: string, known?: string) => {
    const name = known ?? labels.find((l) => l.id === labelId)?.name ?? "label";
    void moveNow(many, labelId, many.length > 1 ? `Moved ${conversations(many.length)} to ${name}` : `Moved to ${name}`, cameFrom, view.label);
  }, [moveNow, labels, cameFrom, view.label]);

  const toInbox = useCallback((many: (Open & { labels: string[] })[], fromLabel?: string) => {
    void moveNow(many, null, many.length > 1 ? `Moved ${conversations(many.length)} to Inbox` : "Moved to Inbox", cameFrom, fromLabel);
  }, [moveNow, cameFrom]);

  // Dragging one of those you've picked brings the rest with it.
  const dropped = useCallback((row: ThreadRow, target: string) => {
    const chosen = picked.has(idOf(row)) ? pickedRows : [row];
    const [kind, value] = target.split(":");
    if (kind === "label") moveToLabel(chosen, value);
    else if (kind === "new") setNaming(chosen);
    else if (value === "inbox") toInbox(chosen, view.label);
    else if (value === "archive") sendAway(chosen, "archive");
    else if (value === "trash") sendAway(chosen, "trash");
    else if (value === "snoozed") setSnoozing(chosen);
  }, [picked, pickedRows, moveToLabel, toInbox, sendAway, view.label]);
  const { dragging, hover, startDrag, card } = useThreadDrag(dropped, (row) => (picked.has(idOf(row)) && pickedRows.length > 1 ? conversations(pickedRows.length) : personName(row.from)));

  const newMessage = useCallback((): Draft => ({ account_id: view.account ?? accounts[0]?.id ?? "", to: "", subject: "" }), [view.account, accounts]);

  /** The next conversation down the list, or the one before. */
  const openAt = open ? rows.findIndex((r) => r.key === open.key && r.account_id === open.account_id) : -1;
  const step = useCallback((by: number) => {
    const next = rows[Math.min(rows.length - 1, Math.max(0, openAt + by))];
    if (!next) return;
    setOpen({ account_id: next.account_id, key: next.key });
    document.querySelector(`[data-mail-row="${CSS.escape(idOf(next))}"]`)?.scrollIntoView({ block: "nearest" });
    // Nearly at the end of what's loaded: get the older ones ready.
    if (by > 0 && openAt + by >= rows.length - 3 && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [rows, openAt, hasNextPage, isFetchingNextPage, fetchNextPage]);

  // The keys people already know.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      // What you're writing has its own keys. Everywhere else, the list's still work.
      if (target.closest("input, textarea, select, [contenteditable], [data-mail-composer]")) return;
      // These keys are for the list. A menu or sheet on top has its own, and Delete
      // there must never reach the emails underneath.
      if (document.querySelector('[role="menu"], [role="dialog"]')) return;
      // Reading an email, Ctrl+A is for its words.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && (!open || picked.size > 0) && rows.length > 0) {
        e.preventDefault();
        if (rows.length > MAX_PICKED) toast.info(`That's the first ${MAX_PICKED}: the most at one time.`);
        setPicked(new Set(rows.slice(0, MAX_PICKED).map(idOf)));
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "?") {
        e.preventDefault();
        setHelp(true);
        return;
      }
      // Esc puts away what you're writing first. It's kept, along the bottom.
      if (e.key === "Escape" && dockActive) {
        setActiveDraft(null);
        return;
      }
      const canTrash = view.role !== "trash" || !!view.label;
      if (pickedRows.length > 0) {
        if (e.key === "Escape") setPicked(NONE);
        else if (e.key === "e") sendAway(pickedRows, "archive");
        else if ((e.key === "#" || e.key === "Delete") && canTrash) sendAway(pickedRows, "trash");
        if (["Escape", "e", "#", "Delete"].includes(e.key)) return;
      }
      if (open && e.key === "Delete" && canTrash) {
        moveAway(open, "trash", "Moved to Trash");
        return;
      }
      if (e.key === "j" || e.key === "k") {
        step(e.key === "j" ? 1 : -1);
      } else if (e.key === "c" && accounts[0]) {
        e.preventDefault();
        write(newMessage());
      } else if (e.key === "/") {
        e.preventDefault();
        document.getElementById("mail-search")?.focus();
      } else if (e.key === "Escape") {
        setOpen(null);
      } else if (open && e.key === "e") {
        moveAway(open, "archive", "Archived");
      } else if (open && e.key === "#") {
        moveAway(open, "trash", "Moved to Trash");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, rows, accounts, newMessage, write, dockActive, moveAway, sendAway, picked, pickedRows, view.role, view.label, step]);

  if (isLoading || (settingsLoading && !isMobile)) return <div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-[var(--text-muted)]" /></div>;

  if (accounts.length === 0) {
    return (
      <div className="relative flex h-full flex-col items-center justify-center gap-3 bg-[var(--bg,transparent)] px-6 text-center">
        <BoardButton className="absolute left-3 top-3" />
        <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[color-mix(in_srgb,var(--text)_9%,transparent)]"><Mail className="h-7 w-7 text-[var(--accent-text)]" /></span>
        <h1 className="text-xl font-semibold text-[var(--text)]">All your email, in one calm place</h1>
        <p className="max-w-sm text-sm text-[var(--text-muted)]">Connect any mailbox: Gmail, Proton, Fastmail, your work address. Your mail stays where it is, and you can add as many as you like.</p>
        <button type="button" onClick={() => setAdding(true)} className="mt-2 inline-flex h-10 items-center gap-2 rounded-xl bg-[var(--accent-strong)] px-4 text-sm font-medium text-white hover:opacity-90"><Plus className="h-4 w-4" />Add a mailbox</button>
        {adding && <AccountSheet onClose={() => setAdding(false)} onSaved={() => { setAdding(false); refresh(); }} />}
      </div>
    );
  }

  const showRole = (role: string) => { setView((v) => ({ ...v, role, label: undefined, needsReply: false })); setOpen(null); setTyped(""); setLabelsOpen(false); };
  const showLabel = (label: string) => { setView((v) => ({ ...v, label, needsReply: false })); setOpen(null); setTyped(""); setLabelsOpen(false); };
  const picker = (
    <AccountPicker
      accounts={accounts}
      folders={overview?.folders ?? []}
      current={view.account}
      onPick={(id) => { setView((v) => ({ ...v, account: id })); setOpen(null); }}
      onAdd={() => setAdding(true)}
      onManage={() => setManaging(true)}
      onSettings={() => setSettingsOpen(true)}
    />
  );
  const shownLabel = labels.find((l) => l.id === view.label);
  const icon = "h-4 w-4";
  const markAllRead = async (place: { role?: string; labels?: string[] }) => {
    try {
      const marked = await mailApi.markAllRead({ ...place, account: view.account });
      if (marked > 0) toast.success(`Marked ${conversations(marked)} as read.`);
      else toast.info("Nothing unread there.");
      refresh();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't mark those as read."));
    }
  };
  const markAllItem = (place: { role?: string; labels?: string[] }): ContextMenuItem => ({ label: "Mark all as read", icon: <CheckCheck className={icon} />, onClick: () => void markAllRead(place) });
  // What's on screen is a whole place, unless it's search results or just what needs a reply.
  const markAllHere: ContextMenuItem[] = search || view.needsReply ? [] : [markAllItem(view.label ? { labels: [view.label] } : { role: view.role })];
  const openPlaceMenu = (e: ReactMouseEvent, items: ContextMenuItem[]) => {
    e.preventDefault();
    setPlaceMenu({ x: e.clientX, y: e.clientY, items });
  };

  /** Pick out conversations with Ctrl or Shift, as in a file list. A plain click just opens one. */
  const clickRow = (e: ReactMouseEvent, row: ThreadRow) => {
    const id = idOf(row);
    const adding = e.ctrlKey || e.metaKey;
    let next: Set<string>;
    if (e.shiftKey) {
      const to = rows.findIndex((r) => idOf(r) === id);
      const start = anchor.current ?? (open ? idOf(open) : id);
      const found = rows.findIndex((r) => idOf(r) === start);
      const from = found < 0 ? to : found;
      const range = rows.slice(Math.min(from, to), Math.max(from, to) + 1).map(idOf);
      next = new Set(adding ? [...picked, ...range] : range);
    } else if (adding || (isMobile && (picked.size > 0 || selectMode))) {
      next = new Set(picked);
      // The one you're reading is where it started.
      if (next.size === 0 && open && idOf(open) !== id) next.add(idOf(open));
      if (next.has(id)) next.delete(id);
      else next.add(id);
      anchor.current = id;
    } else {
      setPicked(NONE);
      anchor.current = id;
      setOpen({ account_id: row.account_id, key: row.key });
      return;
    }
    if (next.size > MAX_PICKED) toast.info(`That's the first ${MAX_PICKED}: the most at one time.`);
    setPicked(new Set([...next].slice(0, MAX_PICKED)));
    setOpen(null);
  };

  const pickedItems = (): ContextMenuItem[] => {
    const chosen = pickedRows;
    const backToInbox = !view.label && (view.role === "archive" || view.role === "trash");
    const flag = (action: ThreadAction) => () => {
      const takeBack = showNow(chosen, action);
      void mailApi.actMany(chosen, action).then(refresh).catch((e) => { takeBack(); toast.error(apiErrorMessage(e, "Couldn't do that.")); });
    };
    const firstLabels = chosen[0]?.labels ?? [];
    return [
      ...(chosen.some((r) => r.unread > 0) ? [{ label: "Mark as read", icon: <MailOpen className={icon} />, onClick: flag("read") }] : []),
      ...(chosen.some((r) => r.unread === 0) ? [{ label: "Mark as unread", icon: <Mail className={icon} />, onClick: flag("unread") }] : []),
      ...(chosen.some((r) => !r.starred) ? [{ label: "Star", icon: <Star className={icon} />, onClick: flag("star") }] : []),
      ...(chosen.some((r) => r.starred) ? [{ label: "Remove star", icon: <Star className={`${icon} fill-current`} />, onClick: flag("unstar") }] : []),
      ...(view.role === "snoozed" && !view.label ? [] : [{ label: "Snooze…", icon: <AlarmClock className={icon} />, onClick: () => setSnoozing(chosen) }]),
      // Ticked in the list only if they're all there already.
      { label: "Move to label…", icon: <Tag className={icon} />, onClick: () => setLabelling(chosen.map((r) => ({ account_id: r.account_id, key: r.key, from: r.from, subject: r.subject, labels: chosen.every((c) => c.labels[0] === firstLabels[0]) ? firstLabels : [] }))) },
      backToInbox
        ? { label: "Move to Inbox", icon: <Inbox className={icon} />, onClick: () => toInbox(chosen) }
        : { label: "Archive", icon: <Archive className={icon} />, onClick: () => sendAway(chosen, "archive") },
      ...(view.role === "trash" && !view.label ? [] : [{ label: "Move to Trash", icon: <Trash2 className={icon} />, destructive: true, onClick: () => sendAway(chosen, "trash") }]),
    ];
  };

  const menuItems = (row: ThreadRow): ContextMenuItem[] => {
    const at = { account_id: row.account_id, key: row.key };
    const target: LabelTarget = { ...at, from: row.from, subject: row.subject, labels: row.labels };
    const backToInbox = !view.label && (view.role === "archive" || view.role === "trash");
    return [
      row.unread > 0
        ? { label: "Mark as read", icon: <MailOpen className={icon} />, onClick: () => void act(at, "read") }
        : { label: "Mark as unread", icon: <Mail className={icon} />, onClick: () => void act(at, "unread") },
      ...markAllHere,
      // A phone has no Ctrl or Shift. Once one's picked, tapping picks more.
      ...(isMobile ? [{ label: "Select", icon: <CheckSquare className={icon} />, onClick: () => { setSelectMode(true); setPicked(new Set([idOf(row)])); anchor.current = idOf(row); } }] : []),
      row.starred
        ? { label: "Remove star", icon: <Star className={icon} />, onClick: () => void act(at, "unstar") }
        : { label: "Star", icon: <Star className={icon} />, onClick: () => void act(at, "star") },
      ...(row.needs_reply ? [{ label: "No reply needed", icon: <Check className={icon} />, onClick: () => void act(at, "no_reply") }] : []),
      view.role === "snoozed" && !view.label
        ? { label: "Back to Inbox now", icon: <Inbox className={icon} />, onClick: () => void mailApi.unsnooze(at.account_id, at.key).then(refresh) }
        : { label: "Snooze…", icon: <AlarmClock className={icon} />, onClick: () => setSnoozing([at]) },
      { label: "Add to calendar…", icon: <CalendarPlus className={icon} />, onClick: () => setEventFor({ ...at, subject: row.subject }) },
      { label: "Remind me…", icon: <CheckSquare className={icon} />, onClick: () => setRemindFor({ ...at, subject: row.subject }) },
      ...(people[row.from.addr.toLowerCase()] ? [] : [{ label: "Add to Contacts", icon: <UserPlus className={icon} />, onClick: () => void mailApi.addContact(row.from.name, row.from.addr).then(() => { toast.success("Added to Contacts."); void qc.invalidateQueries({ queryKey: ["mail-known-people"] }); }).catch((e) => toast.error(apiErrorMessage(e, "Couldn't add that contact."))) }]),
      { label: "Move to label…", icon: <Tag className={icon} />, onClick: () => setLabelling([target]) },
      { label: "Make a rule from this…", icon: <ListFilter className={icon} />, onClick: () => setRuleFor(target) },
      backToInbox
        ? { label: "Move to Inbox", icon: <Inbox className={icon} />, onClick: () => void act(at, "inbox") }
        : { label: "Archive", icon: <Archive className={icon} />, onClick: () => moveAway(at, "archive", "Archived") },
      ...(view.role === "trash" && !view.label ? [] : [{ label: "Move to Trash", icon: <Trash2 className={icon} />, destructive: true, onClick: () => moveAway(at, "trash", "Moved to Trash") }]),
    ];
  };

  /** On a row as you point at it, on a computer. A phone has swipes and press and hold. */
  const quickActions = (row: ThreadRow): QuickAction[] => {
    const at = { account_id: row.account_id, key: row.key };
    const backToInbox = !view.label && (view.role === "archive" || view.role === "trash");
    return [
      backToInbox
        ? { label: "Move to Inbox", icon: Inbox, onClick: () => void act(at, "inbox") }
        : { label: "Archive", icon: Archive, onClick: () => moveAway(at, "archive", "Archived") },
      ...(view.role === "trash" && !view.label ? [] : [{ label: "Move to Trash", icon: Trash2, onClick: () => moveAway(at, "trash", "Moved to Trash") }]),
      row.unread > 0
        ? { label: "Mark as read", icon: MailOpen, onClick: () => void act(at, "read") }
        : { label: "Mark as unread", icon: Mail, onClick: () => void act(at, "unread") },
      view.role === "snoozed" && !view.label
        ? { label: "Back to Inbox now", icon: Inbox, onClick: () => void mailApi.unsnooze(at.account_id, at.key).then(refresh) }
        : { label: "Snooze", icon: AlarmClock, onClick: () => setSnoozing([at]) },
    ];
  };

  const unreadInbox = (overview?.folders ?? []).filter((f) => f.role === "inbox" && (!view.account || f.account_id === view.account)).reduce((n, f) => n + f.unread, 0);
  const problem = accounts.find((a) => a.status === "error");

  // Somewhere an email can land: not where it already is.
  const dropTarget = (id: string, name: string, colour?: string) => {
    const here = view.label ? id === `label:${view.label}` : id === `role:${view.role}`;
    return dragging && !here ? { "data-mail-drop": id, "data-mail-drop-name": name, "data-mail-drop-colour": colour } : {};
  };
  const dropStyle = (id: string, colour = "#D97757"): CSSProperties | undefined => {
    if (hover === id) return { backgroundColor: `${colour}33`, boxShadow: `inset 0 0 0 1.5px ${colour}`, transform: "scale(1.02)" };
    return undefined;
  };
  const CAN_LAND = new Set(["inbox", "snoozed", "archive", "trash"]);
  const chip = (on: boolean) => `inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs md:h-7 ${on ? "border-transparent bg-[color-mix(in_srgb,var(--text)_9%,transparent)] font-medium text-[var(--text)]" : "border-[var(--border)] bg-transparent text-[var(--text-muted)] hover:bg-[var(--hover)]"}`;

  const rail = (
    <nav aria-label="Mail folders" className="flex w-60 shrink-0 flex-col border-r border-[var(--border)] p-3">
      <BoardButton className="-ml-1 mb-1" />
      <div className="mb-2 shrink-0">{picker}</div>
      <div data-mail-rail-scroll className="promptly-scroll flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overflow-x-hidden px-0.5">
      <button type="button" onClick={() => write(newMessage())} className="mb-3 inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl bg-[var(--accent-strong)] text-sm font-medium text-white hover:opacity-90"><Pen className="h-4 w-4" />Compose</button>
      {ROLES.map(({ role, label, icon: Icon }) => (
        <button key={role} type="button" onClick={() => showRole(role)} onContextMenu={(e) => openPlaceMenu(e, [markAllItem({ role })])} aria-current={!view.label && view.role === role ? "page" : undefined} {...(CAN_LAND.has(role) ? dropTarget(`role:${role}`, role === "snoozed" ? "Snooze" : `Move to ${label}`) : {})} style={dropStyle(`role:${role}`)} className={`flex h-9 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-[background-color,box-shadow,transform,opacity] duration-150 ease-out ${dragging && !CAN_LAND.has(role) ? "opacity-40 " : ""}${!view.label && view.role === role ? "bg-[color-mix(in_srgb,var(--text)_9%,transparent)] font-medium text-[var(--text)]" : "text-[var(--text-muted)] hover:bg-[var(--hover)]"}`}>
          <Icon className="h-4 w-4" /><span className="flex-1 text-left">{label}</span>
          {role === "inbox" && unreadInbox > 0 && <span className="text-xs font-medium text-[var(--accent-text)]">{unreadInbox}</span>}
        </button>
      ))}
      <div className="mb-1 mt-5 flex shrink-0 items-center justify-between pl-2.5">
        <p className="text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">Labels</p>
        <button type="button" onClick={() => setLabelsOpen(true)} aria-label="Manage labels and rules" title="Manage labels and rules" className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--hover)]"><Settings className="h-3.5 w-3.5" /></button>
      </div>
      {/* Dragging an email opens everything, so any label can take it. */}
      {unfolded(labelRows(labels), dragging ? new Set() : folded).map((r) => {
        const l = r.label;
        const key = r.path.toLowerCase();
        const isFolded = folded.has(key) && !dragging;
        const count = isFolded ? r.unreadInside : (l?.unread ?? 0);
        const padding = { paddingLeft: `${0.625 + r.depth * 0.875}rem` };
        return (
          <div key={r.path} className="relative shrink-0">
            {l ? (
              <button type="button" onClick={() => showLabel(l.id)} onContextMenu={(e) => openPlaceMenu(e, [markAllItem({ labels: [l.id, ...(isFolded ? labelsInside(labels, r.path).map((x) => x.id) : [])] }), { label: "Manage labels and rules…", icon: <Settings className={icon} />, onClick: () => setLabelsOpen(true) }])} aria-current={view.label === l.id ? "page" : undefined} aria-label={l.name} title={l.name} {...dropTarget(`label:${l.id}`, `Move to ${l.name}`, l.color)} style={{ ...padding, ...dropStyle(`label:${l.id}`, l.color) }} className={`flex h-8 w-full items-center gap-2.5 rounded-lg text-sm transition-[background-color,box-shadow,transform] duration-150 ease-out ${r.hasChildren ? "pr-8" : "pr-2.5"} ${view.label === l.id ? "bg-[color-mix(in_srgb,var(--text)_9%,transparent)] font-medium text-[var(--text)]" : "text-[var(--text-muted)] hover:bg-[var(--hover)]"}`}>
                <span style={{ backgroundColor: l.color }} className="h-2 w-2 shrink-0 rounded-full" /><span className="min-w-0 flex-1 truncate text-left">{r.name}</span>
                {count > 0 && <span className="text-xs font-medium text-[var(--accent-text)]">{count}</span>}
              </button>
            ) : (
              // Only a heading: there's a label inside it, but none called this.
              <div onContextMenu={(e) => openPlaceMenu(e, [markAllItem({ labels: labelsInside(labels, r.path).map((x) => x.id) })])} style={padding} title={r.path} className="flex h-8 w-full items-center gap-2.5 pr-8 text-sm text-[var(--text-muted)]">
                <span className="min-w-0 flex-1 truncate">{r.name}</span>
                {count > 0 && <span className="text-xs font-medium text-[var(--accent-text)]">{count}</span>}
              </div>
            )}
            {r.hasChildren && (
              <button
                type="button"
                aria-expanded={!isFolded}
                aria-label={`${isFolded ? "Show" : "Hide"} labels inside ${r.path}`}
                onClick={() => {
                  const next = new Set(folded);
                  if (next.has(key)) next.delete(key);
                  else next.add(key);
                  setFolded(next);
                  saveFolded(next);
                }}
                className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--hover)]"
              >
                <ChevronDown className={`h-3.5 w-3.5 transition-transform duration-150 ${isFolded ? "-rotate-90" : ""}`} />
              </button>
            )}
          </div>
        );
      })}
      {labels.length === 0 && !dragging && <p className="px-2.5 py-1 text-xs text-[var(--text-muted)]">Drag an email here to start a label, or right-click one to make a rule.</p>}
      <div className={`grid shrink-0 transition-[grid-template-rows,opacity] duration-150 ease-out ${dragging ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
        <div className="min-h-0 overflow-hidden">
          <div {...(dragging ? { "data-mail-drop": "new:", "data-mail-drop-name": "Move to a new label" } : {})} style={dropStyle("new:")} className="mt-1 flex h-8 items-center gap-2.5 rounded-lg border border-dashed border-[var(--border)] px-2.5 text-sm text-[var(--text-muted)] transition-[background-color,box-shadow,transform] duration-150 ease-out"><Plus className="h-3.5 w-3.5" />New label</div>
        </div>
      </div>
      </div>
    </nav>
  );

  // The folders on a phone: a bar at the bottom in Mail's own window; inside
  // Promptly a row under the search, as the Ask box has the bar's place.
  const folderTab = (on: boolean) => (inFrame ? `flex h-9 flex-none items-center rounded-[10px] px-3 text-sm ${on ? "bg-[var(--active)] font-medium text-[var(--text)]" : "text-[var(--text-muted)]"}` : `flex flex-1 flex-col items-center gap-0.5 py-2 text-xs ${on ? "text-[var(--accent-text)]" : "text-[var(--text-muted)]"}`);
  const folderBar = (
    <nav aria-label="Mail folders" className={inFrame ? "flex shrink-0 gap-0.5 overflow-x-auto px-2 pb-2 [scrollbar-width:none]" : "flex border-t border-[var(--border)] pb-[env(safe-area-inset-bottom)]"}>
      {ROLES.filter((r) => r.role !== "snoozed").map(({ role, label, icon: Icon }) => (
        <button key={role} type="button" onClick={() => showRole(role)} className={folderTab(!view.label && view.role === role)}>{!inFrame && <Icon className="h-5 w-5" />}{label}</button>
      ))}
      <button type="button" onClick={() => setLabelsOpen(true)} className={folderTab(!!view.label)}>{!inFrame && <Tag className="h-5 w-5" />}Labels</button>
    </nav>
  );

  const listPane = (
    <section aria-label="Conversations" data-mail-layout={full ? "full" : "split"} className={`flex min-h-0 flex-col ${isMobile ? "w-full flex-1" : full ? "min-w-0 flex-1" : "w-96 shrink-0 border-r border-[var(--border)]"}`}>
      {isMobile && <div className="px-2 pt-2">{picker}</div>}
      <div className="flex items-center gap-2 p-3">
        {isMobile && <BoardButton className="-ml-1" />}
        <div className={`flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl bg-[var(--hover)] px-3 ${full ? "max-w-2xl" : ""}`}>
          <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          <input id="mail-search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Search your mail" aria-label="Search your mail" className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text)] outline-none placeholder:text-[var(--text-muted)]" />
          {typed && <button type="button" onClick={() => setTyped("")} aria-label="Clear search" className="-mr-2 flex h-10 w-9 shrink-0 items-center justify-center"><X className="h-4 w-4 text-[var(--text-muted)]" /></button>}
        </div>
        {/* A phone has no Ctrl or Shift, so picking several gets a button of its own. */}
        {isMobile && rows.length > 0 && (
          <button type="button" onClick={() => { if (selectMode) setPicked(NONE); setSelectMode((v) => !v); }} aria-pressed={selectMode} aria-label="Select conversations" title="Select" className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${selectMode ? "bg-[color-mix(in_srgb,var(--text)_9%,transparent)] text-[var(--text)]" : "text-[var(--text-muted)] hover:bg-[var(--hover)]"}`}><CheckSquare className="h-5 w-5" /></button>
        )}
      </div>
      {isMobile && inFrame && !search && folderBar}
      {search && (
        <div role="group" aria-label="Narrow down the search" className="promptly-scroll flex shrink-0 items-center gap-1.5 overflow-x-auto px-3 pb-2">
          <button type="button" aria-pressed={filters.unread} onClick={() => setFilters((f) => ({ ...f, unread: !f.unread }))} className={chip(filters.unread)}>Unread</button>
          <button type="button" aria-pressed={filters.files} onClick={() => setFilters((f) => ({ ...f, files: !f.files }))} className={chip(filters.files)}><Paperclip className="h-3 w-3" />Has attachment</button>
          <select aria-label="From" value={filters.from} onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value }))} className={`${chip(!!filters.from)} max-w-[11rem] cursor-pointer appearance-none truncate outline-none`}>
            <option value="">From anyone</option>
            {senders.map(([addr, name]) => <option key={addr} value={addr}>{name}</option>)}
          </select>
          <select aria-label="Date" value={filters.since} onChange={(e) => setFilters((f) => ({ ...f, since: e.target.value as Filters["since"] }))} className={`${chip(!!filters.since)} cursor-pointer appearance-none outline-none`}>
            <option value="">Any time</option>
            <option value="week">Past week</option>
            <option value="month">Past month</option>
            <option value="year">Past year</option>
          </select>
          {filtering && <button type="button" onClick={() => setFilters(NO_FILTERS)} className="h-10 shrink-0 px-1.5 text-xs font-medium text-[var(--accent-text)] md:h-7">Clear</button>}
        </div>
      )}
      {(pickedRows.length > 0 || (isMobile && selectMode)) && (
        <div role="toolbar" aria-label="Selected conversations" className="promptly-scroll flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-[var(--border)] px-3 pb-2">
          <button type="button" onClick={() => { setPicked(NONE); setSelectMode(false); }} aria-label="Clear selection" title="Clear selection (Esc)" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--hover)] md:h-8 md:w-8"><X className="h-4 w-4" /></button>
          {pickedRows.length > 0
            ? <span className="min-w-[5.5rem] flex-1 truncate pl-1 text-sm font-medium text-[var(--text)]">{pickedRows.length} selected</span>
            : <span className="min-w-0 flex-1 truncate pl-1 text-sm text-[var(--text-muted)]">Tap the ones you want</span>}
          {pickedRows.length > 0 && pickedItems().map((item) => (
            <button key={item.label} type="button" onClick={item.onClick} aria-label={item.label} title={item.label} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--text)] md:h-8 md:w-8">{item.icon}</button>
          ))}
        </div>
      )}
      {problem && <p className="mx-3 mb-2 rounded-lg bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] px-3 py-2 text-xs text-[var(--text)]"><strong>{problem.email}:</strong> {problem.status_detail} <button type="button" onClick={() => setEditing(problem)} className="font-medium text-[var(--accent-text)] underline">Update password</button></p>}
      {(overview?.failed ?? []).map((f) => (
        <div key={f.id} role="alert" className="mx-3 mb-2 rounded-lg bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] px-3 py-2 text-xs text-[var(--text)]">
          <p><strong>{f.subject || "(No subject)"}:</strong> {f.error}</p>
          <div className="mt-1 flex gap-3 font-medium">
            <button type="button" onClick={() => void mailApi.retrySend(f.id).then(refresh)} className="text-[var(--accent-text)]">Try again</button>
            <button type="button" onClick={() => void mailApi.dismissSend(f.id).then(refresh)} className="text-[var(--text-muted)]">Dismiss</button>
          </div>
        </div>
      ))}
      {!view.label && view.role === "sent" && !search && (overview?.outgoing ?? []).map((o) => (
        <OnItsWay key={o.id} send={o} canReopen={heldBack.current.has(o.id)} onUndo={() => void takeBack(o.id)} />
      ))}
      {overview?.sorting && !view.label && view.role === "inbox" && !search && (
        <div className="flex gap-1.5 px-3 pb-2">
          <button type="button" aria-pressed={!view.needsReply} onClick={() => setView((v) => ({ ...v, needsReply: false }))} className={`h-10 rounded-full px-3 text-xs md:h-7 ${!view.needsReply ? "bg-[color-mix(in_srgb,var(--text)_9%,transparent)] font-medium text-[var(--text)]" : "text-[var(--text-muted)] hover:bg-[var(--hover)]"}`}>Everything</button>
          <button type="button" aria-pressed={!!view.needsReply} onClick={() => setView((v) => ({ ...v, needsReply: true }))} className={`inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-xs md:h-7 ${view.needsReply ? "bg-[color-mix(in_srgb,var(--text)_9%,transparent)] font-medium text-[var(--text)]" : "text-[var(--text-muted)] hover:bg-[var(--hover)]"}`}>
            <Sparkles className="h-3 w-3 text-[var(--accent-text)]" />Needs a reply{(overview.needs_reply ?? 0) > 0 && <span className="font-medium text-[var(--accent-text)]">{overview.needs_reply}</span>}
          </button>
        </div>
      )}
      {shownLabel && (
        <div className="flex items-center gap-2 border-b border-[var(--border)] px-4 pb-2 text-sm font-medium text-[var(--text)]">
          <span style={{ backgroundColor: shownLabel.color }} className="h-2.5 w-2.5 shrink-0 rounded-full" /><span className="min-w-0 flex-1 truncate">{shownLabel.name}</span>
          <button type="button" onClick={() => showRole("inbox")} aria-label="Back to Inbox" className="-my-2 flex h-10 w-10 shrink-0 items-center justify-center text-[var(--text-muted)] md:my-0 md:h-6 md:w-6"><X className="h-4 w-4" /></button>
        </div>
      )}
      <div onContextMenu={(e) => { if (!e.defaultPrevented && markAllHere.length) openPlaceMenu(e, markAllHere); }} ref={scroller} data-mail-list-scroll aria-busy={list.isLoading || undefined} className={`promptly-scroll min-h-0 flex-1 overflow-y-auto ${isMobile ? "pb-24" : ""}`}>
        {list.isLoading && (
          <div>
            <p className="sr-only" role="status">Getting your mail…</p>
            {[72, 55, 64, 48, 70, 58, 66, 52].map((w, i) => (
              <div key={i} aria-hidden className="flex gap-3 border-b border-[var(--border)] px-3 py-3">
                <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
                <div className="min-w-0 flex-1 space-y-2 py-0.5">
                  <div className="flex items-center justify-between gap-3"><Skeleton className="h-3.5 w-28" /><Skeleton className="h-3 w-8" /></div>
                  <Skeleton className="h-3.5 w-3/5" />
                  <div style={{ width: `${w}%` }}><Skeleton className="h-3 w-full" /></div>
                </div>
              </div>
            ))}
          </div>
        )}
        {!list.isLoading && rows.length === 0 && (
          <p className="p-8 text-center text-sm text-[var(--text-muted)]">
            {filtering ? (list.hasNextPage ? "Nothing matches those filters yet. Looking through older mail…" : "Nothing matches those filters.") : search ? "Nothing found." : view.needsReply ? "Nothing's waiting on you." : view.role === "snoozed" ? "Nothing snoozed. Snooze an email to bring it back when you can deal with it." : shownLabel?.fetching ? "Fetching this label's mail from your mailbox. It'll appear here as it arrives." : view.label ? `Nothing here yet. ${isMobile ? "Press and hold an email and choose Move to label" : "Drag an email onto this label"}, or make a rule.` : accounts.some((a) => !a.last_sync_at) ? "Fetching your mail for the first time. This can take a few minutes." : "Nothing here. Enjoy the quiet."}
          </p>
        )}
        {rows.map((row, i) => (
          <div key={`${row.account_id}/${row.key}`} data-mail-row={idOf(row)}>
          {row.related && !rows[i - 1]?.related && <p className="px-4 pb-1 pt-3 text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">Related</p>}
          <div style={{ gridTemplateRows: leaving.has(`${row.account_id}/${row.key}`) ? "0fr" : "1fr", transitionDuration: `${LEAVE_MS}ms` }} className={`grid transition-[grid-template-rows,opacity] ease-out ${leaving.has(`${row.account_id}/${row.key}`) ? "opacity-0" : "opacity-100"}`}>
          <div className={`min-h-0 overflow-hidden transition-opacity duration-150 ${dragging && (idOf(dragging) === idOf(row) || (picked.has(idOf(dragging)) && picked.has(idOf(row)))) ? "opacity-40" : ""}`}>
          <ThreadItem key={`${row.account_id}/${row.key}`} wide={full} onFile={(f) => setViewing(sameEmail(row.files ?? [], f))} quick={isMobile || row.related || pickedRows.length > 0 ? undefined : quickActions(row)} onDragStart={isMobile ? undefined : startDrag} row={row} selected={open?.key === row.key || picked.has(idOf(row))} last={full && !open && picked.size === 0 && lastOpen === idOf(row)} picked={picked.has(idOf(row))} colour={accounts.length > 1 ? accounts.find((a) => a.id === row.account_id)?.color : undefined} people={people} labels={row.labels.filter((id) => id !== view.label).flatMap((id) => labels.filter((l) => l.id === id))} onOpen={(e) => clickRow(e, row)} onMenu={(x, y) => { if (!picked.has(idOf(row))) setPicked(NONE); setMenu({ row, x, y }); }} onSwipe={isMobile && pickedRows.length === 0 ? (a) => (a === "archive" ? moveAway(row, "archive", "Archived") : moveAway(row, "trash", "Moved to Trash")) : undefined} />
          </div>
          </div>
          </div>
        ))}
        {list.hasNextPage && (
          <div ref={older}>
            <button type="button" onClick={() => void list.fetchNextPage()} className="flex min-h-10 w-full items-center justify-center gap-2 p-3 text-sm text-[var(--text-muted)] hover:bg-[var(--hover)]">{list.isFetchingNextPage ? <><Loader2 className="h-4 w-4 animate-spin" />Getting older mail…</> : "Show older"}</button>
          </div>
        )}
      </div>
      {isMobile && (
        <button type="button" onClick={() => write(newMessage())} aria-label="Compose" className="absolute bottom-4 right-4 z-10 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-strong)] text-white shadow-lg"><Pen className="h-5 w-5" /></button>
      )}
    </section>
  );

  const reading = open ? (
    <ConversationPane
      key={open.key}
      open={open}
      showBack={isMobile}
      panel={full ? { onPrev: openAt > 0 ? () => step(-1) : undefined, onNext: openAt >= 0 && openAt < rows.length - 1 ? () => step(1) : undefined } : undefined}
      labels={labels}
      mine={accounts.map((a) => a.email.toLowerCase())}
      prefill={prefill}
      onPrefilled={() => setPrefill(null)}
      onAddEvent={(subject) => setEventFor({ ...open, subject })}
      onRemind={(subject) => setRemindFor({ ...open, subject })}
      onLabel={(t) => setLabelling([t])}
      onSnooze={() => setSnoozing([open])}
      onUnsnooze={() => void mailApi.unsnooze(open.account_id, open.key).then(refresh)}
      onBack={() => setOpen(null)}
      onAct={(action) => void act(open, action)}
      onMove={(action, label) => moveAway(open, action, label)}
      onWrite={write}
      inlineReplies={inlineReplies}
      newestLast={mailSettings?.newest === "bottom"}
      writing={drafts.filter(inPlace).map((d) => (
        <Composer key={`${d.id}:${d.n}`} inline draft={d.draft} accounts={accounts} onClose={() => closeDraft(d.id)} onMinimise={() => undefined} onExpand={() => undefined} onPopOut={() => setPopped((v) => new Set(v).add(d.id))} onCarry={(kept) => carried.current.set(d.id, kept)} onSent={sent} />
      ))}
      markRead={() => { void qc.invalidateQueries({ queryKey: ["mail-overview"] }); void qc.invalidateQueries({ queryKey: ["mail-threads"] }); }}
    />
  ) : (
    !isMobile && !full && (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-[var(--text-muted)]">
        {pickedRows.length > 0
          ? <><CheckSquare className="h-8 w-8 opacity-40" /><p className="text-sm">{conversations(pickedRows.length)} selected</p></>
          : <><Mail className="h-8 w-8 opacity-40" /><p className="text-sm">Pick a conversation to read.</p></>}
      </div>
    )
  );

  // What you're writing. On a computer it's docked along the bottom, above the Ask bar,
  // so the mail behind it stays in reach. On a phone the open one covers the screen.
  const docked = drafts.filter((d) => !inPlace(d));
  const minimisedDrafts = docked.filter((d) => d.id !== dockActive);
  const dock = docked.length > 0 && (
    <div className={isMobile ? "contents" : "pointer-events-none absolute bottom-0 right-4 top-[6%] z-30 flex max-w-[calc(100%-2rem)] flex-row-reverse items-end gap-3"}>
      {docked.map((d) => (
        <Composer
          key={`${d.id}:${d.n}`}
          draft={d.draft}
          accounts={accounts}
          minimised={d.id !== dockActive}
          slot={minimisedDrafts.indexOf(d)}
          onClose={() => closeDraft(d.id)}
          onMinimise={() => setActiveDraft((a) => (a === d.id ? null : a))}
          onExpand={() => setActiveDraft(d.id)}
          onCarry={(kept) => carried.current.set(d.id, kept)}
          onSent={sent}
        />
      ))}
    </div>
  );

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-[var(--bg,transparent)]">
      <div className="relative flex min-h-0 flex-1">
        {!isMobile && rail}
        {full ? (
          // The list keeps the whole width and stays where it is, mounted, so its scroll is
          // kept; the open email covers all of it, search bar included. Folders stay beside it.
          <div className="relative flex min-w-0 flex-1 overflow-hidden">
            {listPane}
            {reading && <section ref={panel} tabIndex={-1} aria-label="Open conversation" data-mail-panel className="mail-panel absolute inset-0 z-20 flex min-w-0 flex-col bg-[var(--bg,var(--surface))] outline-none">{reading}</section>}
          </div>
        ) : (
          <>
            {(!isMobile || !open) && listPane}
            {reading && <div className="flex min-w-0 flex-1 flex-col">{reading}</div>}
          </>
        )}
        {!isMobile && dock}
      </div>
      <AskBar open={open} accounts={accounts} viewing={view.account} compactModel={isMobile} />
      {isMobile && !open && !inFrame && folderBar}
      {isMobile && dock}
      <SharedSheet open={help} onClose={() => setHelp(false)} title="Keyboard shortcuts" size="sm">
        <dl className="space-y-1 pb-2">
          {SHORTCUTS.map(([keys, does]) => (
            <div key={keys} className="flex items-center gap-3 py-1 text-sm">
              <dt className="w-24 shrink-0"><kbd className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 font-mono text-xs text-[var(--text)]">{keys}</kbd></dt>
              <dd className="min-w-0 flex-1 text-[var(--text)]">{does}</dd>
            </div>
          ))}
        </dl>
      </SharedSheet>
      {eventFor && <EventSheet accountId={eventFor.account_id} threadKey={eventFor.key} subject={eventFor.subject} onClose={() => setEventFor(null)} />}
      {remindFor && <ReminderSheet accountId={remindFor.account_id} threadKey={remindFor.key} subject={remindFor.subject} onClose={() => setRemindFor(null)} />}
      {snoozing && <SnoozeSheet onPick={(when) => void snooze(snoozing, when)} onClose={() => setSnoozing(null)} />}
      {settingsOpen && <MailSettingsSheet phone={isMobile} onClose={() => setSettingsOpen(false)} />}
      {viewing && <ListFileViewer key={`${viewing.files[0].message_id}/${viewing.start}`} files={viewing.files} start={viewing.start} onClose={() => setViewing(null)} />}
      {editing && <EditMailboxSheet account={editing} onClose={() => setEditing(null)} />}
      {managing && (
        <MailboxSheet
          accounts={accounts}
          current={view.account}
          onPick={(id) => { setView((v) => ({ ...v, account: id })); setOpen(null); setManaging(false); }}
          onAdd={() => { setManaging(false); setAdding(true); }}
          onEdit={(a) => { setManaging(false); setEditing(a); }}
          onClose={() => setManaging(false)}
          onRemoved={(id) => { setView((v) => (v.account === id ? { ...v, account: undefined } : v)); setOpen(null); refresh(); }}
        />
      )}
      {adding && <AccountSheet onClose={() => setAdding(false)} onSaved={() => { setAdding(false); refresh(); }} />}
      {menu && <ContextMenu open x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={picked.has(idOf(menu.row)) && pickedRows.length > 1 ? pickedItems() : menuItems(menu.row)} />}
      {placeMenu && <ContextMenu open x={placeMenu.x} y={placeMenu.y} onClose={() => setPlaceMenu(null)} items={placeMenu.items} />}
      {labelsOpen && <LabelsSheet labels={labels} current={view.label} top={isMobile ? <button type="button" onClick={() => showRole("snoozed")} className="mb-1 flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-left text-sm text-[var(--text)] hover:bg-[var(--hover)]"><AlarmClock className="h-4 w-4 text-[var(--text-muted)]" />Snoozed</button> : undefined} onPick={showLabel} onClose={() => setLabelsOpen(false)} onRemoved={(id) => { if (view.label === id) showRole("inbox"); }} />}
      {labelling && (
        <LabelPicker
          target={labelling[0]}
          labels={labels}
          onMove={(id) => { moveToLabel(labelling, id); setLabelling(null); }}
          onToInbox={() => { toInbox(labelling); setLabelling(null); }}
          onClose={() => setLabelling(null)}
          onMakeRule={labelling.length === 1 ? () => { setRuleFor(labelling[0]); setLabelling(null); } : undefined}
        />
      )}
      {naming && <NewLabelSheet labels={labels} onMade={(id) => { void qc.invalidateQueries({ queryKey: ["mail-overview"] }); moveToLabel(naming, id, "your new label"); setNaming(null); }} onClose={() => setNaming(null)} />}
      {card}
      {ruleFor && <RuleSheet target={ruleFor} labels={labels} onClose={() => setRuleFor(null)} />}
    </div>
  );
}

interface QuickAction {
  label: string;
  icon: typeof Archive;
  onClick: () => void;
}

function ThreadItem({ row, selected, picked, colour, people, labels, onOpen, onMenu, onSwipe, onDragStart, quick, wide, last, onFile }: { wide: boolean; last: boolean; onFile: (file: ListFile) => void; quick?: QuickAction[]; onDragStart?: (e: ReactPointerEvent<HTMLElement>, row: ThreadRow) => void; row: ThreadRow; selected: boolean; picked: boolean; colour?: string; people: People; labels: MailLabel[]; onOpen: (e: ReactMouseEvent) => void; onMenu: (x: number, y: number) => void; onSwipe?: (action: "archive" | "trash") => void }) {
  const unread = row.unread > 0;
  // Press and hold on a phone is the right-click of a computer.
  const press = useRef<{ timer: number; x: number; y: number } | null>(null);
  const origin = useRef({ x: 0, y: 0 });
  const held = useRef(false);
  // Swipe right to archive, left to delete. Only once you're clearly going sideways.
  const [slide, setSlide] = useState(0);
  // drag: under the finger. back: let go early, springing home. out: let go
  // past the mark, sliding off. shut: the gap it left closing up.
  const [phase, setPhase] = useState<"idle" | "drag" | "back" | "out" | "shut">("idle");
  const [tall, setTall] = useState(0);
  const sideways = useRef(false);
  const wasArmed = useRef(false);
  const shell = useRef<HTMLDivElement>(null);
  const mark = (shell.current?.offsetWidth ?? 360) * SWIPE_AT;
  const armed = Math.abs(slide) > mark;
  const pull = Math.min(1, Math.abs(slide) / mark);
  // Which way it went, kept while it springs home (slide is 0 by then).
  const side = useRef(1);
  if (slide !== 0) side.current = slide > 0 ? 1 : -1;
  const right = side.current > 0;
  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  // Names of what's attached go on a line of their own, under the words.
  const hasFiles = (row.files?.length ?? 0) > 0;
  const sliding: CSSProperties = {
    transform: slide ? `translateX(${slide}px)` : undefined,
    transition: phase === "drag" || phase === "idle" ? undefined : "transform 190ms cubic-bezier(0.2, 0.8, 0.2, 1)",
  };
  // The one you just closed keeps a quiet mark down its edge: where you were, not a selection.
  const face = `${selected ? "bg-[color-mix(in_srgb,var(--accent)_10%,var(--bg,var(--surface)))]" : "bg-[var(--bg,var(--surface))] group-hover/row:bg-[var(--hover)]"} ${last ? "shadow-[inset_3px_0_0_var(--accent)]" : ""}`;
  return (
    <div
      ref={shell}
      className="group/row relative overflow-hidden"
      style={phase === "out" || phase === "shut" ? { height: phase === "shut" ? 0 : tall, transition: "height 170ms cubic-bezier(0.3, 0, 0.2, 1)" } : undefined}
    >
    {(slide !== 0 || phase !== "idle") && (
      <div
        aria-hidden
        className={`absolute inset-0 flex items-center gap-2 px-5 text-sm font-medium text-white transition-opacity duration-150 ${right ? "justify-start bg-[var(--accent-strong)]" : "flex-row-reverse justify-start bg-[var(--danger-fill)]"}`}
        style={{ opacity: armed || phase === "out" || phase === "shut" ? 1 : 0.55 + pull * 0.25 }}
      >
        <span className="transition-transform duration-150" style={{ transform: `scale(${armed ? 1.2 : 0.7 + pull * 0.3})` }}>
          {right ? <Archive className="h-5 w-5" /> : <Trash2 className="h-5 w-5" />}
        </span>
        <span className="transition-opacity duration-150" style={{ opacity: armed ? 1 : 0 }}>{right ? "Archive" : "Delete"}</span>
      </div>
    )}
    <button
      type="button"
      onClick={(e) => { if (held.current) held.current = false; else onOpen(e); }}
      // Shift would otherwise select the text between the two rows.
      onMouseDown={(e) => { if (e.shiftKey || e.ctrlKey || e.metaKey) e.preventDefault(); }}
      onPointerDown={onDragStart ? (e) => onDragStart(e, row) : undefined}
      onContextMenu={(e) => { e.preventDefault(); cancelPress(); onMenu(e.clientX, e.clientY); }}
      onTouchStart={(e) => {
        const t = e.touches[0];
        held.current = false;
        const timer = window.setTimeout(() => { press.current = null; held.current = true; navigator.vibrate?.(12); onMenu(t.clientX, t.clientY); }, 500);
        press.current = { timer, x: t.clientX, y: t.clientY };
        origin.current = { x: t.clientX, y: t.clientY };
        sideways.current = false;
      }}
      onTouchMove={(e) => {
        const t = e.touches[0];
        if (press.current && (Math.abs(t.clientX - press.current.x) > 10 || Math.abs(t.clientY - press.current.y) > 10)) cancelPress();
        const dx = t.clientX - origin.current.x;
        const dy = t.clientY - origin.current.y;
        if (onSwipe && !sideways.current && Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.5) sideways.current = true;
        if (sideways.current && phase !== "out" && phase !== "shut") {
          if (phase !== "drag") setPhase("drag");
          setSlide(dx);
          // A tick as it crosses the mark, either way.
          const now = Math.abs(dx) > mark;
          if (now !== wasArmed.current) {
            wasArmed.current = now;
            if (now) navigator.vibrate?.(10);
          }
        }
      }}
      onTouchEnd={() => {
        cancelPress();
        if (sideways.current && phase === "drag") {
          held.current = true;
          window.setTimeout(() => { held.current = false; }, 300);
          const action = slide > 0 ? "archive" : "trash";
          if (!armed) {
            setPhase("back");
            setSlide(0);
            window.setTimeout(() => setPhase("idle"), 220);
          } else if (prefersReducedMotion()) {
            setPhase("idle");
            setSlide(0);
            onSwipe?.(action);
          } else {
            const width = shell.current?.offsetWidth ?? 360;
            setTall(shell.current?.offsetHeight ?? 0);
            setPhase("out");
            setSlide(slide > 0 ? width : -width);
            window.setTimeout(() => setPhase("shut"), 170);
            window.setTimeout(() => {
              onSwipe?.(action);
              // Still here (it couldn't be moved): back where it was.
              setPhase("idle");
              setSlide(0);
            }, 340);
          }
        }
        sideways.current = false;
        wasArmed.current = false;
      }}
      onTouchCancel={() => { cancelPress(); sideways.current = false; wasArmed.current = false; if (phase === "drag") { setPhase("back"); setSlide(0); window.setTimeout(() => setPhase("idle"), 220); } }}
      aria-current={selected || last ? "true" : undefined}
      aria-pressed={picked ? true : undefined}
      style={{ WebkitTouchCallout: "none", touchAction: "pan-y", ...sliding }}
      className={`relative flex w-full gap-3 border-b border-[var(--border)] text-left transition-colors ${wide ? `items-center px-4 pt-2.5 ${hasFiles ? "pb-10" : "pb-2.5"}` : `px-3 pt-3 ${hasFiles ? "pb-12 md:pb-10" : "pb-3"}`} ${face}`}>
      {picked
        ? <span className={`flex shrink-0 items-center justify-center rounded-full bg-[var(--accent-strong)] text-white ${wide ? "h-7 w-7" : "h-9 w-9"}`}><Check className={wide ? "h-4 w-4" : "h-5 w-5"} /></span>
        : <Avatar person={row.from} people={people} size={wide ? 28 : 36} />}
      {wide ? (
        // One line, as in a full-width list: who, then the subject running into the preview, then when.
        <>
          <span className={`w-44 shrink-0 truncate text-sm ${unread ? "font-bold text-[var(--text)]" : "text-[var(--text-muted)]"}`}>{unread && <span aria-hidden className="mr-1.5 inline-block h-2 w-2 rounded-full bg-[var(--accent)] align-middle" />}{shownName(row.from, people)}{row.count > 1 && <span className="ml-1 font-normal text-[var(--text-muted)]">{row.count}</span>}</span>
          <span className="flex min-w-0 flex-1 items-center gap-2">
            {row.needs_reply && <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--text)_9%,transparent)] px-1.5 py-px text-xs font-medium text-[var(--accent-text)]">Reply</span>}
            <span className="min-w-0 truncate text-sm">
              <span className={unread ? "font-bold text-[var(--text)]" : "text-[var(--text-muted)]"}>{row.subject || "(No subject)"}</span>
              {(row.summary || row.snippet) && <span className="text-[var(--text-muted)]"><span aria-hidden className="mx-1.5">·</span>{row.summary || row.snippet}</span>}
            </span>
          </span>
          {labels.slice(0, 2).map((l) => <LabelPill key={l.id} label={l} />)}
          {row.attachments && !hasFiles && <Paperclip className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />}
          {row.starred && <Star className="h-3.5 w-3.5 shrink-0 fill-[var(--accent)] text-[var(--accent-text)]" />}
          {colour && <span style={{ backgroundColor: colour }} className="h-2 w-2 shrink-0 rounded-full" />}
          <span className={`w-16 shrink-0 text-right text-xs ${unread ? "font-semibold text-[var(--accent-text)]" : "text-[var(--text-muted)]"}`}>{shortWhen(row.at)}</span>
        </>
      ) : (
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className={`min-w-0 flex-1 truncate text-sm ${unread ? "font-bold text-[var(--text)]" : "text-[var(--text-muted)]"}`}>{unread && <span aria-hidden className="mr-1.5 inline-block h-2 w-2 rounded-full bg-[var(--accent)] align-middle" />}{shownName(row.from, people)}{row.count > 1 && <span className="ml-1 font-normal text-[var(--text-muted)]">{row.count}</span>}</span>
          {colour && <span style={{ backgroundColor: colour }} className="h-2 w-2 shrink-0 rounded-full" />}
          <span className={`shrink-0 text-xs ${unread ? "font-medium text-[var(--accent-text)]" : "text-[var(--text-muted)]"}`}>{shortWhen(row.at)}</span>
        </span>
        <span className={`block truncate text-sm ${unread ? "font-semibold text-[var(--text)]" : "text-[var(--text-muted)]"}`}>{row.subject || "(No subject)"}</span>
        <span className="flex items-center gap-1.5">
          {row.needs_reply && <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--text)_9%,transparent)] px-1.5 py-px text-xs font-medium text-[var(--accent-text)]">Reply</span>}
          <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-muted)]">{row.summary || row.snippet}</span>
          {labels.slice(0, 2).map((l) => <LabelPill key={l.id} label={l} />)}
          {row.attachments && !hasFiles && <Paperclip className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />}
          {row.starred && <Star className="h-3 w-3 shrink-0 fill-[var(--accent)] text-[var(--accent-text)]" />}
        </span>
      </span>
      )}
    </button>
    {/* Over the row, not inside its button: each name is a button of its own. The space
        for it is the row's extra padding, and anywhere between the names still opens the email. */}
    {hasFiles && <FileChips files={row.files} total={row.files_total} room={wide ? CHIPS_FULL : CHIPS_SPLIT} onOpen={onFile} style={sliding} className={`absolute ${wide ? "bottom-2.5 left-[15.25rem] right-4" : "bottom-2.5 left-[3.75rem] right-3"}`} />}
    {quick && (
      <div role="group" aria-label="Quick actions" className={`absolute ${wide ? "right-3 top-[7px]" : hasFiles ? "bottom-10 right-2" : "bottom-2 right-2"} flex items-center gap-0.5 rounded-lg border border-[var(--border)] p-0.5 opacity-0 shadow-sm transition-opacity duration-100 focus-within:opacity-100 group-hover/row:opacity-100 ${selected ? "bg-[var(--surface)]" : "bg-[var(--bg,var(--surface))]"}`}>
        {quick.map((q) => (
          <button key={q.label} type="button" aria-label={q.label} title={q.label} onClick={q.onClick} className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--text)]">
            <q.icon className="h-4 w-4" />
          </button>
        ))}
      </div>
    )}
    </div>
  );
}

function ConversationPane({ open, showBack, panel, labels, mine, prefill, onPrefilled, onAddEvent, onRemind, onLabel, onSnooze, onUnsnooze, onBack, onAct, onMove, onWrite, inlineReplies = false, newestLast = false, writing = [], markRead }: {
  open: Open;
  showBack: boolean;
  /** Opened over the full-width list: a way back to it, and on to the next one. */
  panel?: { onPrev?: () => void; onNext?: () => void };
  labels: MailLabel[];
  mine: string[];
  prefill: string | null;
  onPrefilled: () => void;
  onAddEvent: (subject: string) => void;
  onRemind: (subject: string) => void;
  onLabel: (t: LabelTarget) => void;
  onSnooze: () => void;
  onUnsnooze: () => void;
  onBack: () => void;
  onAct: (a: ThreadAction) => void;
  onMove: (a: "archive" | "trash", label: string) => void;
  onWrite: (d: Draft) => void;
  /** Replies are written here, next to the newest email, not in the dock. */
  inlineReplies?: boolean;
  /** The newest email is at the bottom, and the reply box under it. Otherwise both are at the top. */
  newestLast?: boolean;
  /** The replies and forwards being written in this conversation. */
  writing?: ReactElement[];
  markRead: () => void;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["mail-conversation", open.account_id, open.key],
    queryFn: () => mailApi.conversation(open.account_id, open.key),
    // A reply on its way: look again soon, so it settles into the conversation as sent.
    refetchInterval: (q) => (q.state.data?.messages.some((m) => m.outgoing && m.outgoing.status !== "failed") ? 3000 : false),
  });
  const aliasInfo = useThreadAliases(open.account_id, open.key);
  const marked = useRef(false);
  useEffect(() => {
    if (!data || marked.current || data.messages.every((m) => m.seen)) return;
    marked.current = true;
    void mailApi.act(open.account_id, open.key, "read").then(markRead).catch(() => undefined);
  }, [data, open, markRead]);

  const addresses = useMemo(() => [...new Set((data?.messages ?? []).map((m) => m.from.addr.toLowerCase()))].sort(), [data]);
  const { data: people = {} as People } = useQuery({ queryKey: ["mail-known-people", addresses], queryFn: () => mailApi.knownPeople(addresses), enabled: addresses.length > 0, staleTime: 5 * 60_000 });
  // A reply Chat drafted: open it ready to check and send.
  useEffect(() => {
    if (!data || !prefill) return;
    const newest = data.messages.findLast((m) => !m.outgoing) ?? data.messages[data.messages.length - 1];
    const own = mine.includes(newest.from.addr.toLowerCase());
    onWrite({
      account_id: open.account_id, to: own ? newest.to.map((p) => p.addr).join(", ") : newest.reply_to || newest.from.addr,
      subject: data.subject.toLowerCase().startsWith("re:") ? data.subject : `Re: ${data.subject}`, reply_to: newest.id, thread_key: open.key,
      html: asParagraphs(prefill), quoting: "Drafted in Chat. Check it before sending. The email you're replying to will be quoted below this.",
    });
    onPrefilled();
  }, [data, prefill]); // eslint-disable-line react-hooks/exhaustive-deps

  // r, a, f, s and u, as people know them. Filled in below, once the conversation's here.
  const keys = useRef<Record<string, (() => void) | undefined>>({});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable], [data-mail-composer]")) return;
      if (document.querySelector('[role="menu"], [role="dialog"]')) return;
      const run = keys.current[e.key];
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Newest at the bottom: start there, or at the first one you haven't read.
  const scroller = useRef<HTMLDivElement>(null);
  const placedAt = useRef(false);
  useEffect(() => {
    if (!data || placedAt.current) return;
    placedAt.current = true;
    if (!newestLast || data.messages.length < 2) return;
    const from = data.messages.find((m) => !m.seen && !m.outgoing) ?? data.messages.findLast((m) => !m.outgoing);
    const box = scroller.current;
    const at = from && box?.querySelector(`[data-message="${CSS.escape(from.id)}"]`);
    if (box && at) box.scrollTop += at.getBoundingClientRect().top - box.getBoundingClientRect().top - 8;
  }, [data, newestLast]);
  const [showAll, setShowAll] = useState(false);
  const [offerClosed, setOfferClosed] = useState(false);
  const [shareWays, setShareWays] = useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();

  const iconButton = "flex h-10 w-10 shrink-0 items-center justify-center md:h-9 md:w-9 rounded-lg text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)] disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-[var(--text-muted)]";
  const backToList = panel && <button type="button" onClick={onBack} aria-label="Back to the list" title="Back to the list (Esc)" className={iconButton}><ArrowLeft className="h-5 w-5" /></button>;
  if (isLoading) return <>{backToList && <header className="flex items-center border-b border-[var(--border)] px-3 py-2">{backToList}</header>}<div className="flex flex-1 items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-[var(--text-muted)]" /></div></>;
  if (isError || !data) return <>{backToList && <header className="flex items-center border-b border-[var(--border)] px-3 py-2">{backToList}</header>}<p className="p-6 text-sm text-[var(--text-muted)]">Couldn't open this conversation.</p></>;
  // What a reply answers: the newest email that's really in the mailbox, not one still on its way.
  const last = data.messages.findLast((m) => !m.outgoing) ?? data.messages[data.messages.length - 1];
  const starred = data.messages.some((m) => m.starred);
  const isMine = (addr: string) => mine.includes(addr.toLowerCase());
  const others = (people: { addr: string }[]) => people.map((p) => p.addr).filter((a) => a && !isMine(a));
  // Replying to your own message means writing to whoever you sent it to.
  const whoTo = (m: Message) => {
    const to = isMine(m.from.addr) ? others(m.to) : [m.reply_to || m.from.addr];
    return { to, rest: [...new Set([...others(m.to), ...others(m.cc)])].filter((a) => !to.includes(a)) };
  };
  const everyoneElse = whoTo(last).rest;
  // Someone who isn't you and isn't in your Contacts yet.
  const sender = data.messages.findLast((m) => !m.outgoing && !isMine(m.from.addr))?.from;
  const stranger = !!sender && !people[sender.addr.toLowerCase()];
  const addSender = () => {
    if (!sender) return;
    void mailApi.addContact(sender.name, sender.addr)
      .then(() => { toast.success(`${sender.name || sender.addr} is in your Contacts.`); void qc.invalidateQueries({ queryKey: ["mail-known-people"] }); })
      .catch((e) => toast.error(apiErrorMessage(e, "Couldn't add that contact.")));
  };
  // The gist as words anyone can read (a link to your mailbox would open for nobody else).
  const share = async () => {
    const who = last.from.name || last.from.addr;
    const gist = (data.summary || last.text || "").replace(/\s+\n/g, "\n").trim().slice(0, 1200);
    const words = `${data.subject || "(No subject)"}\nFrom ${who}, ${new Date(last.at).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })}\n\n${gist}`;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: data.subject, text: words });
        return;
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(words);
      toast.success("Copied. Paste it into a message.");
    } catch {
      toast.error("Couldn't copy that.");
    }
  };
  // Into a Rooms conversation: the subject, who it's from and a short piece of
  // it, as a draft you can trim before sending. The link is to your own
  // mailbox, so it opens for you and nobody else.
  const shareInRooms = () => {
    const who = last.from.name || last.from.addr;
    const on = new Date(last.at).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
    const gist = (data.summary || last.text || "").replace(/\s*\n\s*/g, " ").replace(/\s+/g, " ").trim();
    const excerpt = gist.length > 500 ? `${gist.slice(0, 500).replace(/\s+\S*$/, "")}…` : gist;
    const link = `/mail?open=${open.account_id}/${encodeURIComponent(open.key)}`;
    const text = [
      `**${(data.subject || "(No subject)").replace(/\*/g, "")}**`,
      `Email from ${who}, ${on}`,
      ...(excerpt ? ["", `> ${excerpt}`] : []),
      "",
      `[Open the email](${link}) (opens only for me)`,
    ].join("\n");
    sendInRooms(navigate, { text });
  };
  const reSubject = data.subject.toLowerCase().startsWith("re:") ? data.subject : `Re: ${data.subject}`;
  const viaAlias = replyAlias(aliasInfo, data.messages.map((m) => m.id));
  const reply = (m: Message, all: boolean) => {
    const who = whoTo(m);
    onWrite({
      account_id: open.account_id, to: who.to.join(", "), cc: all ? who.rest.join(", ") : "", subject: reSubject, reply_to: m.id, thread_key: open.key,
      quoting: `The email you're replying to will be quoted below this.`,
      ...(viaAlias && viaAlias.send_as !== "refused" ? { from_alias: viaAlias.address, from_alias_note: sendAsNote(viaAlias.send_as, viaAlias.send_as_text) } : {}),
    });
  };
  const forward = (m: Message) => onWrite({
    account_id: open.account_id, to: "", subject: data.subject.toLowerCase().startsWith("fwd:") ? data.subject : `Fwd: ${data.subject}`, forward_of: m.id, thread_key: open.key,
    quoting: m.attachments.length ? `The original email and its ${m.attachments.length === 1 ? "attachment" : `${m.attachments.length} attachments`} will be included below this.` : "The original email will be included below this.",
  });
  keys.current = {
    r: () => reply(last, false),
    a: () => reply(last, true),
    f: () => forward(last),
    s: () => onAct(starred ? "unstar" : "star"),
    u: () => { onAct("unread"); onBack(); },
  };
  // A long conversation you've already read: the first and the newest, the rest a tap away.
  // A reply still on its way is never tucked away.
  const settled = data.messages.filter((m) => !m.outgoing);
  const middle = settled.slice(1, -1);
  const tucked = !showAll && middle.length >= 2 && middle.every((m) => m.seen);
  const shown = tucked ? [settled[0], last, ...data.messages.filter((m) => m.outgoing)] : data.messages;
  const earlier = (
    <button type="button" onClick={() => setShowAll(true)} className="flex min-h-10 w-full items-center gap-3 px-1 text-xs font-medium text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)]">
      <span className="flex w-9 shrink-0 justify-center"><ChevronDown className="h-3.5 w-3.5" /></span>Show {middle.length} earlier messages
    </button>
  );
  const myAddress = isMine(last.from.addr) ? last.from : [...last.to, ...last.cc].find((p) => isMine(p.addr)) ?? { name: "", addr: mine[0] ?? "" };
  // The reply box, or a line to start one from: beside your picture, next to the newest email.
  const answering = inlineReplies && (writing.length > 0 ? writing : [
    <button key="start" type="button" data-testid="mail-reply-here" onClick={() => reply(last, false)} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 text-left text-sm text-[var(--text-muted)] transition-colors hover:border-[var(--highlight)] hover:text-[var(--text)]">
      <Reply className="h-4 w-4 shrink-0" /><span className="min-w-0 truncate">Reply to {personName(isMine(last.from.addr) && last.to[0] ? last.to[0] : last.from)}</span>
    </button>,
  ]).map((box, i) => (
    <div key={(box as ReactElement).key ?? i} className="flex items-start gap-3 px-1">
      <span className="mt-1 shrink-0"><Avatar person={myAddress} people={people} own /></span>{box}
    </div>
  ));
  const action = "inline-flex h-10 shrink-0 items-center gap-1.5 md:h-8 whitespace-nowrap rounded-lg border border-[var(--border)] px-2.5 text-xs text-[var(--text)] transition-colors hover:border-[var(--highlight)]";
  // In the wide panel the words keep to a comfortable width, in the middle.
  const column = panel ? "px-[max(1rem,calc((100%-60rem)/2))]" : "px-4";
  return (
    <>
      <header className="flex items-center gap-1 border-b border-[var(--border)] px-3 py-2">
        {showBack && <button type="button" onClick={onBack} aria-label="Back" className={iconButton}><ArrowLeft className="h-5 w-5" /></button>}
        {backToList}
        {/* On a phone the buttons leave the subject a few letters: it gets its own lines below. */}
        {showBack ? <span className="flex-1" /> : <h2 className="min-w-0 flex-1 truncate px-1 text-[15px] font-semibold text-[var(--text)]">{data.subject || "(No subject)"}</h2>}
        {panel && (
          <>
            <button type="button" onClick={panel.onPrev} disabled={!panel.onPrev} aria-label="Previous conversation" title="Previous conversation (k)" className={iconButton}><ChevronUp className="h-[18px] w-[18px]" /></button>
            <button type="button" onClick={panel.onNext} disabled={!panel.onNext} aria-label="Next conversation" title="Next conversation (j)" className={iconButton}><ChevronDown className="h-[18px] w-[18px]" /></button>
            <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-[var(--border)]" />
          </>
        )}
        <button type="button" onClick={() => onAct(starred ? "unstar" : "star")} aria-label={starred ? "Remove star" : "Star"} title={starred ? "Remove star (s)" : "Star (s)"} className={iconButton}><Star className={`h-[18px] w-[18px] ${starred ? "fill-[var(--accent)] text-[var(--accent-text)]" : ""}`} /></button>
        <button type="button" onClick={() => onLabel({ account_id: open.account_id, key: open.key, from: data.messages[0].from, subject: data.subject, labels: data.labels })} aria-label="Label" title="Label" className={iconButton}><Tag className="h-[18px] w-[18px]" /></button>
        <button type="button" onClick={onSnooze} aria-label="Snooze" title="Snooze" className={iconButton}><AlarmClock className="h-[18px] w-[18px]" /></button>
        <button type="button" onClick={() => onMove("archive", "Archived")} aria-label="Archive" className={iconButton}><Archive className="h-[18px] w-[18px]" /></button>
        <button type="button" onClick={() => onMove("trash", "Moved to Trash")} aria-label="Move to Trash" className={iconButton}><Trash2 className="h-[18px] w-[18px]" /></button>
      </header>
      <div className="promptly-scroll flex shrink-0 gap-1.5 overflow-x-auto border-b border-[var(--border)] px-3 py-2">
        <button type="button" onClick={() => reply(last, false)} className={action}><Reply className="h-3.5 w-3.5" />Reply</button>
        {everyoneElse.length > 0 && <button type="button" onClick={() => reply(last, true)} className={action}><ReplyAll className="h-3.5 w-3.5" />Reply all</button>}
        <button type="button" onClick={() => forward(last)} className={action}><Forward className="h-3.5 w-3.5" />Forward</button>
        <button type="button" onClick={() => onAddEvent(data.subject)} className={action}><CalendarPlus className="h-3.5 w-3.5" />Add to calendar</button>
        <button type="button" onClick={() => onRemind(data.subject)} className={action}><CheckSquare className="h-3.5 w-3.5" />Remind me</button>
        {stranger && <button type="button" onClick={addSender} className={action}><UserPlus className="h-3.5 w-3.5" />Add to Contacts</button>}
        <button type="button" onClick={() => setShareWays(true)} className={action}><Share2 className="h-3.5 w-3.5" />Share</button>
        <ShareWaysSheet
          open={shareWays}
          onClose={() => setShareWays(false)}
          title="Share this email"
          what={data.subject || "(No subject)"}
          onRooms={shareInRooms}
          onOther={() => void share()}
        />
      </div>
      <div ref={scroller} className={`promptly-scroll min-h-0 flex-1 space-y-3 overflow-y-auto py-4 ${column}`}>
        {showBack && <h2 className="line-clamp-3 text-lg font-semibold leading-snug text-[var(--text)]">{data.subject || "(No subject)"}</h2>}
        {data.suggest && !offerClosed && (
          <div className="flex items-center gap-2 rounded-xl border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)]">
            {data.suggest === "bill" ? <CheckSquare className="h-4 w-4 shrink-0 text-[var(--accent-text)]" /> : <CalendarPlus className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />}
            <span className="min-w-0 flex-1">{data.suggest === "bill" ? "This looks like a bill." : "This looks like a booking or a date to keep."}</span>
            <button type="button" onClick={() => (data.suggest === "bill" ? onRemind(data.subject) : onAddEvent(data.subject))} className="inline-flex min-h-10 shrink-0 items-center rounded-lg bg-[color-mix(in_srgb,var(--text)_9%,transparent)] px-3 text-xs font-medium text-[var(--accent-text)] md:min-h-8">
              {data.suggest === "bill" ? "Remind me to pay it" : "Add to calendar"}
            </button>
            <button type="button" onClick={() => setOfferClosed(true)} aria-label="Not now" className="flex h-10 w-8 shrink-0 items-center justify-center text-[var(--text-muted)] md:h-8"><X className="h-4 w-4" /></button>
          </div>
        )}
        {data.summary && (
          <p className="flex gap-2 rounded-xl bg-[color-mix(in_srgb,var(--text)_7%,transparent)] px-3 py-2.5 text-sm text-[var(--text)]">
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-text)]" /><span className="min-w-0">{data.summary}</span>
          </p>
        )}
        {data.snoozed_until && (
          <p className="flex items-center gap-2 rounded-lg bg-[color-mix(in_srgb,var(--text)_7%,transparent)] px-3 py-2 text-xs text-[var(--text)]">
            <AlarmClock className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" /><span className="flex-1">Snoozed until {new Date(data.snoozed_until).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}</span>
            <button type="button" onClick={onUnsnooze} className="font-medium text-[var(--accent-text)]">Back to Inbox</button>
          </p>
        )}
        <AliasNotes info={aliasInfo} accountId={open.account_id} threadKey={open.key} />
        {data.labels.length > 0 && <div className="flex flex-wrap gap-1.5">{labels.filter((l) => data.labels.includes(l.id)).map((l) => <LabelPill key={l.id} label={l} />)}</div>}
        {!newestLast && answering}
        <div className="divide-y divide-[var(--border)]">
          {(newestLast ? shown : [...shown].reverse()).map((m) => (
            <div key={m.id} data-message={m.id}>
              {tucked && !newestLast && m === settled[0] && <div className="border-b border-[var(--border)]">{earlier}</div>}
              <MessageCard
                message={m}
                people={people}
                own={isMine(m.from.addr)}
                startOpen={m === last || !m.seen || !!m.outgoing}
                onReply={m.outgoing ? undefined : (all) => reply(m, all)}
                onForward={m.outgoing ? undefined : () => forward(m)}
                replyAll={whoTo(m).rest.length > 0}
              />
              {tucked && newestLast && m === settled[0] && <div className="border-t border-[var(--border)]">{earlier}</div>}
            </div>
          ))}
        </div>
        {newestLast && answering}
      </div>
    </>
  );
}

function inviteWhen(i: MailInvite): string {
  if (i.all_day) {
    const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
    return i.end && i.end !== i.start ? `${day(i.start)} to ${day(i.end)}` : `${day(i.start)}, all day`;
  }
  const start = new Date(i.start);
  const words = start.toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  return i.end ? `${words} to ${new Date(i.end).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : words;
}

/** An invitation, answered here: it goes in your calendar and the organiser gets told. */
function InviteCard({ message }: { message: Message }) {
  const invite = message.invite!;
  const qc = useQueryClient();
  const [answer, setAnswer] = useState<InviteAnswer | null>(invite.answer);
  const [eventUrl, setEventUrl] = useState(invite.event_url);
  const [busy, setBusy] = useState(false);
  const say = async (next: InviteAnswer) => {
    setBusy(true);
    try {
      const got = await mailApi.rsvp(message.id, next);
      setAnswer(got.answer);
      setEventUrl(got.event_url);
      toast.success(next === "declined" ? "Declined." : `Added to your calendar${got.told_organiser ? " and the organiser's been told" : ""}.`);
      void qc.invalidateQueries({ queryKey: ["mail-conversation"] });
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't answer that."));
    } finally {
      setBusy(false);
    }
  };
  const button = (value: InviteAnswer, label: string) => (
    <button key={value} type="button" disabled={busy} aria-pressed={answer === value} onClick={() => void say(value)} className={`h-8 rounded-lg px-3 text-xs font-medium disabled:opacity-60 ${answer === value ? "bg-[var(--accent-strong)] text-white" : "border border-[var(--border)] text-[var(--text)] hover:border-[var(--highlight)]"}`}>{label}</button>
  );
  const replied = invite.method === "REPLY" ? invite.attendees.find((a) => a.said) : undefined;
  return (
    <div className="mb-3 rounded-xl border border-[var(--highlight)] bg-[var(--highlight-soft)] p-3 text-sm">
      <p className={`font-medium text-[var(--text)] ${invite.cancelled ? "line-through" : ""}`}>{invite.title}</p>
      <p className="text-xs text-[var(--text-muted)]">{inviteWhen(invite)}{invite.location ? ` · ${invite.location}` : ""}</p>
      {invite.organizer && invite.method !== "REPLY" && <p className="text-xs text-[var(--text-muted)]">From {invite.organizer.name || invite.organizer.addr}</p>}
      {!invite.zone_sure && <p className="mt-1 text-xs text-[var(--warning)]">The invite's time zone isn't clear, so check the time.</p>}
      {invite.repeats && !invite.cancelled && invite.method !== "REPLY" && <p className="mt-1 text-xs text-[var(--text-muted)]">This repeats. Only the first date goes in your calendar for now.</p>}
      {replied ? (
        <p className="mt-2 text-xs text-[var(--text)]">{replied.name || replied.addr} said {replied.said === "going" ? "yes" : replied.said === "maybe" ? "maybe" : "no"}.</p>
      ) : invite.cancelled ? (
        <div className="mt-2 flex items-center gap-3 text-xs">
          <span className="font-medium text-[var(--danger)]">Cancelled</span>
          {eventUrl && <button type="button" disabled={busy} onClick={() => void mailApi.removeCancelled(message.id).then(() => setEventUrl(null))} className="font-medium text-[var(--accent-text)]">Remove from my calendar</button>}
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {button("going", "Yes")}{button("maybe", "Maybe")}{button("declined", "No")}
          {eventUrl && <RouterLink to={eventUrl} className="ml-1 text-xs font-medium text-[var(--accent-text)]">Open in Calendar</RouterLink>}
        </div>
      )}
    </div>
  );
}

/** In Sent, an email that hasn't gone yet: counting down while it can still be taken
 *  back, then going, or saying it's being tried again. */
function OnItsWay({ send, canReopen, onUndo }: { send: OutgoingSend; canReopen: boolean; onUndo: () => void }) {
  const left = () => Math.ceil((new Date(send.send_at).getTime() - Date.now()) / 1000);
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    setSeconds(left());
    const tick = window.setInterval(() => setSeconds(left()), 500);
    return () => window.clearInterval(tick);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [send.send_at]);
  const held = send.can_undo && seconds > 0;
  const state = send.error || (held ? `Sending in ${seconds} s` : "Sending…");
  return (
    <div role="status" className="mx-3 mb-2 flex items-center gap-3 rounded-lg border border-[var(--border)] px-3 py-2 text-xs text-[var(--text)]">
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{send.subject || "(No subject)"}</span>
        <span className="block truncate text-[var(--text-muted)]">To {send.to.join(", ") || "…"} · {state}</span>
      </span>
      {held && <button type="button" onClick={onUndo} className="-my-2 h-10 shrink-0 px-1 font-medium text-[var(--accent-text)] md:my-0 md:h-7">{canReopen ? "Undo" : "Don't send"}</button>}
    </div>
  );
}

/** A reply that couldn't go: why, and a way to send it again or let it go. */
function NotSent({ outboxId, error }: { outboxId: string; error: string }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = async (what: "retry" | "dismiss") => {
    setBusy(true);
    try {
      await (what === "retry" ? mailApi.retrySend(outboxId) : mailApi.dismissSend(outboxId));
      await qc.invalidateQueries({ queryKey: ["mail-conversation"] });
      void qc.invalidateQueries({ queryKey: ["mail-overview"] });
    } catch (e) {
      toast.error(apiErrorMessage(e, what === "retry" ? "Couldn't try that again." : "Couldn't remove that."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mx-3 mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] px-3 py-2 text-xs text-[var(--text)]">
      <span className="min-w-0 flex-1">{error || "This reply couldn't be sent."}</span>
      <button type="button" disabled={busy} onClick={() => void run("retry")} className="font-medium text-[var(--accent-text)] disabled:opacity-60">Try again</button>
      <button type="button" disabled={busy} onClick={() => void run("dismiss")} className="text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-60">Remove</button>
    </div>
  );
}

/** One email in a conversation: a line when it's closed, the whole of it when it's open.
 *  Flat on the page, its words lined up under the name. */
function MessageCard({ message, people, own, startOpen, onReply, onForward, replyAll }: { message: Message; people: People; own: boolean; startOpen: boolean; onReply?: (all: boolean) => void; onForward?: () => void; replyAll?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const [dated, setDated] = useState(false);
  const fullDate = new Date(message.at).toLocaleString([], { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" });
  const small = "flex h-10 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)] md:h-8 md:w-8";
  const [viewing, setViewing] = useState<number | null>(null);
  const files = useSavedAttachments(message.id);
  const outgoing = message.outgoing;
  const failed = outgoing?.status === "failed";
  const name = shownName(message.from, people);
  return (
    <article className={failed ? "rounded-lg bg-[color-mix(in_srgb,var(--danger)_5%,transparent)]" : ""}>
      <div className="flex items-center">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-1 py-3 text-left">
          <Avatar person={message.from} people={people} own={own} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-[var(--text)]">{name}{open && name !== message.from.addr && <span className="ml-1.5 hidden text-xs font-normal text-[var(--text-muted)] md:inline">&lt;{message.from.addr}&gt;</span>}</span>
            <span className="block truncate text-xs text-[var(--text-muted)]">{open ? `to ${message.to.map(personName).join(", ") || "you"}` : message.text.slice(0, 160)}</span>
          </span>
        </button>
        {/* The short time is enough at a glance. Tap it for the whole date. */}
        {outgoing ? (
          <span role="status" className={`inline-flex shrink-0 items-center gap-1 pl-2 pr-1 text-xs ${failed ? "font-medium text-[var(--danger)]" : "text-[var(--text-muted)]"}`}>
            {!failed && <Loader2 className="h-3 w-3 animate-spin" />}{failed ? "Not sent" : "Sending…"}
          </span>
        ) : (
          <button type="button" onClick={() => setDated((v) => !v)} aria-expanded={dated} aria-label={`Sent ${fullDate}`} title={fullDate} className="flex h-10 min-w-10 shrink-0 items-center justify-end px-2 text-xs text-[var(--text-muted)] hover:text-[var(--text)]">{shortWhen(message.at)}</button>
        )}
        {open && onReply && (
          <>
            <button type="button" onClick={() => onReply(false)} aria-label="Reply" title="Reply to this email" className={small}><Reply className="h-4 w-4" /></button>
            {replyAll && <button type="button" onClick={() => onReply(true)} aria-label="Reply all" title="Reply to everyone on this email" className={small}><ReplyAll className="h-4 w-4" /></button>}
            {onForward && <button type="button" onClick={onForward} aria-label="Forward" title="Forward this email" className={small}><Forward className="h-4 w-4" /></button>}
          </>
        )}
      </div>
      {failed && outgoing && <NotSent outboxId={outgoing.id} error={outgoing.error} />}
      {dated && <p className="px-1 pb-2 text-xs text-[var(--text-muted)] md:pl-[3.25rem]">Sent {fullDate}</p>}
      {open && (
        <div className="px-1 pb-5 md:pl-[3.25rem]">
          {message.invite && <InviteCard message={message} />}
          <MessageBody html={message.html} text={message.text} subject={message.subject} remoteImages={message.remote_images} clipped={message.html_clipped} />
          {message.attachments.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {message.attachments.map((a, i) => (
                <span key={a.part} className="inline-flex max-w-full items-center rounded-lg bg-[var(--hover)] text-xs text-[var(--text)]">
                  <button type="button" onClick={() => setViewing(i)} title={`Open ${a.name}`} className="flex min-w-0 items-center gap-1.5 rounded-l-lg py-1.5 pl-2.5 pr-1 hover:text-[var(--accent-text)]"><Paperclip className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{a.name}</span></button>
                  <DownloadButton messageId={message.id} part={a.part} name={a.name} className="flex h-8 w-8 shrink-0 items-center justify-center text-[var(--text-muted)] hover:text-[var(--text)]" doneClassName="!text-[#2E9E5B]" />
                  <SaveToFiles saved={files.saved.has(a.part)} saving={files.saving.has(a.part)} onSave={() => void files.save(a.part)} name={a.name} className="h-8 w-8" />
                </span>
              ))}
            </div>
          )}
        </div>
      )}
      {viewing !== null && <AttachmentViewer messageId={message.id} attachments={message.attachments} start={viewing} saved={files.saved} saving={files.saving} onSave={(part) => void files.save(part)} onClose={() => setViewing(null)} />}
    </article>
  );
}

/** One question in the Ask conversation; no answer yet while it's being read. */
type AskTurnShown = { q: string; a?: string; read?: number; hint?: string };

/** Always there, never in the way. It knows which conversation you've got open,
 *  and says which model will read your mail before you press anything. */
function AskBar({ open, accounts, viewing, compactModel }: { open: Open | null; accounts: MailAccount[]; viewing?: string; compactModel: boolean }) {
  const selected = useSelectedModel();
  const [question, setQuestion] = useState("");
  // This conversation with the assistant: every question and answer stays on
  // screen; the last few go back with a follow-up ("and the Nelly?") so it makes
  // sense. Starts again when you close it or open another email.
  const [turns, setTurns] = useState<AskTurnShown[]>([]);
  const thread = useRef<HTMLDivElement | null>(null);
  useEffect(() => { thread.current?.scrollTo({ top: thread.current.scrollHeight, behavior: "smooth" }); }, [turns]);
  const [busy, setBusy] = useState(false);
  // Follows the mailbox you're looking at, until you choose otherwise.
  const [scope, setScope] = useState<string | undefined>(viewing);
  const [choosing, setChoosing] = useState(false);
  useEffect(() => setScope(viewing), [viewing]);
  useEffect(() => setTurns([]), [open?.key, scope]);
  const scoped = accounts.find((a) => a.id === scope);
  const canScope = accounts.length > 1 && !open;

  const ask = async () => {
    const q = question.trim();
    if (!q || busy) return;
    if (!selected) return toast.error("Pick a model first.");
    setBusy(true);
    const history = turns.filter((t) => t.a !== undefined).slice(-4).map((t) => ({ q: t.q, a: t.a as string }));
    setTurns((all) => [...all, { q }]);
    setQuestion("");
    try {
      const got = await mailApi.ask({ question: q, provider_id: selected.provider_id, model_id: selected.model_id, account_id: open?.account_id ?? scoped?.id, thread_key: open?.key, history });
      setTurns((all) => all.map((t, i) => (i === all.length - 1 ? { q, a: got.answer, read: got.read, hint: got.hint } : t)));
    } catch (e) {
      // Put the question back so it isn't lost.
      setTurns((all) => all.slice(0, -1));
      setQuestion(q);
      toast.error(apiErrorMessage(e, "Couldn't get an answer."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border-t border-[var(--border)] bg-[var(--surface)] px-3 py-2">
      {turns.length > 0 && (
        <div className="relative mx-auto mb-2 max-w-3xl rounded-xl bg-[color-mix(in_srgb,var(--text)_7%,transparent)] text-sm text-[var(--text)]">
          <button type="button" onClick={() => setTurns([])} aria-label="Close this conversation" title="Close" className="absolute right-2 top-2 z-10 rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--hover)]"><X className="h-4 w-4" /></button>
          <div ref={thread} className="promptly-scroll flex max-h-[min(55vh,32rem)] flex-col gap-3 overflow-y-auto p-3 pr-9" aria-live="polite">
            {turns.map((t, i) => (
              <div key={i} className="flex flex-col gap-1.5">
                <p className="ml-8 self-end whitespace-pre-wrap rounded-2xl rounded-br-md bg-[var(--surface-2)] px-3 py-1.5">{t.q}</p>
                {t.a === undefined ? (
                  <p className="flex items-center gap-2 text-xs text-[var(--text-muted)]"><Loader2 className="h-3.5 w-3.5 animate-spin" />Reading your mail…</p>
                ) : (
                  <>
                    <div className="prose prose-sm max-w-none break-words text-[var(--text)] dark:prose-invert prose-p:my-1 prose-ul:my-1 prose-ol:my-1 prose-li:my-0.5 prose-strong:text-[var(--text)] prose-a:text-[var(--accent-text)]">
                      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: ({ node: _n, children, ...p }) => <a {...p} target="_blank" rel="noopener noreferrer">{children}</a> }}>{t.a}</ReactMarkdown>
                    </div>
                    <p className="text-xs text-[var(--text-muted)]">From {t.read} {t.read === 1 ? "email" : "emails"}. AI can get things wrong, so check anything important.</p>
                    {t.hint && <p className="text-xs text-[var(--text-muted)]">{t.hint}</p>}
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="mx-auto flex max-w-3xl items-center gap-2">
        {canScope && (
          <div className="relative shrink-0">
            <button type="button" onClick={() => setChoosing((v) => !v)} aria-haspopup="menu" aria-expanded={choosing} aria-label={`Asking about ${scoped?.email ?? "all mailboxes"}. Change`} title="Which mailbox to ask about" className="inline-flex h-10 max-w-[10rem] items-center gap-1.5 rounded-xl bg-[var(--hover)] px-3 text-xs text-[var(--text)]">
              {scoped && <span style={{ backgroundColor: scoped.color }} className="h-2 w-2 shrink-0 rounded-full" />}
              <span className="min-w-0 truncate">{scoped?.email ?? "All mailboxes"}</span>
              <ChevronUp className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform ${choosing ? "rotate-180" : ""}`} />
            </button>
            {choosing && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setChoosing(false)} />
                <div role="menu" className="promptly-scroll absolute bottom-full left-0 z-40 mb-1 max-h-72 w-64 max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1 shadow-xl">
                  <p className="px-2.5 py-1 text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">Ask about</p>
                  {[undefined, ...accounts].map((a) => (
                    <button key={a?.id ?? "all"} type="button" role="menuitemradio" aria-checked={scope === a?.id} onClick={() => { setScope(a?.id); setChoosing(false); }} className="flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm text-[var(--text)] hover:bg-[var(--hover)]">
                      {a && <span style={{ backgroundColor: a.color }} className="h-2.5 w-2.5 shrink-0 rounded-full" />}
                      <span className="min-w-0 flex-1 truncate">{a?.email ?? "All mailboxes"}</span>
                      {scope === a?.id && <Check className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl bg-[var(--hover)] px-3">
          {busy ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent-text)]" /> : <Sparkles className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />}
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void ask(); }}
            placeholder={open ? "Ask about this conversation…" : scoped ? `Ask about ${scoped.email}…` : "Ask about your mail…"}
            aria-label="Ask about your mail"
            className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text)] outline-none placeholder:text-[var(--text-muted)]"
          />
        </div>
        <ModelSelector compact={compactModel} upward />
      </div>
    </div>
  );
}
