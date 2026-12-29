import {
  AlarmClock,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  BellPlus,
  Box,
  CheckCircle2,
  CloudOff,
  Import,
  LayoutGrid,
  MoreHorizontal,
  Pin,
  PinOff,
  RotateCcw,
  Search,
  Settings,
  ShoppingBasket,
  StickyNote,
  Tag,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { BoardButton } from "@/components/frame/BoardButton";
import { useOwnBar } from "@/components/frame/dockState";
import { NetworkStatusToast } from "@/components/layout/NetworkStatusToast";
import { InstallFromLink } from "@/components/pwa/InstallFromLink";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { IconButton } from "@/components/shared/IconButton";
import { Menu, MenuButton, useContextMenu, type MenuItem } from "@/components/shared/Menu";
import { useBottomBarInset } from "@/components/shared/ToastViewport";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useAuthStore } from "@/store/authStore";
import { useAskedSettings } from "@/settings/asked";
import { toast } from "@/store/toastStore";
import { cn } from "@/utils/cn";

import { askingToDelete, noteOps } from "./actions";
import { useNotesAsk } from "./ask";
import { boardOrder, drawersOf, monthsOf, newestFirst, onBoard, type Drawer } from "./board";
import { AskNotes } from "./components/AskNotes";
import { attachPhotos } from "./components/attachPhotos";
import { BoardGround, Cards, CardsSkeleton, Drawers, justTouched } from "./components/Board";
import { Fold } from "./components/lines";
import { LabelsSheet } from "./components/LabelsSheet";
import { Missing } from "./components/Missing";
import { CardWorldProvider, type CardWorld } from "./components/NoteCard";
import { NoteSheet } from "./components/NoteSheet";
import { NotesSettingsSheet, useHasNotesSettings } from "./components/NotesSettings";
import { LabelChooser } from "./components/pickers";
import { Pop } from "./components/Pop";
import { ReminderPicker, reminderMoment, reminderWhen } from "./components/Reminder";
import { SelectionBar } from "./components/SelectionBar";
import { ShareDialog } from "./components/ShareDialog";
import { ShoppingMode } from "./components/ShoppingMode";
import { WriteLine } from "./components/WriteLine";
import { useNotesLive } from "./live";
import { takeNewNoteText } from "./newNote";
import "./notes.css";
import { byMatch, finds, hasLabel, isLabel, labelKey, wordsOf } from "./search";
import { takeSharedText } from "./shareStash";
import { closeDraft, fetchNote, initNotes, keepCopy, loadLists, loadTrash, newDraft, notesActions, searchServer, toShopping, useNote, useNotes } from "./store";
import { attachmentCounts, COLOR_NAMES, displayTitle, NOTE_COLORS, textDoc, uuid, type Note, type NoteLabel } from "./types";
import { addFiles, initUploads, kindOf } from "./uploads";
import { isQuestion, parts } from "./when";

type Place = { view: "home" | "archive" | "trash" | "reminders" | "label"; label?: string };

function parse(path: string): { place: Place; noteId: string | null; shop: boolean; toList: boolean } {
  const [a, b, c] = path.replace(/^\/notes\/?/, "").split("/");
  const at = (place: Place, noteId: string | null = null, shop = false, toList = false) => ({ place, noteId, shop, toList });
  if (a === "n" && b) return at({ view: "home" }, b, c === "shop");
  if (a === "shopping") return at({ view: "home" }, null, b === "shop", true);
  if (a === "archive" || a === "trash" || a === "reminders") return at({ view: a });
  if (a === "label" && b) return at({ view: "label", label: decodeURIComponent(b) });
  return at({ view: "home" });
}

function placePath(p: Place): string {
  if (p.view === "label") return `/notes/label/${encodeURIComponent(p.label ?? "")}`;
  return p.view === "home" ? "/notes" : `/notes/${p.view}`;
}

const TYPES = [
  { key: "list", label: "Lists" },
  { key: "shared", label: "Shared" },
  { key: "image", label: "Pictures" },
  { key: "voice", label: "Recordings" },
  { key: "reminder", label: "Reminders" },
] as const;

function isType(n: Note, type: string): boolean {
  if (type === "list") return n.kind === "list";
  if (type === "shared") return n.shared || !n.is_owner;
  if (type === "reminder") return !!n.reminder;
  const c = attachmentCounts(n);
  return type === "image" ? c.images > 0 : type === "voice" ? c.audio > 0 : true;
}

const byReminder = (a: Note, b: Note) => (a.reminder ? reminderMoment(a.reminder).getTime() : 0) - (b.reminder ? reminderMoment(b.reminder).getTime() : 0) || newestFirst(a, b);

/** Cards stay where they are while you tick on them; they are put in order
 *  again when one comes or goes, or when you come back from a note. */
function useSteady(list: Note[], again: string): Note[] {
  const last = useRef<{ sig: string; ids: string[] }>({ sig: "", ids: [] });
  return useMemo(() => {
    const sig = `${again}|${list.map((n) => `${n.id}${n.pinned ? n.position : ""}${n.shopping ? "s" : ""}`).sort().join()}`;
    if (last.current.sig !== sig) {
      last.current = { sig, ids: list.map((n) => n.id) };
      return list;
    }
    const by = new Map(list.map((n) => [n.id, n]));
    return last.current.ids.map((id) => by.get(id)!);
  }, [list, again]);
}

interface Group {
  key: string;
  title?: string;
  notes: Note[];
  /** One line until it is opened (older months). */
  folded?: boolean;
}

/**
 * ``/notes``: a fridge door with only what you are using now. Your shopping
 * list, what you keep at hand and what changed in the last two weeks are on
 * the board; everything else lies in a drawer for each label. Inside
 * Promptly in a browser (``embedded``); on its own as the installed Notes
 * app. Works with no connection: everything is kept on the device and saved
 * when the connection is back.
 */
export function NotesApp({ embedded = false }: { embedded?: boolean } = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const uid = useAuthStore((s) => s.user?.id ?? null);
  const phone = useIsMobile(767);
  const narrow = useIsMobile(859);

  const ready = useNotes((s) => s.ready);
  const loaded = useNotes((s) => s.loaded);
  const loadError = useNotes((s) => s.loadError);
  const notes = useNotes((s) => s.notes);
  const users = useNotes((s) => s.users);
  const outbox = useNotes((s) => s.outbox);
  const sync = useNotes((s) => s.sync);
  const lost = useNotes((s) => s.lost);

  const route = parse(location.pathname);
  const { noteId, shop } = route;
  const state = location.state as { from?: string; focus?: "title" | "body" | "list"; noBack?: boolean; record?: boolean } | null;
  // With a note open over the board, the board stays where it was.
  const from = state?.from;
  const place = noteId && from ? parse(from.split("?")[0]).place : route.place;
  const q = params.get("q") ?? "";
  const typeFilter = params.get("type");
  const colorFilter = params.get("color");
  // "See all" from a person page (N2.5): the notes you and they both have.
  const withUser = params.get("with");
  const searching = !!(q.trim() || typeFilter || colorFilter || withUser);
  const [finding, setFinding] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const [hits, setHits] = useState<{ q: string; ids: Set<string>; related: string[] } | null>(null);
  const [asked, setAsked] = useState<{ q: string; n: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!uid) return;
    void initNotes(uid);
    void initUploads(uid);
  }, [uid]);
  useNotesLive(!!uid && ready);

  useEffect(() => {
    const before = document.title;
    document.title = "Notes";
    return () => {
      document.title = before;
    };
  }, []);

  useEffect(() => {
    if (place.view === "trash" && ready) void loadTrash();
  }, [place.view, ready]);

  // Leaving a note that was being started keeps it (or drops it if empty).
  const lastNote = useRef<string | null>(null);
  useEffect(() => {
    const prev = lastNote.current;
    lastNote.current = noteId;
    if (prev && prev !== noteId && useNotes.getState().drafts[prev]) closeDraft(prev);
  }, [noteId]);

  // Shared from another app into the installed Notes app.
  useEffect(() => {
    if (!ready || params.get("shared") !== "1") return;
    void (async () => {
      const items = await takeSharedText();
      let last: string | null = null;
      let skipped = 0;
      for (const s of items) {
        const body = [s.text, s.url && !s.text.includes(s.url) ? s.url : ""].filter(Boolean).join("\n");
        const id = newDraft("text", { title: s.title.slice(0, 300), body_doc: textDoc(body), body_text: body, source: "share" });
        const files = (s.files ?? []).filter((f) => kindOf(f));
        skipped += (s.files?.length ?? 0) - files.length;
        if (files.length) {
          addFiles(id, files);
          last = id;
        } else if (closeDraft(id)) last = id;
      }
      if (skipped) toast.error("Only pictures and recordings can go in a note. The rest wasn't added.");
      const next = new URLSearchParams(params);
      next.delete("shared");
      setParams(next, { replace: true });
      if (last) navigate(`/notes/n/${last}`, { state: { from: "/notes" } });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  // "New list" / "New note" / "Voice note" from the installed app's shortcuts,
  // and from elsewhere in Promptly (Files' New → Note, the Ctrl+K palette;
  // words typed there come along: ``newNote.ts``).
  const newParam = params.get("new");
  useEffect(() => {
    const kind = newParam;
    if (!ready || (kind !== "list" && kind !== "note" && kind !== "voice")) return;
    const text = takeNewNoteText(kind);
    const opts: Partial<Note> = kind === "voice" ? { source: "voice" } : {};
    if (text && kind === "list") {
      const items = parts(text)
        .slice(0, 1000)
        .map((t, n) => ({ id: uuid(), parent_id: null, text: t.slice(0, 1000), checked: false, position: n + 1 }));
      Object.assign(opts, { items, items_total: items.length });
    } else if (text) {
      Object.assign(opts, { body_doc: textDoc(text), body_text: text });
    }
    const id = newDraft(kind === "list" ? "list" : "text", opts);
    navigate(`/notes/n/${id}`, { replace: true, state: { from: "/notes", focus: kind === "list" ? "list" : kind === "voice" ? undefined : "body", noBack: true, record: kind === "voice" } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, newParam]);

  // ``/notes/shopping``: the one shopping list, whichever note that is.
  const toList = route.toList;
  useEffect(() => {
    if (!toList || !ready || (!loaded.main && !loadError)) return;
    const { id } = toShopping([]);
    navigate(`/notes/n/${id}${shop ? "/shop" : ""}`, { replace: true, state: { from: "/notes", noBack: true } });
  }, [toList, shop, ready, loaded.main, loadError, navigate]);

  // Server search: words deep in long notes and every list item.
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setHits(null);
      return;
    }
    const t = setTimeout(async () => {
      const found = await searchServer(term);
      if (found) setHits({ q: term, ids: new Set(found.ids), related: found.related });
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  // ------------------------------------------------------------ what to show
  const all = useMemo(() => Object.values(notes), [notes]);
  const live = useMemo(() => all.filter((n) => !n.trashed_at), [all]);
  const labels = useMemo(() => {
    const m = new Map<string, NoteLabel & { count: number }>();
    for (const n of live)
      for (const l of n.labels) {
        const key = labelKey(l);
        m.set(key, { ...l, count: (m.get(key)?.count ?? 0) + 1 });
      }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  }, [live]);
  const label = place.view === "label" ? labels.find((l) => isLabel(l, place.label)) ?? null : null;
  const unlabelled = place.view === "label" && place.label === "none";
  // A ``~name`` link whose label now has its id: show the lasting link.
  useEffect(() => {
    if (place.view !== "label" || !place.label?.startsWith("~") || !label?.id || noteId) return;
    navigate({ pathname: `/notes/label/${encodeURIComponent(label.id)}`, search: location.search }, { replace: true });
  }, [place.view, place.label, label?.id, noteId, navigate, location.search]);

  const drawers = useMemo(() => drawersOf(live, now), [live, now]);
  const words = useMemo(() => wordsOf(q), [q]);

  const visible = useMemo(() => {
    if (searching) {
      const term = q.trim();
      return live
        .filter((n) => {
          if (typeFilter && !isType(n, typeFilter)) return false;
          if (colorFilter && n.color !== colorFilter) return false;
          if (withUser && n.owner_id !== withUser && !n.member_ids.includes(withUser)) return false;
          return !words.length || finds(n, words) || (hits?.q === term && hits.ids.has(n.id));
        })
        .sort(byMatch(words));
    }
    if (place.view === "trash") return all.filter((n) => n.trashed_at && n.is_owner).sort((a, b) => (b.trashed_at ?? "").localeCompare(a.trashed_at ?? ""));
    if (place.view === "archive") return live.filter((n) => n.archived).sort(newestFirst);
    if (place.view === "reminders") return live.filter((n) => n.reminder).sort(byReminder);
    if (unlabelled) return live.filter((n) => !n.archived && !n.labels.length).sort(boardOrder);
    if (place.view === "label") return live.filter((n) => !n.archived && hasLabel(n, place.label)).sort(boardOrder);
    return live.filter((n) => onBoard(n, now)).sort(boardOrder);
  }, [all, live, searching, q, words, typeFilter, colorFilter, withUser, place.view, place.label, unlabelled, hits, now]);
  const steady = useSteady(visible, `${location.search}|${placePath(place)}|${noteId ? "open" : ""}`);

  // Notes about what you typed that don't use the words (AI search, online
  // only), under the exact matches, with the same filters.
  const related = useMemo(() => {
    const term = q.trim();
    if (!term || hits?.q !== term) return [];
    const shown = new Set(visible.map((n) => n.id));
    return hits.related
      .map((id) => notes[id])
      .filter((n): n is Note => !!n && !n.trashed_at && !shown.has(n.id))
      .filter((n) => (!typeFilter || isType(n, typeFilter)) && (!colorFilter || n.color === colorFilter) && (!withUser || n.owner_id === withUser || n.member_ids.includes(withUser)))
      .slice(0, 8);
  }, [q, hits, visible, notes, typeFilter, colorFilter, withUser]);

  const groups = useMemo<Group[]>(() => {
    const out: Group[] = [];
    if (searching) {
      out.push({ key: "results", notes: steady }, { key: "related", title: "Related notes", notes: related });
    } else if (place.view === "reminders") {
      const at = new Date(now);
      for (const [key, title] of [["overdue", "Overdue"], ["today", "Today"], ["upcoming", "Coming up"]]) out.push({ key, title, notes: steady.filter((n) => n.reminder && reminderWhen(n.reminder, at) === key) });
    } else if (place.view === "archive" || place.view === "label") {
      // What is on the board, then by month: the older ones one line each.
      const away = place.view === "archive" ? steady : steady.filter((n) => !onBoard(n, now));
      if (place.view === "label") out.push({ key: "board", title: "On the board", notes: steady.filter((n) => onBoard(n, now)) });
      monthsOf(away, new Date(now)).forEach((m, i) => out.push({ key: m.key, title: m.name, notes: m.notes, folded: i >= 2 }));
    } else out.push({ key: place.view, notes: steady });
    return out.filter((g) => g.notes.length);
  }, [steady, related, searching, place.view, now]);
  const order = useMemo(() => groups.flatMap((g) => g.notes.map((n) => n.id)), [groups]);

  // Selection follows what's on screen.
  useEffect(() => {
    setSelected((s) => {
      const keep = new Set([...s].filter((id) => order.includes(id)));
      return keep.size === s.size ? s : keep;
    });
  }, [order]);
  useEffect(() => {
    setSelected(new Set());
    scroller.current?.scrollTo({ top: 0 });
  }, [place.view, place.label]);
  useEffect(() => {
    if (!selected.size || noteId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !askingToDelete()) setSelected(new Set());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected.size, noteId]);

  // ------------------------------------------------------------ actions
  const here = location.pathname + location.search;
  const openNote = useCallback((id: string, focus?: string) => navigate(`/notes/n/${id}`, { state: { from: here, focus } }), [navigate, here]);
  const goShop = useCallback((id: string) => navigate(`/notes/n/${id}/shop`, { state: { from: here } }), [navigate, here]);
  const noBack = !!state?.noBack;
  const closeNote = useCallback(() => {
    if (from && !noBack) navigate(-1);
    else navigate(placePath(place), { replace: true });
  }, [from, noBack, navigate, place]);

  const [labelFor, setLabelFor] = useState<{ ids: string[]; anchor: HTMLElement } | null>(null);
  const [remindFor, setRemindFor] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const [shareFor, setShareFor] = useState<string | null>(null);
  const [editLabels, setEditLabels] = useState(false);
  const [settings, setSettings] = useState(false);
  const hasSettings = useHasNotesSettings();
  useAskedSettings(() => setSettings(true));
  const menu = useContextMenu<string>();
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const trash = place.view === "trash" && !searching;

  const waiting = useMemo(() => new Set(outbox.filter((x) => !x.landed && sync !== "saving" && sync !== "idle").map((x) => x.op.id)), [outbox, sync]);
  const openMenu = useCallback(
    (id: string, at: HTMLElement | { x: number; y: number }) => {
      if (at instanceof HTMLElement) setMenuAt(null);
      else setMenuAt(at);
      menu.open(at instanceof HTMLElement ? at : (document.querySelector<HTMLElement>(`[data-note-card="${id}"]`) ?? document.body), id);
    },
    [menu],
  );
  const world = useMemo<CardWorld>(
    () => ({
      me: uid,
      users,
      selected,
      waiting,
      trash,
      words: searching ? words : [],
      open: (id) => !justTouched() && openNote(id),
      select: (id, how) => {
        if (justTouched()) return;
        setSelected((s) => {
          const next = new Set(s);
          if (how === "range" && anchor.current && order.includes(anchor.current)) {
            const a = order.indexOf(anchor.current);
            const b = order.indexOf(id);
            for (const x of order.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(x);
          } else if (next.has(id)) next.delete(id);
          else next.add(id);
          anchor.current = id;
          return next;
        });
      },
      menu: openMenu,
      shop: goShop,
    }),
    [uid, users, selected, waiting, trash, searching, words, openNote, order, openMenu, goShop],
  );

  const cardItems = (id: string): MenuItem[] => {
    const n = notes[id];
    if (!n) return [];
    if (n.trashed_at)
      return [
        { label: "Restore", icon: RotateCcw, onSelect: () => noteOps.restore([id]) },
        { label: "Delete forever", icon: Trash2, danger: true, onSelect: () => void noteOps.forever([id]) },
      ];
    const card = () => document.querySelector<HTMLElement>(`[data-note-card="${id}"]`);
    const up = onBoard(n, now);
    return [
      n.shopping && { label: "Start shopping", icon: ShoppingBasket, onSelect: () => goShop(id) },
      !n.shopping && (up ? { label: "Put away", icon: Box, onSelect: () => noteOps.away([id]) } : { label: "Put on the board", icon: LayoutGrid, onSelect: () => noteOps.board([id]) }),
      !n.shopping && { label: n.pinned ? "Don't keep at hand" : "Keep at hand", icon: n.pinned ? PinOff : Pin, onSelect: () => noteOps.pin([id], !n.pinned) },
      { type: "divider" },
      { label: n.reminder ? "Change the reminder" : "Remind me", icon: BellPlus, onSelect: () => { const a = card(); if (a) setRemindFor({ id, anchor: a }); } },
      { label: "Labels", icon: Tag, onSelect: () => { const a = card(); if (a) setLabelFor({ ids: [id], anchor: a }); } },
      { label: n.is_owner ? "Share" : "People on this note", icon: n.is_owner ? UserPlus : Users, onSelect: () => setShareFor(id) },
      { label: "Select", icon: CheckCircle2, onSelect: () => setSelected((s) => new Set(s).add(id)) },
      { type: "divider" },
      { label: n.archived ? "Unarchive" : "Archive", icon: n.archived ? ArchiveRestore : Archive, onSelect: () => noteOps.archive([id], !n.archived) },
      { label: n.is_owner ? "Delete" : "Remove from my notes", icon: Trash2, danger: true, onSelect: () => noteOps.trash([id]) },
    ];
  };

  const onMove = (id: string, over: string) => {
    const list = Object.values(notes).filter((n) => n.pinned && !n.archived && !n.trashed_at).sort((a, b) => a.position - b.position);
    const a = list.findIndex((n) => n.id === id);
    const b = list.findIndex((n) => n.id === over);
    if (a < 0 || b < 0) return;
    const rest = list.filter((n) => n.id !== id);
    const at = rest.findIndex((n) => n.id === over) + (b > a ? 1 : 0);
    const before = rest[at - 1]?.position;
    const after = rest[at]?.position;
    notesActions.me(id, { position: before === undefined ? (after ?? 0) - 1 : after === undefined ? before + 1 : (before + after) / 2 });
  };

  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  const clearSearch = () => {
    const next = new URLSearchParams(params);
    for (const k of ["q", "type", "color", "with"]) next.delete(k);
    setParams(next, { replace: true });
    setFinding(false);
    setAsked(null);
  };
  const ask = (question: string) => {
    setAsked((a) => ({ q: question, n: (a?.n ?? 0) + 1 }));
    if (question !== q.trim()) setParam("q", question);
  };

  // ------------------------------------------------------------ writing
  const start = label ? { labels: [{ id: label.id, name: label.name, color: label.color }] } : {};
  const newNote = (kind: "text" | "list" | "voice", fill?: (id: string) => void) => {
    const id = newDraft(kind === "list" ? "list" : "text", kind === "voice" ? { ...start, source: "voice" } : start);
    fill?.(id);
    navigate(`/notes/n/${id}`, { state: { from: here, record: kind === "voice", focus: kind === "list" ? "list" : kind === "text" && !fill ? "body" : undefined } });
  };

  // ------------------------------------------------------------ the open note
  const open = useNote(noteId);
  const [openState, setOpenState] = useState<"idle" | "loading" | "gone">("idle");
  useEffect(() => {
    if (!noteId || !ready) return;
    let left = false;
    const leave = () => {
      left = true;
    };
    const k = useNotes.getState().known[noteId];
    if (useNotes.getState().drafts[noteId] || (k && !k.partial) || k?.local) {
      // We have it whole: show it now, and check for anything newer.
      setOpenState("idle");
      if (k && !k.local) void fetchNote(noteId).then((r) => !left && r === "gone" && setOpenState("gone"));
      return leave;
    }
    setOpenState("loading");
    void fetchNote(noteId).then((r) => !left && setOpenState(r === "gone" ? "gone" : "idle"));
    return leave;
  }, [noteId, ready]);
  const whole = open && (useNotes.getState().drafts[open.id] || !useNotes.getState().known[open.id]?.partial);
  /** "Keep a copy" of a note that's no longer shared with you. */
  const keep = () => {
    const copy = noteId ? keepCopy(noteId) : null;
    if (!copy) return;
    toast.success("Kept a copy in your notes");
    navigate(`/notes/n/${copy}`, { replace: true, state: { from: "/notes" } });
  };

  useNotesAsk({ note: noteId ? open ?? null : null, shopping: all.some((n) => n.shopping && n.items_total > n.items_checked) });

  // ------------------------------------------------------------ pieces
  const writes = !searching && !finding && (place.view === "home" || place.view === "label");
  const ownBar = phone && writes && !selected.size;
  useOwnBar(phone);
  useBottomBarInset(ownBar || (phone && selected.size > 0) ? 72 : 0, phone);

  const pending = outbox.filter((x) => !x.landed).length;
  const syncNote = pending > 0 && (sync === "offline" || sync === "retrying" || sync === "signed_out") && (
    <span role="status" title={pending === 1 ? "1 change waiting" : `${pending} changes waiting`} className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--surface-2)] px-3 py-1.5 text-[13px] text-[var(--text-muted)]">
      <CloudOff className="h-3.5 w-3.5" aria-hidden />
      {sync === "offline" ? "Offline" : sync === "signed_out" ? "Sign in to save" : "Couldn't save, trying again"}
    </span>
  );

  const withName = withUser ? users[withUser]?.username || "them" : null;
  const title = searching
    ? withName && !q.trim() && !typeFilter && !colorFilter ? `Notes with ${withName}` : "Search"
    : place.view === "archive" ? "Archive"
      : place.view === "trash" ? "Trash"
        : place.view === "reminders" ? "Reminders"
          : place.view === "label" ? (unlabelled ? drawers.find((d) => d.id === null)?.name ?? "Older notes" : label?.name ?? "Label")
            : "Notes";
  const home = place.view === "home" && !searching;

  const more: MenuItem[] = [
    { label: "Reminders", icon: AlarmClock, onSelect: () => navigate("/notes/reminders") },
    { label: "Archive", icon: Archive, onSelect: () => navigate("/notes/archive") },
    { label: "Trash", icon: Trash2, onSelect: () => navigate("/notes/trash") },
    { type: "divider" },
    labels.length > 0 && { label: "Edit labels", icon: Tag, onSelect: () => setEditLabels(true) },
    { label: "Bring notes from Google Keep", icon: Import, onSelect: () => navigate(KEEP_IMPORT) },
    hasSettings && { label: "Settings", icon: Settings, onSelect: () => setSettings(true) },
  ];

  const find = (
    <label className="note-find">
      <Search className="h-[18px] w-[18px] shrink-0" aria-hidden />
      <input
        ref={field}
        type="search"
        enterKeyHint="search"
        value={q}
        onChange={(e) => setParam("q", e.target.value || null)}
        onFocus={() => setFinding(true)}
        onBlur={() => setTimeout(() => setFinding((f) => f && phone), 150)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            clearSearch();
            field.current?.blur();
          } else if (e.key === "Enter" && isQuestion(q)) {
            e.preventDefault();
            ask(q.trim());
          }
        }}
        autoFocus={phone}
        autoComplete="off"
        placeholder="Find, or ask your notes"
        aria-label="Search your notes"
      />
      {searching && !phone && (
        <button type="button" onClick={clearSearch} aria-label="Clear search" className="ui-ib h-9 w-9 shrink-0 rounded-full">
          <X className="h-4 w-4" />
        </button>
      )}
    </label>
  );

  const showFind = phone && (searching || finding);
  const header = (
    <header className="note-top">
      {showFind ? (
        <>
          <IconButton label="Close search" icon={ArrowLeft} onClick={clearSearch} className="h-11 w-11" />
          <h1 className="sr-only">{title}</h1>
          {find}
        </>
      ) : (
        <>
          {phone && !home ? <IconButton label="All notes" icon={ArrowLeft} onClick={() => navigate("/notes")} className="h-11 w-11" /> : <BoardButton />}
          <h1 className={cn("note-top-name", !phone && "w-[250px] flex-none max-[1100px]:w-auto max-[1100px]:pr-4")}>{phone ? title : "Notes"}</h1>
          {!phone && <div className="flex min-w-0 max-w-[460px] flex-1">{find}</div>}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {syncNote}
            {phone && <IconButton label="Search" icon={Search} onClick={() => setFinding(true)} className="h-11 w-11" />}
            <MenuButton label="Notes menu" items={more} className="ui-ib h-11 w-11">
              <MoreHorizontal className="h-5 w-5" aria-hidden />
              <span className="sr-only">Notes menu</span>
            </MenuButton>
          </div>
        </>
      )}
    </header>
  );

  const usedTypes = TYPES.filter((t) => live.some((n) => isType(n, t.key)));
  const usedColors = NOTE_COLORS.filter((c) => c !== "default" && live.some((n) => n.color === c));
  const filters = (searching || finding) && (usedTypes.length > 0 || usedColors.length > 0 || !!withUser) && (
    <div role="group" aria-label="Show only" className="note-filters" onMouseDown={(e) => e.preventDefault()}>
      {withUser && (
        <button type="button" aria-pressed onClick={() => setParam("with", null)} className="note-tag">
          With {withName} <X className="h-3.5 w-3.5" aria-label="Show all notes" />
        </button>
      )}
      {usedTypes.map((t) => (
        <button key={t.key} type="button" aria-pressed={typeFilter === t.key} onClick={() => setParam("type", typeFilter === t.key ? null : t.key)} className="note-tag">
          {t.label}
        </button>
      ))}
      {usedColors.map((c) => (
        <button key={c} type="button" data-color={c} aria-label={COLOR_NAMES[c]} title={COLOR_NAMES[c]} aria-pressed={colorFilter === c} onClick={() => setParam("color", colorFilter === c ? null : c)} className="note-c note-dot" />
      ))}
    </div>
  );

  const nothing = ((): ReactNode => {
    if (!ready || (!loaded.main && !all.length)) {
      if (loadError) return <EmptyState icon={<CloudOff className="h-5 w-5" />} title="Couldn't load your notes" description={loadError} action={<Button variant="primary" onClick={() => void loadLists()}>Try again</Button>} />;
      if (ready && navigator.onLine === false) return <EmptyState icon={<CloudOff className="h-5 w-5" />} title="You're offline" description="Your notes will show once you're connected. What you write now is kept on this device." />;
      return <CardsSkeleton />;
    }
    if (order.length) return null;
    if (searching) {
      if (withUser && !q.trim() && !typeFilter && !colorFilter) return <EmptyState icon={<Users className="h-5 w-5" />} title={`You and ${withName} don't have any notes together`} description="Notes you share with each other show here." />;
      return <EmptyState icon={<Search className="h-5 w-5" />} title={q.trim() ? `No note says “${q.trim()}”` : "No notes like that"} description="Try other words, or fewer of them." />;
    }
    if (place.view === "trash") return loaded.trash ? <EmptyState icon={<Trash2 className="h-5 w-5" />} title="The Trash is empty" description="Notes you delete stay here for 30 days." /> : <CardsSkeleton label="Loading the Trash…" />;
    if (place.view === "archive") return <EmptyState icon={<Archive className="h-5 w-5" />} title="Nothing in the archive" description="Archive a note you're done with but want to keep." />;
    if (place.view === "reminders") return <EmptyState icon={<AlarmClock className="h-5 w-5" />} title="No reminders on your notes" description="Press the bell on a note to be reminded about it. It's in your Tasks too." />;
    if (place.view === "label") return <EmptyState icon={<Box className="h-5 w-5" />} title="This drawer is empty" description={label ? `Notes with the label ${label.name} are kept here.` : undefined} />;
    if (live.length) return <EmptyState icon={<StickyNote className="h-5 w-5" />} title="The board is clear" description="Notes you haven't touched for two weeks are in their drawers." />;
    return (
      <EmptyState
        icon={<StickyNote className="h-5 w-5" />}
        title="Write your first note"
        description="Or things to buy, or something to remember. It all starts in the same line."
        action={<Button leftIcon={<Import className="h-4 w-4" />} onClick={() => navigate(KEEP_IMPORT)}>Bring notes from Google Keep</Button>}
      />
    );
  })();

  const side = !narrow && drawers.length > 0 && (
    <aside className="note-side promptly-scroll">
      <Drawers drawers={drawers} open={place.view === "label" && !searching ? (unlabelled ? "none" : label ? labelKey(label) : null) : undefined} onOpen={(d) => navigate(drawerPath(d))} />
    </aside>
  );

  const write = writes && !selected.size && (
    <WriteLine
      phone={phone}
      label={label}
      onNew={(kind) => newNote(kind)}
      onFiles={(files) => newNote("text", (id) => addFiles(id, files))}
      onPhotos={(photos) => newNote("text", (id) => attachPhotos(id, photos))}
      onAsk={ask}
      onSaved={() => scroller.current?.scrollTo({ top: 0, behavior: "smooth" })}
    />
  );
  const labelPop = labelFor && (() => {
    const ns = labelFor.ids.map((id) => notes[id]).filter(Boolean);
    const every = (name: string) => ns.every((n) => n.labels.some((l) => l.name.toLowerCase() === name));
    const some = new Set(ns.flatMap((n) => n.labels.map((l) => l.name.toLowerCase())).filter((name) => !every(name)));
    return (
      <Pop anchor={labelFor.anchor} label="Labels" onClose={() => setLabelFor(null)} width={260}>
        <LabelChooser value={labels.filter((l) => every(l.name.toLowerCase()))} mixed={some} extra={labels} onToggle={(l, on) => noteOps.label(labelFor.ids, l, on)} />
      </Pop>
    );
  })();

  return (
    <div className={cn("relative flex flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]", embedded ? "h-full min-h-0" : "h-[100dvh] pl-safe pr-safe")}>
      <CardWorldProvider value={world}>
        <BoardGround
          notes={notes}
          drawers={drawers}
          onAway={(id, d) => noteOps.away([id], d.id === null ? null : { id: d.id.startsWith("~") ? "" : d.id, name: d.name, color: d.color })}
          onMove={onMove}
          onHold={openMenu}
        >
          {selected.size > 0 ? (
            <SelectionBar notes={[...selected].map((id) => notes[id]).filter(Boolean)} trash={trash} phone={phone} onLabels={(ids, at) => setLabelFor({ ids, anchor: at })} onDone={() => setSelected(new Set())} />
          ) : (
            header
          )}
          <div className="flex min-h-0 flex-1">
            {side}
            <div data-toast-anchor ref={scroller} className={cn("note-view promptly-scroll", !side && "is-wide")}>
              {filters}
              {!phone && !home && !searching && (
                <div className="flex items-center gap-2 pb-4">
                  <IconButton label="Back to the board of notes" icon={ArrowLeft} onClick={() => navigate("/notes")} className="-ml-2 h-11 w-11" />
                  <h2 className="min-w-0 truncate text-[22px] font-bold tracking-tight">{title}</h2>
                </div>
              )}
              {!phone && write}
              {q.trim().length > 2 && !nothingLoaded(ready, loaded.main, all.length) && (
                <div className="mb-4">
                  <AskNotes question={q.trim()} asked={asked} onAsk={() => ask(q.trim())} onOpen={openNote} />
                </div>
              )}
              {trash && order.length > 0 && (
                <div className="mb-4 flex flex-wrap items-center gap-x-3 text-[15px] text-[var(--text-muted)]">
                  <span className="min-w-0 flex-1">Notes here are deleted after 30 days.</span>
                  <Button
                    variant="ghost"
                    onClick={async () => {
                      if (await confirm({ title: "Empty the Trash?", message: "Every note in the Trash will be deleted forever. This can't be undone.", confirmLabel: "Empty Trash", danger: true })) notesActions.emptyTrash();
                    }}
                  >
                    Empty Trash
                  </Button>
                </div>
              )}
              {nothing}
              {!nothing &&
                groups.map((g) => (
                  <GroupOf key={`${placePath(place)}:${g.key}`} group={g} onWipe={phone && !trash && !selected.size && !searching ? (n) => (onBoard(n, now) ? noteOps.away([n.id]) : noteOps.board([n.id])) : undefined} />
                ))}
              {narrow && home && ready && (
                <div className="pt-7">
                  <Drawers drawers={drawers} onOpen={(d) => navigate(drawerPath(d))} />
                </div>
              )}
            </div>
          </div>
          {phone && write}
        </BoardGround>
      </CardWorldProvider>

      {noteId && !shop && open && whole && <NoteSheet key={open.id} note={open} onClose={closeNote} onShop={() => navigate(`/notes/n/${open.id}/shop`, { state: { from: here } })} autoFocus={state?.focus} startWith={state?.record ? "record" : undefined} />}
      {noteId && shop && open && whole && <ShoppingMode key={open.id} note={open} onClose={closeNote} />}
      {noteId && ready && !(open && whole) && <Missing state={openState} lost={!!lost[noteId]} onBack={closeNote} onKeep={keep} />}

      <Menu {...menu.menuProps} anchor={menuAt ?? menu.menuProps.anchor} items={menu.target ? cardItems(menu.target) : []} label={menu.target && notes[menu.target] ? `More for ${displayTitle(notes[menu.target])}` : "More"} />
      {editLabels && <LabelsSheet labels={labels} onClose={() => setEditLabels(false)} />}
      {settings && <NotesSettingsSheet onClose={() => setSettings(false)} />}
      {labelPop}
      {remindFor && notes[remindFor.id] && <ReminderPicker note={notes[remindFor.id]} anchor={remindFor.anchor} onClose={() => setRemindFor(null)} />}
      {shareFor && notes[shareFor] && <ShareDialog note={notes[shareFor]} onClose={() => setShareFor(null)} />}
      {!embedded && (
        <>
          <InstallFromLink appName="Promptly Notes" iconSrc="/item-icons/notes-192.png" description="Your notes and lists, as their own app." />
          <NetworkStatusToast />
        </>
      )}
    </div>
  );
}

/** Moving in from Google Keep (N1.6): a Keep import on the Import page. */
const KEEP_IMPORT = "/files/import?start=keep";
const drawerPath = (d: Drawer) => `/notes/label/${encodeURIComponent(d.id ?? "none")}`;
const nothingLoaded = (ready: boolean, main: boolean, count: number) => !ready || (!main && !count);

function GroupOf({ group: g, onWipe }: { group: Group; onWipe?: (n: Note) => void }) {
  const [open, setOpen] = useState(false);
  if (g.folded)
    return (
      <Fold open={open} onOpen={setOpen} label={g.title} count={g.notes.length} className="note-month">
        <div className="px-0.5 pb-4 pt-1">
          <Cards notes={g.notes} label={g.title ?? "Notes"} onWipe={onWipe} />
        </div>
      </Fold>
    );
  return (
    <div className={g.title ? "pb-7" : undefined}>
      {g.title && <h2 className="px-1 pb-3 text-[15px] font-semibold text-[var(--text-muted)]">{g.title}</h2>}
      <Cards notes={g.notes} label={g.title ?? "Notes"} onWipe={onWipe} />
    </div>
  );
}
