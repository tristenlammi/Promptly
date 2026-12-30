import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, CalendarPlus, Check, CheckCheck, CheckSquare, ChevronDown, Clock, Columns2, Inbox, ListFilter, Mail, MailOpen, Menu as MenuIcon, PencilLine, Plus, Rows3, SearchX, ShieldAlert, ShieldCheck, Star, Tag, Trash2, UserPlus, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { useLocation } from "react-router-dom";

import { useAskPage } from "@/components/ask/context";
import { BoardButton } from "@/components/frame/BoardButton";
import { useOwnBar } from "@/components/frame/dockState";
import { Button } from "@/components/shared/Button";
import { ErrorState } from "@/components/shared/Callout";
import { Dialog } from "@/components/shared/Dialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { IconButton } from "@/components/shared/IconButton";
import { Menu, MenuButton, useContextMenu, type MenuItem } from "@/components/shared/Menu";
import { SkeletonAvatarRows } from "@/components/shared/Skeleton";
import { useBottomBarInset } from "@/components/shared/ToastViewport";
import { prefersReducedMotion } from "@/components/shared/usePresence";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useChatModels } from "@/hooks/useProviders";
import { useSelectedModel } from "@/store/modelStore";
import { useAskedSettings } from "@/settings/asked";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { AccountSheet } from "./AccountSheet";
import { mailApi, personName, type FoldedLine, type ListFile, type MailAccount, type MailSettings, type Person, type ThreadAction, type ThreadRef, type ThreadRow } from "./api";
import { askMail } from "./ask";
import { Bundle } from "./Bundle";
import { readComposeLink } from "./composeLink";
import { DraftList } from "./DraftList";
import { useThreadDrag } from "./DragMove";
import type { People } from "./Face";
import { ListFileViewer } from "./FileChips";
import { LabelPicker, LabelsSheet, NewLabelSheet, RuleSheet, type LabelTarget } from "./Labels";
import { daysAgo, hintWords } from "./later";
import { layoutInUse, sameEmail } from "./listFiles";
import { ListNotes, OnItsWay } from "./ListNotes";
import { Answer, FindBox, Idea, Ideas, NarrowBar, NOT_NARROWED, SINCE_DAYS, sourceRows, type Asked, type Narrow } from "./Look";
import { PLACES, type Role, type View } from "./places";
import { Boxes, Places, Rail, type PlacesProps } from "./Rail";
import { Reader, type ReaderDoes } from "./Reader";
import { Row, type RowDoes, type RowProps } from "./Row";
import { isQuestion } from "./search";
import { idOf, inboxPage, inboxSections, nextAfter, type ListPage } from "./sections";
import { EditMailboxSheet, MailSettingsSheet } from "./Settings";
import { EventSheet, LaterSheet, ReminderSheet, SortingSheet, StopSheet } from "./Sheets";
import { asParagraphs, fromServer, type Start } from "./starting";
import type { SwipeAct } from "./swipe";
import { useAddress } from "./useAddress";
import { MAX_PICKED, useMoves } from "./useMoves";
import { useWriting } from "./useWriting";
import "./mail.css";

const NONE: ReadonlySet<string> = new Set();
const NO_ROWS: ThreadRow[] = [];
const OUT_MS = 250;
const AWAY_MS = 5000;

const SHORTCUTS: [string, string][] = [
  ["c", "Write a new email"],
  ["/", "Search or ask"],
  ["j  k", "The next one, the one before"],
  ["e", "Done"],
  ["l", "Later"],
  ["#  Delete", "Delete"],
  ["r", "Reply"],
  ["a", "Reply to all"],
  ["f", "Forward"],
  ["s", "Star, or take the star off"],
  ["u", "Mark as unread, and back to the list"],
  ["v", "Move to a label"],
  ["Ctrl A", "Choose everything in the list"],
  ["Ctrl Enter", "Send what you're writing"],
  ["Esc", "Close what's open"],
];

const EMPTY: Partial<Record<Role, { title: string; description?: string }>> = {
  snoozed: { title: "Nothing put off", description: "Press Later on an email and it comes back when you want it." },
  owed: { title: "Everyone has answered", description: "When you ask something and hear nothing for a few days, it shows up here." },
  sent: { title: "Nothing sent yet" },
  archive: { title: "Nothing put away yet", description: "Emails you're done with are kept here." },
  spam: { title: "No spam" },
  trash: { title: "The trash is empty" },
};

const NO_LABELS: RowProps["labels"] = [];
const NO_QUICK: SwipeAct[] = [];
const JUST_DELETE: SwipeAct[] = ["delete"];
const ALL_QUICK: SwipeAct[] = ["done", "later", "delete"];
const SWIPES = { later: { left: "later", done: true }, delete: { left: "delete", done: true }, only: { left: "delete", done: false } } satisfies Record<string, RowProps["swipe"]>;

const letterStart = (account_id: string, letter: { to: string; subject: string; text: string }): Start => ({ account_id, to: letter.to, subject: letter.subject, html: asParagraphs(letter.text) });

function EmptyIcon({ role }: { role?: Role }) {
  const Icon = PLACES.find((p) => p.role === role)?.icon ?? Tag;
  return <Icon className="h-5 w-5" />;
}

/** What a sheet is open for. One at a time. */
type SheetOpen =
  | { kind: "places" | "labels" | "settings" | "add" | "sorting" | "keys" }
  | { kind: "box"; account: MailAccount }
  | { kind: "later"; rows: (ThreadRef & { later?: string | null })[] }
  | { kind: "label"; targets: LabelTarget[] }
  | { kind: "newlabel"; rows: ThreadRow[] }
  | { kind: "rule"; target: LabelTarget }
  | { kind: "event" | "remind"; at: ThreadRef; subject: string }
  | { kind: "stop"; at: ThreadRef; from: Person }
  | { kind: "files"; files: ListFile[]; start: number };

function Quiet({ syncing }: { syncing: boolean }) {
  return (
    <div className="em-quiet">
      <Check size={44} strokeWidth={1.5} aria-hidden />
      <h2>{syncing ? "Getting your mail" : "Nobody is waiting for you"}</h2>
      <p>{syncing ? "The newest shows up first. You can already use Mail." : "New email shows up here."}</p>
    </div>
  );
}

export function MailApp() {
  const phone = useIsMobile();
  const narrow = useIsMobile(1023);
  const qc = useQueryClient();
  const location = useLocation();
  useChatModels();
  const model = useSelectedModel();
  const { data: overview, isLoading, isError, refetch } = useQuery({ queryKey: ["mail-overview"], queryFn: mailApi.overview, refetchInterval: (q) => (q.state.data?.outgoing?.some((o) => !o.later) ? 3000 : 20_000) });
  // Kept on the server, so it's the same on every computer. A phone is always list, then email.
  const { data: settings, isLoading: settingsLoading } = useQuery({ queryKey: ["mail-settings"], queryFn: mailApi.settings, retry: 1 });
  const layout = layoutInUse(settings?.layout, phone);
  const accounts = useMemo(() => overview?.accounts ?? [], [overview]);
  const labels = useMemo(() => overview?.labels ?? [], [overview]);

  const [view, setView] = useState<View>({ role: "inbox" });
  const { open, setOpen, intent, setIntent } = useAddress(phone || layout === "full");
  const [sheet, setSheet] = useState<SheetOpen | null>(null);
  const close = useCallback(() => setSheet(null), []);
  useAskedSettings(() => setSheet({ kind: "settings" }));
  const [picked, setPicked] = useState<ReadonlySet<string>>(NONE);
  const anchor = useRef<string | null>(null);
  // The email you just closed, so you can see where you were.
  const [was, setWas] = useState<string | null>(null);
  const openId = open ? idOf(open) : null;

  // ---- looking and asking

  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [finding, setFinding] = useState(false);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [only, setOnly] = useState<Narrow>(NOT_NARROWED);
  const find = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const t = window.setTimeout(() => setSearch(typed.trim()), 180);
    return () => window.clearTimeout(t);
  }, [typed]);
  const looking = finding || !!typed.trim() || !!asked;
  const stopLooking = useCallback(() => {
    setTyped(""); setSearch(""); setAsked(null); setFinding(false); setOnly(NOT_NARROWED);
    find.current?.blur();
  }, []);
  const askNow = async (question: string) => {
    if (!model) return;
    setTyped(question);
    const mine: Asked = { question, got: null, error: null };
    setAsked(mine);
    find.current?.blur();
    try {
      const got = await mailApi.ask({ question, provider_id: model.provider_id, model_id: model.model_id, account_id: view.account });
      setAsked((a) => (a === mine ? { ...mine, got } : a));
    } catch (e) {
      setAsked((a) => (a === mine ? { ...mine, error: apiErrorMessage(e, "Couldn't ask that just now. Searching still works.") } : a));
    }
  };

  // ---- the list

  const sections = !search && view.role === "inbox" && !view.label;
  const place = `${view.label ?? view.role}/${view.account ?? ""}/${search}`;
  const list = useInfiniteQuery({
    queryKey: ["mail-threads", search ? "search" : view.role, view.account, search ? undefined : view.label, search, search ? only.people : false, search ? only.files : false],
    queryFn: async ({ pageParam }): Promise<ListPage> => {
      const before = pageParam ?? undefined;
      if (sections) return inboxPage(await mailApi.inbox({ account: view.account, before }));
      if (search) return mailApi.threads({ q: search, account: view.account, people: only.people || undefined, has_file: only.files || undefined, before });
      return mailApi.threads(view.label ? { label: view.label, account: view.account, before } : { role: view.role, account: view.account, before });
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    refetchInterval: 20_000,
    enabled: accounts.length > 0 && (!!search || view.role !== "drafts" || !!view.label),
  });

  // What was new when you came stays under New after you've read it, until you go elsewhere.
  const seenNew = useRef<{ place: string; ids: Set<string> }>({ place, ids: new Set() });
  if (seenNew.current.place !== place) seenNew.current = { place, ids: new Set() };
  useEffect(() => {
    if (sections) for (const r of list.data?.pages[0]?.fresh ?? []) seenNew.current.ids.add(idOf(r));
  }, [list.data, sections]);

  const leavingNow = useRef<(rows: ThreadRef[]) => void>(() => undefined);
  const moves = useMoves(place, useCallback((rows) => leavingNow.current(rows), []));
  const { gone, leaving } = moves;
  const pages = list.data?.pages;
  const parts = useMemo(() => inboxSections(sections ? pages ?? [] : [], seenNew.current.ids, gone), [sections, pages, gone]);
  const plain = useMemo(() => {
    if (sections || !pages) return NO_ROWS;
    const since = search && only.since ? Date.now() - SINCE_DAYS[only.since] * 86_400_000 : 0;
    return pages.flatMap((p) => p.threads).filter((r) => !gone.has(idOf(r)) && (!search || !only.unread || r.unread > 0) && (!since || new Date(r.at).getTime() >= since));
  }, [sections, pages, gone, search, only]);
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const [foldedRows, setFoldedRows] = useState<Record<string, ThreadRow[]>>({});
  const onFoldRows = useCallback((kind: FoldedLine["kind"], rows: ThreadRow[]) => setFoldedRows((v) => (v[kind] === rows || (!v[kind]?.length && !rows.length) ? v : { ...v, [kind]: rows })), []);
  const found = useMemo(() => (asked?.got ? sourceRows(asked.got) : NO_ROWS), [asked]);
  /** Everything on the screen, top to bottom: what j and k walk through. */
  const rows = useMemo(() => (asked ? found : sections ? [...parts.waiting, ...parts.fresh, ...parts.folded.flatMap((f) => (foldedRows[f.kind] ?? NO_ROWS).filter((r) => !gone.has(idOf(r)))), ...parts.earlier] : plain), [asked, found, sections, parts, foldedRows, plain, gone]);
  const pickedRows = useMemo(() => rows.filter((r) => picked.has(idOf(r))), [rows, picked]);

  const addresses = useMemo(() => [...new Set(rows.flatMap((r) => [r.from, ...(r.to?.slice(0, 1) ?? [])]).map((p) => p.addr.toLowerCase()))].filter(Boolean).sort(), [rows]);
  const { data: people = {} as People } = useQuery({ queryKey: ["mail-known-people", addresses], queryFn: () => mailApi.knownPeople(addresses), enabled: addresses.length > 0, staleTime: 5 * 60_000, placeholderData: (old) => old });

  // A choice belongs to the list you made it in.
  useEffect(() => { setPicked(NONE); setWas(null); anchor.current = null; }, [place]);

  // Older mail arrives as you get near the end.
  const scroller = useRef<HTMLDivElement>(null);
  const older = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  useEffect(() => {
    const el = older.current;
    if (!el || !hasNextPage || isFetchingNextPage || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((seen) => { if (seen.some((x) => x.isIntersecting)) void fetchNextPage(); }, { root: scroller.current, rootMargin: "500px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, rows.length]);
  useEffect(() => { scroller.current?.scrollTo({ top: 0 }); }, [view.role, view.label, view.account, search, asked]);

  // ---- writing

  const { refresh, act, moveAway, moveTo, later } = moves;
  const writing = useWriting({ phone, inline: !phone && settings?.reply_in !== "window", open, accounts, onChanged: refresh });
  const { write } = writing;
  const newEmail = useCallback(() => write({ account_id: view.account ?? accounts[0]?.id ?? "", to: "", subject: "" }), [write, view.account, accounts]);

  // A new draft from a link (Passwords' account deletion request): filled in, never sent.
  const composed = useRef("");
  useEffect(() => {
    if (!overview) return;
    const link = readComposeLink(location.search, location.hash);
    if (!link || composed.current === location.key) return;
    composed.current = location.key;
    window.history.replaceState(window.history.state, "", location.pathname);
    write({ account_id: accounts.find((a) => a.id === link.from)?.id ?? accounts[0]?.id ?? "", to: link.to, subject: link.subject, html: asParagraphs(link.body) });
  }, [overview, accounts, write, location.search, location.hash, location.pathname, location.key]);

  // ---- opening, closing, and what comes next

  const panel = useRef<HTMLElement>(null);
  const [fading, setFading] = useState<ThreadRef | null>(null);
  const before = useRef<ThreadRef | null>(open);
  useEffect(() => {
    const last = before.current;
    before.current = open;
    if (open) {
      setFading(null);
      // Over the whole list, reading happens in the panel: that's where the keyboard goes.
      if (layout === "full" && !phone) panel.current?.focus({ preventScroll: true });
      return;
    }
    if (!last) return;
    setWas(idOf(last));
    if (!phone) document.querySelector<HTMLElement>(`[data-mail-row="${CSS.escape(idOf(last))}"] button:not([tabindex="-1"])`)?.focus({ preventScroll: true });
    if (!phone || prefersReducedMotion()) return;
    setFading(last);
    const t = window.setTimeout(() => setFading(null), OUT_MS);
    return () => window.clearTimeout(t);
  }, [open, phone, layout]);

  const asking = useMemo(() => new Set([...parts.waiting, ...parts.fresh].map(idOf)), [parts]);
  // These leave the list. The next email on a computer; the list on a phone.
  leavingNow.current = (away) => {
    const ids = new Set(away.map(idOf));
    setPicked((v) => (v.size ? NONE : v));
    if (!open || !ids.has(idOf(open))) return;
    const next = phone ? null : nextAfter(rows, asking, new Set([...leaving, ...ids]), idOf(open));
    setOpen(next && { account_id: next.account_id, key: next.key });
  };

  const openAt = openId ? rows.findIndex((r) => idOf(r) === openId) : -1;
  const step = useCallback((by: number) => {
    const next = rows[Math.min(rows.length - 1, Math.max(0, openAt + by))];
    if (!next) return;
    setOpen({ account_id: next.account_id, key: next.key });
    document.querySelector(`[data-mail-row="${CSS.escape(idOf(next))}"]`)?.scrollIntoView({ block: "nearest" });
    if (by > 0 && openAt + by >= rows.length - 3 && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [rows, openAt, setOpen, hasNextPage, isFetchingNextPage, fetchNextPage]);

  const go = (next: Partial<View>) => {
    setView((v) => ({ role: "inbox", account: v.account, ...next }));
    setOpen(null);
    stopLooking();
    setSheet((s) => (s?.kind === "places" || s?.kind === "labels" ? null : s));
  };

  /** One, or several with Ctrl or Shift as in a list of files. */
  const pick = (row: ThreadRow, e?: ReactMouseEvent) => {
    const id = idOf(row);
    let next: Set<string>;
    if (e?.shiftKey) {
      const to = rows.findIndex((r) => idOf(r) === id);
      const start = rows.findIndex((r) => idOf(r) === (openId ?? anchor.current ?? id));
      const from = start < 0 ? to : start;
      const range = rows.slice(Math.min(from, to), Math.max(from, to) + 1).map(idOf);
      next = new Set(e.ctrlKey || e.metaKey ? [...picked, ...range] : range);
    } else {
      next = new Set(picked);
      // With Ctrl, the one you're reading is where it started.
      if (next.size === 0 && (e?.ctrlKey || e?.metaKey) && openId && openId !== id) next.add(openId);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      anchor.current = id;
    }
    if (next.size > MAX_PICKED) toast.info(`That's the first ${MAX_PICKED}: the most at one time.`);
    setPicked(new Set([...next].slice(0, MAX_PICKED)));
    // Choosing takes over from reading.
    if (openId) { anchor.current = openId; setOpen(null); }
  };

  const inPlace = search || view.label ? null : view.role;
  const cameFrom = view.role === "archive" || view.role === "trash" || view.role === "spam" ? view.role : "inbox";
  const shownLabel = labels.find((l) => l.id === view.label);
  const toInbox = (which: ThreadRow[]) => void moveTo(which, null, { place: cameFrom, label: view.label });
  const doOne = (row: ThreadRow, what: SwipeAct) => {
    if (what === "done") moveAway(row, "archive");
    else if (what === "delete") moveAway(row, "trash");
    else setSheet({ kind: "later", rows: [row] });
  };
  const askAgain = (row: ThreadRef) => { setIntent({ kind: "nudge" }); setOpen({ account_id: row.account_id, key: row.key }); };

  // One object for the whole list: a row draws again only when it changed itself.
  const rowMenu = useContextMenu<ThreadRow>();
  const doing = useRef<RowDoes | null>(null);
  doing.current = {
    open: (row, e) => {
      if (e?.shiftKey || e?.ctrlKey || e?.metaKey || (picked.size > 0 && phone)) return pick(row, e);
      setPicked(NONE);
      anchor.current = idOf(row);
      setOpen({ account_id: row.account_id, key: row.key });
    },
    pick,
    menu: (row, e) => {
      // Holding a finger on it chooses it: that's in the row itself.
      if (phone) return e.preventDefault();
      if (!picked.has(idOf(row))) setPicked(NONE);
      rowMenu.open(e, row);
    },
    act: doOne,
    file: (row, file) => setSheet({ kind: "files", ...sameEmail(row.files ?? [], file) }),
  };
  const dropped = useCallback((row: ThreadRow, target: string) => {
    const chosen = picked.has(idOf(row)) ? pickedRows : [row];
    const [kind, value] = target.split(":");
    if (kind === "label") void moveTo(chosen, { id: value, name: labels.find((l) => l.id === value)?.name ?? "the label" }, { place: cameFrom, label: view.label });
    else if (kind === "new") setSheet({ kind: "newlabel", rows: chosen });
    else if (value === "inbox") void moveTo(chosen, null, { place: cameFrom, label: view.label });
    else if (value === "snoozed") setSheet({ kind: "later", rows: chosen });
    else moveAway(chosen, value as "archive" | "trash" | "spam");
  }, [picked, pickedRows, moveTo, moveAway, labels, cameFrom, view.label]);
  const { dragging, hover, startDrag, card } = useThreadDrag(dropped, (row) => (picked.has(idOf(row)) && pickedRows.length > 1 ? `${pickedRows.length} emails` : personName(row.from)));
  const drag = useRef(startDrag);
  drag.current = startDrag;
  const does = useMemo<RowDoes>(() => ({
    open: (...a) => doing.current!.open(...a), pick: (...a) => doing.current!.pick(...a), menu: (...a) => doing.current!.menu(...a), act: (...a) => doing.current!.act(...a), file: (...a) => doing.current!.file(...a),
    drag: phone ? undefined : (...a) => drag.current(...a),
  }), [phone]);

  // ---- newsletters and receipts, all at once

  const [hiding, setHiding] = useState<Partial<Record<FoldedLine["kind"], boolean>>>({});
  const waitingAway = useRef(new Map<FoldedLine["kind"], () => void>());
  const putAllAway = (line: FoldedLine) => {
    const { kind } = line;
    const until = new Date();
    const account = view.account;
    const name = kind === "news" ? "newsletter" : "receipt";
    setHiding((v) => ({ ...v, [kind]: true }));
    const back = () => setHiding((v) => ({ ...v, [kind]: false }));
    const run = () => {
      window.clearTimeout(timer);
      waitingAway.current.delete(kind);
      toast.dismiss(shown);
      void mailApi.putAwayFolded(kind, account, until)
        .then(() => Promise.all([qc.invalidateQueries({ queryKey: ["mail-threads"] }), qc.invalidateQueries({ queryKey: ["mail-overview"] })]))
        .catch((e) => toast.error(apiErrorMessage(e, "Couldn't put those away.")))
        .finally(() => { back(); setFolds((v) => ({ ...v, [kind]: false })); });
    };
    const shown = toast.success(`${line.total} ${name}${line.total === 1 ? "" : "s"} put away`, { duration: 0, action: { label: "Undo", onClick: () => { window.clearTimeout(timer); waitingAway.current.delete(kind); back(); } } });
    const timer = window.setTimeout(run, AWAY_MS);
    waitingAway.current.set(kind, run);
  };
  useEffect(() => {
    const all = waitingAway.current;
    const flush = () => { for (const run of [...all.values()]) run(); };
    const hidden = () => { if (document.visibilityState === "hidden") flush(); };
    document.addEventListener("visibilitychange", hidden);
    return () => { document.removeEventListener("visibilitychange", hidden); flush(); };
  }, []);

  // ---- menus

  const targetOf = (row: ThreadRow): LabelTarget => ({ account_id: row.account_id, key: row.key, from: row.from, subject: row.subject, labels: row.labels });
  const markAllRead = async (where: { role?: string; labels?: string[] }) => {
    try {
      const marked = await mailApi.markAllRead({ ...where, account: view.account });
      toast.success(marked ? `${marked} email${marked === 1 ? "" : "s"} marked as read` : "Nothing unread there");
      refresh();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't mark those as read."));
    }
  };
  const rowItems = (row: ThreadRow): MenuItem[] => {
    const back = inPlace === "archive" || inPlace === "trash" || inPlace === "spam";
    // On one of the chosen ones, it's for all of them.
    if (picked.has(idOf(row)) && pickedRows.length > 1) {
      return [
        back ? { label: "Back to the inbox", icon: Inbox, onSelect: () => toInbox(pickedRows) } : { label: "Done", icon: Check, hint: "e", onSelect: () => moveAway(pickedRows, "archive") },
        inPlace !== "spam" && inPlace !== "trash" && { label: "Later", icon: Clock, hint: "l", onSelect: () => setSheet({ kind: "later", rows: pickedRows }) },
        inPlace !== "trash" && { label: "Delete", icon: Trash2, hint: "#", danger: true, onSelect: () => moveAway(pickedRows, "trash") },
        { type: "divider" },
        ...pickedMore,
      ];
    }
    return [
      back ? { label: inPlace === "spam" ? "Not spam" : "Back to the inbox", icon: inPlace === "spam" ? ShieldCheck : Inbox, onSelect: () => toInbox([row]) } : { label: "Done", icon: Check, hint: "e", onSelect: () => doOne(row, "done") },
      inPlace === "snoozed" && { label: "Bring it back now", icon: Inbox, onSelect: () => void later([row], null) },
      inPlace !== "spam" && inPlace !== "trash" && { label: inPlace === "snoozed" ? "Another time" : "Later", icon: Clock, hint: "l", onSelect: () => doOne(row, "later") },
      inPlace !== "trash" && { label: "Delete", icon: Trash2, hint: "#", danger: true, onSelect: () => doOne(row, "delete") },
      { type: "divider" },
      { label: row.unread ? "Mark as read" : "Mark as unread", icon: row.unread ? MailOpen : Mail, onSelect: () => void act(row, row.unread ? "read" : "unread") },
      { label: row.starred ? "Remove star" : "Star", icon: Star, onSelect: () => void act(row, row.starred ? "unstar" : "star") },
      (row.waiting || row.needs_reply) && { label: "No answer needed", icon: Check, onSelect: () => void act(row, "no_reply") },
      { label: "Choose", icon: CheckSquare, onSelect: () => pick(row) },
      { type: "divider" },
      { label: "Add to calendar", icon: CalendarPlus, onSelect: () => setSheet({ kind: "event", at: row, subject: row.subject }) },
      { label: "Remind me", icon: CheckSquare, onSelect: () => setSheet({ kind: "remind", at: row, subject: row.subject }) },
      !people[row.from.addr.toLowerCase()] && { label: "Add to Contacts", icon: UserPlus, onSelect: () => void mailApi.addContact(row.from.name, row.from.addr).then(() => { toast.success(`${personName(row.from)} is in your Contacts`); void qc.invalidateQueries({ queryKey: ["mail-known-people"] }); }).catch((e) => toast.error(apiErrorMessage(e, "Couldn't add that contact."))) },
      { label: "Move to a label", icon: Tag, onSelect: () => setSheet({ kind: "label", targets: [targetOf(row)] }) },
      { label: "Make a rule", icon: ListFilter, onSelect: () => setSheet({ kind: "rule", target: targetOf(row) }) },
      row.kind === "news" && inPlace !== "spam" && { label: "Stop these", icon: Ban, onSelect: () => setSheet({ kind: "stop", at: row, from: row.from }) },
      inPlace !== "spam" && { label: "It's spam", icon: ShieldAlert, onSelect: () => moveAway(row, "spam") },
    ];
  };
  const flagAll = (action: ThreadAction) => () => void act(pickedRows, action);
  const pickedMore: MenuItem[] = [
    pickedRows.some((r) => r.unread > 0) && { label: "Mark as read", icon: MailOpen, onSelect: flagAll("read") },
    pickedRows.some((r) => !r.unread) && { label: "Mark as unread", icon: Mail, onSelect: flagAll("unread") },
    pickedRows.some((r) => !r.starred) && { label: "Star", icon: Star, onSelect: flagAll("star") },
    pickedRows.some((r) => r.starred) && { label: "Remove star", icon: Star, onSelect: flagAll("unstar") },
    { label: "Move to a label", icon: Tag, onSelect: () => { const one = pickedRows[0]?.labels[0]; setSheet({ kind: "label", targets: pickedRows.map((r) => ({ ...targetOf(r), labels: pickedRows.every((c) => c.labels[0] === one) ? r.labels : [] })) }); } },
    inPlace !== "spam" && { label: pickedRows.length > 1 ? "They're spam" : "It's spam", icon: ShieldAlert, onSelect: () => moveAway(pickedRows, "spam") },
  ];
  const placeMenu = useContextMenu<{ role?: Role; labels?: string[] }>();

  // ---- the keys people already know

  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e) => {
    if (e.defaultPrevented) return;
    const target = e.target as HTMLElement;
    // What you're writing has its own keys.
    if (target.closest("input, textarea, select, [contenteditable], [data-mail-composer]")) return;
    // A menu or a sheet on top has its own, and Delete there must never reach the emails underneath.
    if (document.querySelector('[role="menu"], [role="dialog"]')) return;
    // Reading an email, Ctrl+A is for its words.
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && (!open || picked.size > 0) && rows.length > 0) {
      e.preventDefault();
      if (rows.length > MAX_PICKED) toast.info(`That's the first ${MAX_PICKED}: the most at one time.`);
      setPicked(new Set(rows.slice(0, MAX_PICKED).map(idOf)));
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const which: ThreadRow[] | ThreadRef[] = pickedRows.length ? pickedRows : open ? [rows[openAt] ?? open] : [];
    const run: Record<string, (() => void) | undefined> = {
      "?": () => setSheet({ kind: "keys" }),
      j: () => step(1),
      k: () => step(-1),
      c: accounts[0] && newEmail,
      "/": () => find.current?.focus(),
      e: which.length && inPlace !== "archive" ? () => moveAway(which, "archive") : undefined,
      l: which.length && inPlace !== "spam" && inPlace !== "trash" ? () => setSheet({ kind: "later", rows: which }) : undefined,
      "#": which.length && inPlace !== "trash" ? () => moveAway(which, "trash") : undefined,
      Escape: () => { if (writing.window) writing.putAway(); else if (picked.size) setPicked(NONE); else if (open) setOpen(null); else if (looking) stopLooking(); },
    };
    const does = run[e.key === "Delete" ? "#" : e.key];
    if (!does) return;
    e.preventDefault();
    does();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useOwnBar(phone);
  useBottomBarInset(phone && !writing.busy ? 72 : 0, phone);
  useAskPage(open ? null : askMail(undefined, accounts.find((a) => a.id === view.account)));

  // ---- drawing

  if (isLoading || settingsLoading) return <div className="em"><div className="w-full max-w-xl p-5 pt-16"><SkeletonAvatarRows /></div></div>;
  if (isError && !overview) return <div className="em"><ErrorState><p>Your mail couldn't be reached just now.</p><Button className="mt-3" onClick={() => void refetch()}>Try again</Button></ErrorState></div>;

  const added = () => {
    refresh();
    // Asked once, when you add a mailbox. Never without a model to ask it about.
    setSheet(settings && !settings.asked && model ? { kind: "sorting" } : null);
  };
  if (accounts.length === 0) {
    return (
      <div className="em">
        <BoardButton className="absolute left-2 top-2" />
        <div className="m-auto">
          <EmptyState icon={<Mail className="h-5 w-5" />} title="All your email, in one calm place" description="Gmail, iCloud, your work address: add as many as you like. Your mail stays where it is." action={<Button variant="primary" leftIcon={<Plus size={18} />} onClick={() => setSheet({ kind: "add" })}>Add a mailbox</Button>} />
        </div>
        {sheet?.kind === "add" && <AccountSheet onClose={close} onSaved={added} />}
      </div>
    );
  }

  const spam = (overview?.folders ?? []).filter((f) => f.role === "spam" && (!view.account || f.account_id === view.account)).reduce((n, f) => n + f.unread, 0);
  const unread = (overview?.folders ?? []).filter((f) => f.role === "inbox" && (!view.account || f.account_id === view.account)).reduce((n, f) => n + f.unread, 0);
  const placeName = shownLabel?.name ?? PLACES.find((p) => p.role === view.role)?.label ?? "Mail";
  const places: PlacesProps = {
    view, accounts, labels,
    counts: { inbox: unread, snoozed: overview?.later, owed: overview?.owed, drafts: overview?.drafts, spam },
    onRole: (role) => go({ role }),
    onLabel: (label) => go({ label }),
    onBox: (account) => { setView((v) => ({ ...v, account })); setOpen(null); },
    onLabels: () => setSheet({ kind: "labels" }),
    onSettings: () => setSheet({ kind: "settings" }),
    onPlaceMenu: (e, where) => placeMenu.open(e, where),
    dragging: !!dragging,
    hover,
  };
  const colours = accounts.length > 1 && !view.account ? new Map(accounts.map((a) => [a.id, a.color])) : null;
  const left = settings?.swipe ?? "later";
  const swipe: RowProps["swipe"] = asked || search ? null : view.label || view.role === "inbox" ? SWIPES[left] : view.role === "archive" || view.role === "sent" ? SWIPES.only : null;
  const quick: SwipeAct[] = phone ? NO_QUICK : inPlace === "trash" || inPlace === "spam" ? NO_QUICK : inPlace === "archive" ? JUST_DELETE : ALL_QUICK;
  const dragId = dragging ? idOf(dragging) : null;
  const draw = (row: ThreadRow, i: number, of: ThreadRow[], extra?: Partial<RowProps>) => {
    const id = idOf(row);
    return (
      <Row
        key={id} row={row} does={does} people={people} colour={colours?.get(row.account_id)}
        labels={row.labels.length ? labels.filter((l) => l.id !== view.label && row.labels.includes(l.id)) : NO_LABELS}
        wide={layout === "full"} on={openId === id} was={was === id && !open} picked={picked.has(id)} leaving={leaving.has(id)}
        dragged={!!dragId && (dragId === id || (picked.has(dragId) && picked.has(id)))} last={i === of.length - 1}
        swipe={swipe} quick={quick} {...extra}
      />
    );
  };
  const extraFor = (row: ThreadRow): Partial<RowProps> | undefined => {
    if (search) return { typed: search };
    if (view.label) return undefined;
    if (view.role === "sent") return { toThem: true };
    if (view.role === "snoozed" && row.later) return { when: hintWords(new Date(row.later)) };
    if (view.role === "spam") return { extra: <button type="button" className="em-pill" onClick={() => toInbox([row])}><ShieldCheck size={16} aria-hidden />Not spam</button> };
    if (view.role === "owed") return { toThem: true, gist: `You asked ${daysAgo(row.at)}`, extra: <><button type="button" className="em-pill" onClick={() => askAgain(row)}>Ask again</button><button type="button" className="em-pill" onClick={() => void act(row, "not_owed")}>No need</button></> };
    return undefined;
  };

  const loading = list.isLoading;
  const syncing = accounts.some((a) => a.status === "syncing" && (!view.account || a.id === view.account));
  const canAsk = !!model;
  const tail = <div ref={older} className="em-tail">{isFetchingNextPage && <SkeletonAvatarRows count={3} />}</div>;
  const headed = (title: string, which: ThreadRow[]) => which.length > 0 && <section aria-label={title}><h2 className="em-sect">{title}</h2><div role="list">{which.map((r, i) => draw(r, i, which))}</div></section>;

  let body: ReactNode;
  if (asked) {
    body = <><Answer asked={asked} />{found.length > 0 && <div role="list">{found.map((r, i) => draw(r, i, found))}</div>}</>;
  } else if (looking && !typed.trim()) {
    body = canAsk ? <Ideas onAsk={(q) => void askNow(q)} /> : <p className="em-hint pt-4">Half a word is enough. Every folder is searched.</p>;
  } else if (looking) {
    body = (
      <>
        <NarrowBar value={only} onChange={setOnly} />
        {canAsk && <div className="em-ideas"><Idea onClick={() => void askNow(typed.trim())}>Ask: {typed.trim()}</Idea></div>}
        {loading || search !== typed.trim() ? <div className="px-5 pt-3"><SkeletonAvatarRows count={4} /></div>
          : plain.length > 0 ? <div role="list" aria-label="Found">{plain.map((r, i) => draw(r, i, plain, { typed: search }))}</div>
            : !hasNextPage && <EmptyState compact className="mt-6" icon={<SearchX className="h-5 w-5" />} title="No email has those words" description={canAsk ? "Try fewer words, or ask." : "Try fewer words."} />}
        {tail}
      </>
    );
  } else if (view.role === "drafts" && !view.label) {
    body = <DraftList account={view.account} colourOf={(id) => colours?.get(id)} onOpen={(d) => void writing.carryOn(d)} onStop={(id) => void writing.takeBack(id)} onWrite={newEmail} />;
  } else if (list.isError && !pages) {
    body = <ErrorState><p>These emails couldn't be loaded just now.</p><Button className="mt-3" onClick={() => void list.refetch()}>Try again</Button></ErrorState>;
  } else if (loading) {
    body = <div className="px-5 pt-3"><SkeletonAvatarRows /></div>;
  } else if (sections) {
    const folded = parts.folded.filter((f) => f.total > 0);
    body = (
      <>
        {parts.waiting.length + parts.fresh.length === 0 && <Quiet syncing={syncing} />}
        {headed("Waiting for your answer", parts.waiting)}
        {headed("New", parts.fresh)}
        {folded.length > 0 && (
          <div className="em-bundles">
            {folded.map((f) => (
              <Bundle
                key={f.kind} line={f} account={view.account} open={!!folds[f.kind] && !hiding[f.kind]} onToggle={() => setFolds((v) => ({ ...v, [f.kind]: !v[f.kind] }))} onRows={onFoldRows}
                leaving={leaving} openId={openId} picked={picked} dragId={dragId} people={people} does={does} hiding={!!hiding[f.kind]}
                onStop={(row) => setSheet({ kind: "stop", at: row, from: row.from })} onAway={() => putAllAway(f)}
              />
            ))}
          </div>
        )}
        {headed("Earlier", parts.earlier)}
        {tail}
      </>
    );
  } else {
    const outgoing = inPlace === "sent" ? (overview?.outgoing ?? []).filter((o) => !o.later) : [];
    const empty = view.label ? { title: "Nothing in this label yet", description: phone ? "Open an email, press the three dots, and move it here." : "Drag an email here, or move it from its menu." } : EMPTY[view.role];
    body = (
      <>
        {shownLabel?.fetching && <p className="em-hint" role="status">Still fetching the older ones from your mailbox.</p>}
        {inPlace === "owed" && plain.length > 0 && <p className="em-hint">You wrote to them and haven't heard back.</p>}
        {inPlace === "spam" && plain.length > 0 && <p className="em-hint">Your mail service or you put these here. They go by themselves after a while.</p>}
        {outgoing.map((o) => <OnItsWay key={o.id} send={o} onUndo={() => void writing.takeBack(o.id)} />)}
        {plain.length > 0 ? <div role="list" aria-label={placeName}>{plain.map((r, i) => draw(r, i, plain, extraFor(r)))}</div>
          : outgoing.length === 0 && !hasNextPage && empty && <EmptyState className="mt-10" icon={<EmptyIcon role={view.label ? undefined : view.role} />} title={empty.title} description={empty.description} />}
        {tail}
      </>
    );
  }

  const readerFor = open ?? fading;
  const readerDoes: ReaderDoes = {
    back: () => setOpen(null),
    prev: openAt > 0 ? () => step(-1) : undefined,
    next: openAt >= 0 && openAt < rows.length - 1 ? () => step(1) : undefined,
    done: () => open && moveAway(open, "archive"),
    later: (until) => open && setSheet({ kind: "later", rows: [{ ...open, later: until }] }),
    remove: () => open && moveAway(open, "trash"),
    spam: () => open && moveAway(open, "spam"),
    inbox: () => open && void moveTo([rows[openAt] ?? open], null, { place: cameFrom, label: view.label }),
    comeBack: () => open && void later([rows[openAt] ?? open], null, inPlace !== "snoozed"),
    act: (a) => open && void act(open, a),
    label: (t) => setSheet({ kind: "label", targets: [t] }),
    rule: (target) => setSheet({ kind: "rule", target }),
    event: (subject) => open && setSheet({ kind: "event", at: open, subject }),
    remind: (subject) => open && setSheet({ kind: "remind", at: open, subject }),
    stop: (from) => open && setSheet({ kind: "stop", at: open, from }),
    write,
    carryOn: (d) => void writing.carryOn(d),
    seen: refresh,
  };

  const findBox = (
    <FindBox ref={find} value={typed} canAsk={canAsk} onChange={(v) => { setTyped(v); setAsked(null); }} onFocus={() => setFinding(true)} onBlur={() => setFinding(false)}
      onEnter={() => { const q = typed.trim(); if (canAsk && q && (isQuestion(q) || (search === q && !loading && plain.length === 0))) void askNow(q); else find.current?.blur(); }}
      onClose={stopLooking} showClose={looking} />
  );
  const chosen = (
    <>
      <IconButton label="Choose none" icon={X} onClick={() => setPicked(NONE)} />
      <b className="mr-auto whitespace-nowrap font-semibold">{pickedRows.length} chosen</b>
      {cameFrom !== "inbox" && !view.label ? <IconButton label="Back to the inbox" icon={Inbox} onClick={() => toInbox(pickedRows)} /> : <IconButton label="Done" icon={Check} onClick={() => moveAway(pickedRows, "archive")} />}
      {cameFrom !== "trash" && cameFrom !== "spam" && <IconButton label="Later" icon={Clock} onClick={() => setSheet({ kind: "later", rows: pickedRows })} />}
      {cameFrom !== "trash" && <IconButton label="Delete" icon={Trash2} onClick={() => moveAway(pickedRows, "trash")} />}
      <MenuButton label="More" items={pickedMore} />
    </>
  );
  const picking = pickedRows.length > 0;
  const layoutButton = !phone && (
    <IconButton label={layout === "split" ? "Full list" : "Side by side"} icon={layout === "split" ? Rows3 : Columns2} onClick={() => {
      const next = layout === "split" ? "full" : "split";
      qc.setQueryData<MailSettings>(["mail-settings"], (old) => old && { ...old, layout: next });
      void mailApi.setLayout(next).then((s) => qc.setQueryData(["mail-settings"], s)).catch((e) => toast.error(apiErrorMessage(e, "Couldn't keep that.")));
    }} />
  );
  return (
    <div className="em" data-layout={layout} data-mail-layout={layout} data-phone={phone || undefined} data-reading={(phone && !!open) || undefined} data-picking={picking || undefined}>
      {!narrow && <Rail {...places} onWrite={newEmail} />}
      <div className="em-list">
        {phone ? (
          <div className="em-phtop"><BoardButton /><h1>{looking ? "Search" : placeName}</h1>{!looking && <Boxes asLine accounts={accounts} current={view.account} onPick={places.onBox} />}</div>
        ) : (
          <>
            {narrow && (
              <div className="em-top">
                <BoardButton />
                <button type="button" className="em-title" aria-haspopup="dialog" onClick={() => setSheet({ kind: "places" })}><span>{placeName}</span><ChevronDown size={18} aria-hidden /></button>
                <IconButton label="Write" icon={PencilLine} onClick={newEmail} />
              </div>
            )}
            <div className="em-top">{picking ? chosen : <>{findBox}{layoutButton}</>}</div>
          </>
        )}
        <div ref={scroller} className="em-scroll promptly-scroll">
          {!looking && (
            <div className="em-notes">
              <ListNotes accounts={accounts} failed={overview?.failed ?? []} late={(overview?.outgoing ?? []).filter((o) => !o.later && o.error)} onStop={(id) => void writing.takeBack(id)} askSorting={!!settings && !settings.asked && !!model && !syncing} onFix={(account) => setSheet({ kind: "box", account })} onOpenDraft={(id) => void mailApi.getDraft(id).then((d) => write(fromServer(d))).catch((e) => toast.error(apiErrorMessage(e, "Couldn't open that.")))} onSorting={() => setSheet({ kind: "sorting" })} />
            </div>
          )}
          <div className="em-rows">{body}</div>
        </div>
        {phone && (
          <div className="em-bar" role="toolbar" aria-label="Mail">
            {picking ? chosen : (
              <>
                {!looking && <IconButton label="Places" icon={MenuIcon} onClick={() => setSheet({ kind: "places" })} />}
                {findBox}
                {!looking && <button type="button" className="em-write" aria-label="Write" onClick={newEmail}><PencilLine size={20} aria-hidden /></button>}
              </>
            )}
          </div>
        )}
      </div>
      {readerFor ? (
        <main ref={panel} tabIndex={-1} className="em-read" aria-label="Email" data-in={(phone && !fading) || undefined} data-out={(!open && !!fading) || undefined}>
          <Reader
            key={idOf(readerFor)} open={readerFor} shape={phone ? "phone" : layout === "full" ? "over" : "beside"} labels={labels} mine={accounts.map((a) => a.email.toLowerCase())}
            intent={open ? intent : null} onIntent={() => setIntent(null)} newestLast={settings?.newest === "bottom"} writing={writing.inEmail} does={readerDoes}
          />
        </main>
      ) : layout === "split" && !phone && <main className="em-none"><Mail size={36} strokeWidth={1.25} aria-hidden /><p>Pick an email to read it here</p></main>}
      {writing.dock}
      {writing.boxes}
      {card}
      <Menu {...rowMenu.menuProps} label="This email" items={rowMenu.target ? rowItems(rowMenu.target) : []} />
      <Menu {...placeMenu.menuProps} label="This place" items={placeMenu.target ? [{ label: "Mark all as read", icon: CheckCheck, onSelect: () => void markAllRead(placeMenu.target!) }] : []} />

      {sheet?.kind === "places" && <Dialog open size="sm" title="Mail" onClose={close}><div className="em-sheetplaces"><Places {...places} dragging={false} hover={null} /></div></Dialog>}
      {sheet?.kind === "labels" && <LabelsSheet labels={labels} current={view.label} onPick={(label) => go({ label })} onClose={close} onRemoved={(id) => { if (view.label === id) go({}); }} />}
      {sheet?.kind === "settings" && <MailSettingsSheet phone={phone} accounts={accounts} onAdd={() => setSheet({ kind: "add" })} onEdit={(account) => setSheet({ kind: "box", account })} onClose={close} />}
      {sheet?.kind === "add" && <AccountSheet onClose={close} onSaved={added} />}
      {sheet?.kind === "sorting" && <SortingSheet onClose={close} />}
      {sheet?.kind === "box" && <EditMailboxSheet account={sheet.account} onClose={close} onRemoved={(id) => { if (view.account === id) setView((v) => ({ ...v, account: undefined })); if (open?.account_id === id) setOpen(null); refresh(); }} />}
      {sheet?.kind === "later" && <LaterSheet onClose={close} onPick={(when) => { const which = sheet.rows; close(); void later(which, when, inPlace === "snoozed" || inPlace === "sent" || inPlace === "owed" || inPlace === "archive"); }} />}
      {sheet?.kind === "label" && (
        <LabelPicker target={sheet.targets[0]} labels={labels} onClose={close}
          onMove={(id) => { const which = sheet.targets; close(); void qc.refetchQueries({ queryKey: ["mail-overview"] }).then(() => { const name = qc.getQueryData<typeof overview>(["mail-overview"])?.labels.find((l) => l.id === id)?.name ?? "the label"; return moveTo(which, { id, name }, { place: cameFrom, label: view.label }); }); }}
          onToInbox={() => { const which = sheet.targets; close(); void moveTo(which, null, { place: cameFrom, label: view.label }); }}
          onMakeRule={sheet.targets.length === 1 ? () => setSheet({ kind: "rule", target: sheet.targets[0] }) : undefined}
        />
      )}
      {sheet?.kind === "newlabel" && <NewLabelSheet labels={labels} onClose={close} onMade={(id) => { const which = sheet.rows; close(); void moveTo(which, { id, name: "the new label" }, { place: cameFrom, label: view.label }); }} />}
      {sheet?.kind === "rule" && <RuleSheet target={sheet.target} labels={labels} onClose={close} />}
      {sheet?.kind === "event" && <EventSheet accountId={sheet.at.account_id} threadKey={sheet.at.key} subject={sheet.subject} onClose={close} />}
      {sheet?.kind === "remind" && <ReminderSheet accountId={sheet.at.account_id} threadKey={sheet.at.key} subject={sheet.subject} onClose={close} />}
      {sheet?.kind === "stop" && (
        <StopSheet at={sheet.at} from={sheet.from} onClose={() => { close(); refresh(); }} onSpam={() => moveAway(sheet.at, "spam")}
          onLetter={(letter, got) => { leavingNow.current(got.put_away); refresh(); write(letterStart(sheet.at.account_id, letter)); }}
          onDone={(got) => {
            leavingNow.current(got.put_away);
            refresh();
            toast.success(`${personName(got.from)} was told to stop`, { action: { label: "Undo", onClick: () => void (async () => {
              try { await mailApi.keepThese(got.from.addr); if (got.put_away.length) await mailApi.actMany(got.put_away, "inbox"); } catch (e) { toast.error(apiErrorMessage(e, "Couldn't put those back.")); }
              refresh();
            })() } });
          }}
        />
      )}
      {sheet?.kind === "files" && <ListFileViewer files={sheet.files} start={sheet.start} onClose={close} />}
      {sheet?.kind === "keys" && <Dialog open size="sm" title="Keys" onClose={close}><dl className="em-keys">{SHORTCUTS.map(([key, what]) => <div key={key}><dt>{key.split("  ").map((k) => <kbd key={k}>{k}</kbd>)}</dt><dd>{what}</dd></div>)}</dl></Dialog>}
    </div>
  );
}
