import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ComponentType } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight, Brush, CheckSquare, ChevronDown, ChevronUp, Circle, Copy, EyeOff, FormInput, Highlighter, History, ImagePlus, Layers, Loader2, Lock,
  LockOpen, Minus, MousePointer2, PanelLeft, Plus, Redo2, RotateCcw, ScanText, Search, Scissors, Shapes, Shrink, Signature as SignIcon,
  Square, SquarePen, StickyNote, Strikethrough, TextCursorInput, Type, Underline, Undo2, X, Check, ChevronsUpDown,
} from "lucide-react";

import { filesApi, type FileItem } from "@/api/files";
import { pdfApi, type PageWords, type PdfAt, type Signature } from "@/api/pdf";
import { MyFilesPicker } from "@/components/admin/MyFilesPicker";
import { VersionHistoryPanel } from "@/components/files/VersionHistoryPanel";
import { confirm } from "@/components/shared/ConfirmDialog";
import { MenuButton } from "@/components/shared/Menu";
import { anyLayer } from "@/components/shared/overlayStack";
import { Popover } from "@/components/shared/Popover";
import { useIsMobile } from "@/hooks/useIsMobile";
import { loadPdfViewer, openPdf } from "@/lib/pdfjs";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { BarButton, Divide, EndButtons, LookBar, partsOf, type Look } from "./bars";
import { BlackDialog, PasswordDialog, ShrinkDialog, SplitDialog, Unlock } from "./Dialogs";
import { joinRects, mapBox, type Box, type Point } from "./geometry";
import { areaOf, fitText, loadFonts, moved } from "./marks";
import {
  addMark, changeMark, changePicture, changeWords, copyPage, describePages, filesOf, hasBlack, historyReducer, insertPages, movePages, newId, newPage,
  onPage, removeMark, removePages, startHistory, startState, toPlan, turnPages, type EditState, type Finish, type Mark, type PageState, type WordChange,
} from "./model";
import { NoteCard } from "./NoteCard";
import { labelOf, marksOf, Overlay, wordsNow, type Picked, type Tool } from "./Overlay";
import { PagesPanel, type PageOps } from "./PagesPanel";
import { PageView, type TextMap } from "./PageView";
import { SignaturePicker, SignDialog, useSignatures } from "./SignDialog";
import { useFaces, type Face } from "./useFaces";
import { useFind } from "./useFind";

/**
 * The PDF editor. It shows the PDF itself (pdf.js) and lets someone change its
 * words and pictures, sign, mark up, black out, fill in, and put its pages in
 * order. What they do is kept as a plan (``model.ts``), so every step can be
 * undone; **Save** has the server carry the plan out (``files/pdfed``), and
 * what it replaces becomes a version. Whoever can only view can do the same
 * and save a copy of their own.
 */
type PDFDocumentProxy = import("pdfjs-dist").PDFDocumentProxy;
type LoadingTask = import("pdfjs-dist").PDFDocumentLoadingTask;
type LinkService = InstanceType<Awaited<ReturnType<typeof loadPdfViewer>>["viewer"]["PDFLinkService"]>;
type Icon = ComponentType<{ className?: string }>;

export interface PdfViewerProps {
  fileId: string;
  filename: string;
  data: ArrayBuffer;
  /** Which bytes ``data`` is (the download's ``X-File-Revision``). */
  revision: string | null;
  /** May this person save over it? */
  canEdit: boolean;
  /** Is it a PDF that can be worked on? A preview made from another file is only read. */
  tools?: boolean;
  /** Where new files go (``null`` = My files). */
  copyFolderId: string | null;
  initialPage?: number;
  onDirtyChange?: (dirty: boolean) => void;
  /** Something is open that needs the room at the sides. */
  onWorking?: (working: boolean) => void;
  /** After a save or a restore — the file's size and date changed. */
  onChanged?: () => void;
  /** After a restore: load the file again. */
  onReload?: () => void;
}

const DPI = 96 / 72;
const DotIcon: Icon = ({ className }) => <Circle className={cn(className, "scale-50 fill-current")} />;
const GROUPS: { key: string; label: string; icon: Icon; tools: [Tool, string, Icon][] }[] = [
  { key: "markup", label: "Mark up", icon: Highlighter, tools: [["highlight", "Highlight", Highlighter], ["underline", "Underline", Underline], ["strike", "Strike through", Strikethrough]] },
  { key: "ink", label: "Draw", icon: Brush, tools: [["ink", "Draw", Brush]] },
  { key: "text", label: "Add text", icon: Type, tools: [["text", "Add text", Type]] },
  {
    key: "shapes", label: "Shapes and ticks", icon: Shapes,
    tools: [["rect", "Rectangle", Square], ["ellipse", "Oval", Circle], ["line", "Line", Minus], ["arrow", "Arrow", ArrowUpRight], ["tick", "Tick", Check], ["cross", "Cross", X], ["dot", "Dot", DotIcon]],
  },
];
const FIELDS: [Tool, string, Icon][] = [["field-text", "Text to fill in", TextCursorInput], ["field-check", "Box to tick", CheckSquare], ["field-choice", "List to choose from", ChevronsUpDown]];
const HINTS: Partial<Record<Tool, string>> = {
  words: "Click any words or picture to change them",
  text: "Click where the text goes",
  note: "Click where the note goes",
  redact: "Drag over what nobody should read",
  signature: "Click where you sign",
  picture: "Click where the picture goes",
  "field-text": "Drag where people type",
  "field-check": "Click where the box goes",
  "field-choice": "Drag where the list goes",
};
const START: Record<string, Look> = {
  highlight: { color: "#ffd933" },
  underline: { color: "#d0342c" },
  strike: { color: "#d0342c" },
  ink: { color: "#1f74d6", width: 1.5 },
  line: { color: "#d0342c", width: 1.5 },
  arrow: { color: "#d0342c", width: 1.5 },
  rect: { color: "#d0342c", width: 1.5 },
  ellipse: { color: "#d0342c", width: 1.5 },
  text: { color: "#1a1a19", size: 12, font: "sans" },
  tick: { color: "#1a1a19", size: 18 },
  cross: { color: "#1a1a19", size: 18 },
  dot: { color: "#1a1a19", size: 18 },
  note: { color: "#ffd933" },
};
const LOOKS = "promptly.pdf.looks";
const NO_FILES: Map<string, Blob> = new Map();

function savedLooks(): Record<string, Look> {
  try {
    return { ...START, ...(JSON.parse(localStorage.getItem(LOOKS) ?? "{}") as Record<string, Look>) };
  } catch {
    return START;
  }
}

const status = (e: unknown) => (e as { response?: { status?: number } }).response?.status;

export function PdfViewer({ fileId, filename, data, revision: firstRevision, canEdit, tools = true, copyFolderId, initialPage, onDirtyChange, onWorking, onChanged, onReload }: PdfViewerProps) {
  const qc = useQueryClient();
  const me = useAuthStore((s) => s.user?.username ?? "Me");
  const stage = useRef<HTMLDivElement | null>(null);

  // ---------------------------------------------------------------- the PDF
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [size, setSize] = useState(data.byteLength);
  const [revision, setRevision] = useState(firstRevision);
  const [password, setPassword] = useState<string | undefined>();
  const [locked, setLocked] = useState<"ask" | "wrong" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [links, setLinks] = useState<LinkService | null>(null);
  const bytes = useRef<ArrayBuffer>(data);
  const tasks = useRef<Map<string, LoadingTask>>(new Map());
  const [others, setOthers] = useState<Map<string, PDFDocumentProxy>>(new Map());
  const docs = useMemo(() => new Map([...(doc ? [["base", doc] as const] : []), ...others]), [doc, others]);
  const [formDirty, setFormDirty] = useState(false);

  const editable = tools && !!revision && !!doc;
  const at = useMemo<PdfAt | null>(() => (editable ? { fileId, revision: revision!, password } : null), [editable, fileId, revision, password]);

  // ---------------------------------------------------------------- what was done
  const [history, dispatch] = useReducer(historyReducer, null, () => startHistory({ pages: [] }));
  const now = useRef(history);
  now.current = history;
  const [start, setStart] = useState<EditState>(history.now);
  const pages = history.now.pages;
  const dirty = formDirty || history.now !== start;
  const act = useCallback((change: (s: EditState) => EditState, tag?: string) => dispatch({ type: "do", change, tag }), []);

  /** The pictures and PDFs that go along with the plan, and how to show them. */
  const [files, setFiles] = useState<Map<string, Blob>>(NO_FILES);
  const [pictures, setPictures] = useState<Map<string, string>>(new Map());
  const urls = useRef<string[]>([]);

  const [tool, setToolState] = useState<Tool>("select");
  const [looks, setLooks] = useState(savedLooks);
  const [lastOf, setLastOf] = useState<Record<string, Tool>>({});
  const [picked, setPicked] = useState<Picked | null>(null);
  const [placing, setPlacing] = useState<{ file: string; ratio: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [panel, setPanel] = useState<"" | "side" | "wide">("");
  const small = useIsMobile(640);
  const [dialog, setDialog] = useState<"" | "sign" | "history" | "shrink" | "password" | "split" | "files" | { black: "save" | "copy"; finish: Finish; name?: string }>("");
  const [finding, setFinding] = useState(false);
  const [page, setPage] = useState(0);
  const pictureInput = useRef<HTMLInputElement | null>(null);
  const pagesInput = useRef<HTMLInputElement | null>(null);
  const insertAt = useRef(0);
  const replacing = useRef<{ page: string; n: number } | null>(null);
  const signButton = useRef<HTMLButtonElement | null>(null);
  const [signOpen, setSignOpen] = useState(false);
  const signatures = useSignatures(editable);

  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);
  useEffect(() => onWorking?.(!!panel || tool !== "select" || dirty), [panel, tool, dirty, onWorking]);

  const show = useCallback(async (key: string, buffer: ArrayBuffer | Uint8Array, pass?: string) => {
    const task = await openPdf(buffer, { password: pass });
    try {
      const opened = await task.promise;
      void tasks.current.get(key)?.destroy();
      tasks.current.set(key, task);
      return opened;
    } catch (e) {
      void task.destroy();
      throw e;
    }
  }, []);

  const goTo = useRef<(i: number) => void>(() => {});
  /** Start over with ``buffer``: the file as it was opened, or as it was just saved. */
  const begin = useCallback(
    async (buffer: ArrayBuffer, pass?: string) => {
      const { viewer: V } = await loadPdfViewer();
      loadFonts();
      const next = await show("base", buffer, pass);
      bytes.current = buffer;
      // Typed as ``null`` in pdf.js's declarations; it's a callback slot.
      (next.annotationStorage as unknown as { onSetModified: (() => void) | null }).onSetModified = () => setFormDirty(true);
      const service = new V.PDFLinkService({ eventBus: new V.EventBus(), externalLinkTarget: V.LinkTarget.BLANK });
      const to = (n: number) => {
        const i = now.current.now.pages.findIndex((p) => p.from === "base" && p.index === n - 1);
        if (i >= 0) goTo.current(i);
      };
      service.setViewer({
        get currentPageNumber() {
          return 1;
        },
        set currentPageNumber(n: number) {
          to(n);
        },
        pagesRotation: 0,
        isInPresentationMode: false,
        pageLabelToPageNumber: () => null,
        scrollPageIntoView: ({ pageNumber }: { pageNumber: number }) => to(pageNumber),
        nextPage: () => {},
        previousPage: () => {},
      } as unknown as Parameters<typeof service.setViewer>[0]);
      service.setDocument(next, null);
      const had = now.current.now.pages;
      const fresh = startState(next.numPages);
      // The same places in the list stay on screen while the new pages are drawn.
      if (had.length === next.numPages) fresh.pages = fresh.pages.map((p, i) => ({ ...p, key: had[i].key }));
      setLinks(service);
      setDoc(next);
      setSize(buffer.byteLength);
      setStart(fresh);
      dispatch({ type: "reset", state: fresh });
      setFormDirty(false);
      setPicked(null);
      setToolState((t) => (t === "words" ? t : "select"));
      setFiles(NO_FILES);
      setOthers(new Map());
      for (const [k, t] of tasks.current) {
        if (k !== "base") {
          void t.destroy();
          tasks.current.delete(k);
        }
      }
    },
    [show],
  );

  const open = useCallback(
    async (pass?: string) => {
      try {
        await begin(data, pass);
        setPassword(pass);
        setLocked(null);
      } catch (e) {
        if ((e as Error).name === "PasswordException") setLocked(pass ? "wrong" : "ask");
        else setError("This PDF couldn't be opened. It may be damaged.");
      }
    },
    [begin, data],
  );
  useEffect(() => {
    // Not at once: in development React mounts everything twice.
    const t = window.setTimeout(() => void open(), 0);
    const [opened, made] = [tasks.current, urls.current];
    return () => {
      window.clearTimeout(t);
      for (const t of opened.values()) void t.destroy();
      opened.clear();
      for (const u of made) URL.revokeObjectURL(u);
    };
    // Once per file; other bytes mount it anew.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const heldPage = picked?.what === "words" ? picked.page : null;
  const faces = useFaces(pages, docs, at, files, heldPage, (e) => toast.error(apiErrorMessage(e, "That change couldn't be drawn. Undo it, or try it another way.")));

  // ---------------------------------------------------------------- size and place on screen
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const [zoom, setZoom] = useState<number | null>(null);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setRoom({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const wide = useMemo(() => {
    const all = pages.map((p) => faces.get(p.key)?.view.w ?? 595).sort((a, b) => a - b);
    return all[Math.floor(all.length / 2)] ?? 595;
  }, [pages, faces]);
  const fit = Math.max(0.2, Math.min(1.75, (room.w - (room.w < 700 ? 16 : 64)) / wide));
  const scale = zoom ?? fit;
  const scaleNow = useRef(scale);
  scaleNow.current = scale;

  const sheets = () => [...(stage.current?.querySelectorAll<HTMLElement>(".pdf-sheet") ?? [])];
  /** What is under a point of the stage, to keep it there when the size changes. */
  const spot = useRef<{ i: number; fx: number; fy: number; x: number; y: number } | null>(null);
  const take = useCallback((x: number, y: number) => {
    const el = stage.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const all = sheets();
    let i = all.findIndex((s) => s.getBoundingClientRect().bottom - box.top > y);
    if (i < 0) i = all.length - 1;
    if (i < 0) return;
    const r = all[i].getBoundingClientRect();
    spot.current = { i, fx: (box.left + x - r.left) / r.width, fy: (box.top + y - r.top) / r.height, x, y };
  }, []);
  useLayoutEffect(() => {
    const [el, s] = [stage.current, spot.current];
    const sheet = s && sheets()[s.i];
    if (!el || !s || !sheet) return;
    const box = el.getBoundingClientRect();
    const r = sheet.getBoundingClientRect();
    el.scrollTop += r.top + s.fy * r.height - box.top - s.y;
    el.scrollLeft += r.left + s.fx * r.width - box.left - s.x;
  }, [scale]);
  const zoomBy = useCallback((k: number, x?: number, y?: number) => {
    const el = stage.current;
    if (!el) return;
    take(x ?? el.clientWidth / 2, y ?? el.clientHeight / 3);
    setZoom(Math.min(6 * DPI, Math.max(0.15, scaleNow.current * k)));
  }, [take]);

  const frame = useRef(0);
  const onScroll = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const el = stage.current;
      if (!el) return;
      take(el.clientWidth / 2, Math.min(el.clientHeight / 3, 260));
      if (spot.current) setPage(spot.current.i);
    });
  };
  goTo.current = (i: number) => {
    const [el, sheet] = [stage.current, sheets()[i]];
    if (!el || !sheet) return;
    const [r, s] = [el.getBoundingClientRect(), sheet.getBoundingClientRect()];
    // Beside wider pages, the middle of this one comes to the middle; one that is too wide starts at its left.
    const left = s.width > r.width ? s.left - r.left - 12 : (s.left + s.right - r.left - r.right) / 2;
    el.scrollTo({ top: el.scrollTop + s.top - r.top - (room.w < 700 ? 60 : 72), left: el.scrollLeft + left });
  };
  const wentTo = useRef(false);
  const ready = !!doc && pages.length > 0 && room.w > 0;
  useEffect(() => {
    if (!ready || wentTo.current) return;
    wentTo.current = true;
    // A chat citation's page (WP-5.2).
    if (initialPage && initialPage > 1) goTo.current(Math.min(initialPage, pages.length) - 1);
  }, [ready, initialPage, pages.length]);

  // Ctrl and the wheel, or two fingers.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const at = (x: number, y: number) => {
      const r = el.getBoundingClientRect();
      return [x - r.left, y - r.top] as const;
    };
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomBy(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.006), ...at(e.clientX, e.clientY));
    };
    let last: { d: number; x: number; y: number } | null = null;
    const read = (e: TouchEvent) => {
      const [a, b] = [e.touches[0], e.touches[1]];
      return { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
    };
    const touch = (e: TouchEvent) => {
      if (e.touches.length !== 2) {
        last = null;
        return;
      }
      if (e.cancelable) e.preventDefault();
      const p = read(e);
      if (last) {
        el.scrollTop += last.y - p.y;
        el.scrollLeft += last.x - p.x;
        if (Math.abs(p.d / last.d - 1) > 0.015) zoomBy(p.d / last.d, ...at(p.x, p.y));
        else p.d = last.d;
      }
      last = p;
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("touchstart", touch, { passive: false });
    el.addEventListener("touchmove", touch, { passive: false });
    el.addEventListener("touchend", touch);
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("touchstart", touch);
      el.removeEventListener("touchmove", touch);
      el.removeEventListener("touchend", touch);
    };
  }, [zoomBy]);

  // ---------------------------------------------------------------- text on the pages
  const maps = useRef<Map<string, TextMap>>(new Map());
  const [drawn, setDrawn] = useState(0);
  const onText = useCallback((key: string, map: TextMap | null) => {
    if (map) maps.current.set(key, map);
    else maps.current.delete(key);
    setDrawn((n) => n + 1);
  }, []);
  const find = useFind(finding, pages, faces, maps, drawn, (key, range) => {
    const el = stage.current;
    const r = range?.getBoundingClientRect();
    if (el && r && r.height) el.scrollBy({ top: r.top - el.getBoundingClientRect().top - room.h / 3 });
    else goTo.current(now.current.now.pages.findIndex((p) => p.key === key));
  });

  /** The selected words as rectangles, page by page. */
  const selected = useCallback((): { key: string; boxes: Box[]; rects: DOMRect[] }[] => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount || !stage.current?.contains(sel.anchorNode)) return [];
    const range = sel.getRangeAt(0);
    const out: { key: string; boxes: Box[]; rects: DOMRect[] }[] = [];
    for (const [key, map] of maps.current) {
      const face = facesNow.current.get(key);
      const sheet = map.divs[0]?.closest(".pdf-sheet")?.getBoundingClientRect();
      if (!face || !sheet) continue;
      const rects: DOMRect[] = [];
      for (const div of map.divs) {
        const text = div.firstChild;
        if (!text || !range.intersectsNode(text)) continue;
        const r = document.createRange();
        r.selectNodeContents(text);
        if (text === range.startContainer) r.setStart(text, range.startOffset);
        if (text === range.endContainer) r.setEnd(text, range.endOffset);
        if (!r.collapsed) rects.push(...r.getClientRects());
      }
      const k = sheet.width / face.view.w;
      const seen = joinRects(rects.map((r): Box => [(r.left - sheet.left) / k, (r.top - sheet.top) / k, (r.right - sheet.left) / k, (r.bottom - sheet.top) / k]));
      if (seen.length) out.push({ key, rects, boxes: seen.map((b) => mapBox(face.view.back, b).map((v) => +v.toFixed(2)) as Box) });
    }
    return out;
  }, []);
  const facesNow = useRef(faces);
  facesNow.current = faces;

  const markSelected = (type: "highlight" | "underline" | "strike" | "redact") => {
    const found = selected();
    if (!found.length) return false;
    act((s) =>
      found.reduce((state, { key, boxes }) => {
        const marks: Mark[] = type === "redact" ? boxes.map((box) => ({ id: newId(), type, box })) : [{ id: newId(), type, ...clean(looks[type]), quads: boxes }];
        return marks.reduce((st, m) => addMark(key, m)(st), state);
      }, s),
    );
    window.getSelection()?.removeAllRanges();
    return true;
  };

  const [selBar, setSelBar] = useState<{ x: number; y: number; below: boolean } | null>(null);
  useEffect(() => {
    if (tool !== "select" || !ready) {
      setSelBar(null);
      return;
    }
    let wait = 0;
    let pressed = false;
    const look = () => {
      window.clearTimeout(wait);
      wait = window.setTimeout(() => {
        const el = stage.current?.parentElement;
        const rects = pressed ? [] : selected().flatMap((s) => s.rects);
        if (!el || !rects.length) return setSelBar(null);
        const box = el.getBoundingClientRect();
        const [top, bottom] = [Math.min(...rects.map((r) => r.top)) - box.top, Math.max(...rects.map((r) => r.bottom)) - box.top];
        const middle = (Math.min(...rects.map((r) => r.left)) + Math.max(...rects.map((r) => r.right))) / 2 - box.left;
        const below = matchMedia("(pointer: coarse)").matches || top < 110;
        const y = below ? bottom + 10 : top - 10;
        if (y < 0 || y > box.height) return setSelBar(null);
        setSelBar({ x: Math.min(box.width - 110, Math.max(110, middle)), y, below });
      }, 60);
    };
    const down = () => {
      pressed = true;
    };
    const up = () => {
      pressed = false;
      look();
    };
    const el = stage.current;
    document.addEventListener("selectionchange", look);
    window.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    el?.addEventListener("scroll", look);
    return () => {
      window.clearTimeout(wait);
      document.removeEventListener("selectionchange", look);
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      el?.removeEventListener("scroll", look);
    };
  }, [tool, ready, selected]);

  // ---------------------------------------------------------------- choosing and changing
  const wordsKey = useCallback((index: number) => ["pdf-words", fileId, revision, !!password, index] as const, [fileId, revision, password]);
  const infoOf = (p: PageState | undefined) => (p?.from === "base" ? (qc.getQueryData<PageWords>(wordsKey(p.index)) ?? null) : null);

  const pickedNow = useRef(picked);
  pickedNow.current = picked;
  const pick = useCallback((next: Picked | null) => {
    const was = pickedNow.current;
    const state = now.current;
    dispatch({ type: "settle" });
    if (was?.what === "mark" && !(next?.what === "mark" && next.id === was.id)) {
      // Text or a note without words was never there.
      const mark = state.now.pages.find((p) => p.key === was.page)?.marks.find((m) => m.id === was.id);
      if (mark && (mark.type === "text" || mark.type === "note") && !(mark.text ?? (mark.lines ?? []).join("")).trim() && !mark.replies?.length) {
        const before = state.past[state.past.length - 1];
        if (before && !before.pages.some((p) => p.marks.some((m) => m.id === mark.id))) dispatch({ type: "cancel" });
        else dispatch({ type: "do", change: removeMark(was.page, mark) });
      }
    }
    if (was?.what === "words" && !(next?.what === "words" && next.n === was.n && next.page === was.page)) {
      const change = state.now.pages.find((p) => p.key === was.page)?.words[was.n];
      if (change && !change.delete && change.text !== undefined && !change.text.trim()) dispatch({ type: "do", change: changeWords(was.page, was.n, { delete: true }), tag: `words-${was.n}` });
    }
    setPicked(next);
    pickedNow.current = next;
  }, []);

  const choose = useCallback(
    (t: Tool) => {
      pick(null);
      setToolState(t);
      window.getSelection()?.removeAllRanges();
      const group = GROUPS.find((g) => g.tools.some(([k]) => k === t));
      if (group) setLastOf((had) => ({ ...had, [group.key]: t }));
    },
    [pick],
  );

  const add = (key: string, mark: Mark, typing?: boolean) => {
    let m = mark;
    if (m.type === "note") m = { ...m, author: me, when: new Date().toISOString() };
    if (m.type === "field") {
      const names = new Set(now.current.now.pages.flatMap((p) => p.marks.map((x) => x.name)));
      let n = 1;
      while (names.has(`Field ${n}`)) n++;
      m = { ...m, name: `Field ${n}`, ...(m.kind === "choice" ? { options: ["First choice", "Second choice"] } : {}) };
    }
    act(addMark(key, m), typing ? `${m.type}-${m.id}` : undefined);
    if (typing) setPicked({ page: key, what: "mark", id: m.id, typing: true });
    if (["rect", "ellipse", "line", "arrow", "picture", "signature", "note", "field"].includes(m.type)) {
      setToolState("select");
      setPicked({ page: key, what: "mark", id: m.id });
      if (m.type === "picture" || m.type === "signature") setPlacing(null);
    }
  };

  const editWords = (key: string, n: number, change: WordChange | null, tag?: string) => {
    const p = now.current.now.pages.find((x) => x.key === key);
    const block = infoOf(p)?.blocks.find((b) => b.n === n);
    if (!p || !block) return;
    if (!change) return act(changeWords(key, n, null));
    const next: WordChange = { ...p.words[n], ...change };
    // Back to how it was is no change.
    const was = wordsNow(block, undefined);
    for (const k of ["text", "size", "color", "bold", "italic", "font", "align"] as const) if (next[k] === was[k]) delete next[k];
    if (!next.dx) delete next.dx;
    if (!next.dy) delete next.dy;
    act(
      onPage(key, (q) => {
        const words = { ...q.words };
        if (Object.keys(next).length) words[n] = next;
        else delete words[n];
        return { ...q, words };
      }),
      tag,
    );
  };

  const target = picked ? pages.find((p) => p.key === picked.page) : undefined;
  const targetMark = picked?.what === "mark" && target ? marksOf(target, infoOf(target)).find((m) => m.id === picked.id) : undefined;
  const targetBlock = picked?.what === "words" ? infoOf(target)?.blocks.find((b) => b.n === picked.n) : undefined;
  useEffect(() => {
    // It was undone, or its page went.
    if (picked && (!target || (picked.what === "mark" && !targetMark))) setPicked(null);
  }, [picked, target, targetMark]);

  const removePicked = () => {
    if (!picked || !target) return;
    if (targetMark) act(removeMark(target.key, targetMark));
    else if (picked.what === "words") act(changeWords(target.key, picked.n, { delete: true }));
    else if (picked.what === "picture") act(changePicture(target.key, picked.n, { delete: true }));
    setPicked(null);
  };
  const copyPicked = () => {
    if (!targetMark || !target) return;
    const face = faces.get(target.key);
    const [dx, dy] = face ? [face.view.back[0] * 14 + face.view.back[2] * 14, face.view.back[1] * 14 + face.view.back[3] * 14] : [14, -14];
    const { annot: _annot, ...rest } = targetMark;
    const m = { ...rest, id: newId(), ...moved(targetMark, dx, dy) };
    act(addMark(target.key, m));
    setPicked({ page: target.key, what: "mark", id: m.id });
  };

  const keepLook = (t: Tool, change: Look) =>
    setLooks((had) => {
      const next = { ...had, [t]: { ...had[t], ...change } };
      try {
        localStorage.setItem(LOOKS, JSON.stringify(next));
      } catch {
        /* private window */
      }
      return next;
    });

  // ---------------------------------------------------------------- pictures, signatures, pages to add
  const keepPicture = async (blob: Blob, key = newId("f")) => {
    const made = await tidyPicture(blob);
    const url = URL.createObjectURL(made.blob);
    urls.current.push(url);
    setFiles((had) => new Map(had).set(key, made.blob));
    setPictures((had) => new Map(had).set(key, url));
    return { file: key, ratio: made.w / made.h, w: made.w, h: made.h };
  };
  const badPicture = () => toast.error("That picture couldn't be read.");

  const placePicture = async (file: File) => {
    try {
      const made = await keepPicture(file);
      const change = replacing.current;
      replacing.current = null;
      if (change) {
        const p = now.current.now.pages.find((x) => x.key === change.page);
        const box = p?.pictures[change.n]?.box ?? infoOf(p)?.pictures.find((x) => x.n === change.n)?.box;
        if (!box) return;
        // As wide or as high as the one before, without squeezing it.
        const [w, h] = [box[2] - box[0], box[3] - box[1]];
        const k = Math.min(w / made.ratio, h) / h;
        const [nw, nh] = made.ratio > w / h ? [w, w / made.ratio] : [h * made.ratio * k, h * k];
        const [cx, cy] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
        act(changePicture(change.page, change.n, { file: made.file, box: [cx - nw / 2, cy - nh / 2, cx + nw / 2, cy + nh / 2] }));
        return;
      }
      setPlacing(made);
      choose("picture");
    } catch {
      badPicture();
    }
  };
  const placeSignature = async (s: Signature) => {
    setSignOpen(false);
    setDialog("");
    try {
      const made = await keepPicture(await (await fetch(s.picture)).blob(), `sig-${s.id}`);
      setPlacing(made);
      choose("signature");
    } catch {
      badPicture();
    }
  };

  const addSources = async (sources: { name: string; key?: string; read: () => Promise<Blob> }[]) => {
    setBusy("Adding pages…");
    const made: PageState[] = [];
    try {
      for (const { name, key: given, read } of sources) {
        try {
          const blob = await read();
          const head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer());
          if (new TextDecoder("latin1").decode(head).includes("%PDF-")) {
            const key = given ?? newId("d");
            const opened = tasks.current.has(key) ? docs.get(key)! : await show(key, await blob.arrayBuffer());
            if (!given) setFiles((had) => new Map(had).set(key, blob));
            setOthers((had) => new Map(had).set(key, opened));
            for (let i = 0; i < opened.numPages; i++) made.push(newPage(key, i));
          } else {
            const pic = await keepPicture(blob);
            const long = 842 / Math.max(pic.w, pic.h);
            const page: [number, number] = [+(pic.w * long).toFixed(2), +(pic.h * long).toFixed(2)];
            made.push(newPage("blank", 0, { size: page, marks: [{ id: newId(), type: "picture", file: pic.file, box: [0, 0, ...page], turn: 0 }] }));
          }
        } catch (e) {
          toast.error((e as Error).name === "PasswordException" ? `“${name}” has a password, so its pages can't be added.` : `“${name}” isn't a PDF or a picture that can be read.`);
        }
      }
      if (made.length) act(insertPages(made, insertAt.current));
    } finally {
      setBusy(null);
    }
  };

  const keep = (keys: string[]) => pages.filter((p) => keys.includes(p.key));
  const ops: PageOps = {
    move: (keys, to) => {
      pick(null);
      act(movePages(keys, to));
    },
    turn: (keys) => act(turnPages(keys, 90)),
    copy: (keys) => act(insertPages(keep(keys).map(copyPage), Math.max(...keys.map((k) => pages.findIndex((p) => p.key === k))) + 1)),
    remove: (keys) => act(removePages(keys)),
    extract: (keys) => void saveCopy({}, `${base} (${describePages(keys.map((k) => pages.findIndex((p) => p.key === k)))})`, keep(keys)),
    addFiles: (i) => {
      insertAt.current = i;
      pagesInput.current?.click();
    },
    addFromPromptly: (i) => {
      insertAt.current = i;
      setDialog("files");
    },
    addBlank: (i) => {
      const near = faces.get(pages[Math.max(0, i - 1)]?.key)?.view;
      act(insertPages([newPage("blank", 0, { size: near ? [near.w, near.h] : [595.28, 841.89] })], i));
    },
  };

  // ---------------------------------------------------------------- saving
  const base = filename.replace(/\.pdf$/i, "") || "Document";
  const failed = (e: unknown, words: string) => toast.error(apiErrorMessage(e, words));

  /** The files a plan needs, and the PDF with its filled-in fields. */
  const along = async (of: PageState[]) => {
    const wanted = filesOf(of);
    for (const p of of) wanted.add(p.from);
    const out = new Map([...files].filter(([k]) => wanted.has(k)));
    if (formDirty && doc) out.set("base", new Blob([(await doc.saveDocument()) as BlobPart], { type: "application/pdf" }));
    return out;
  };
  const kept = (finish: Finish): Finish => (finish.password === undefined && password ? { ...finish, password } : finish);

  const settle = () => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    pick(null);
    // What was typed last is in the state after the next render.
    return new Promise((r) => window.setTimeout(r, 0));
  };

  const saveCopy = async (finish: Finish = {}, name = `${base} (copy)`, of?: PageState[], sure = false): Promise<void> => {
    if (!doc || busy) return;
    await settle();
    const list = of ?? now.current.now.pages;
    if (!sure && !of && hasBlack(list)) return setDialog({ black: "copy", finish, name });
    setBusy("Saving a copy…");
    try {
      let made: { filename: string | null };
      if (at) made = await pdfApi.build(at, "copy", toPlan(list, kept(finish)), await along(list), { name, folderId: copyFolderId });
      else {
        const out = formDirty ? await doc.saveDocument() : new Uint8Array(bytes.current);
        made = await filesApi.upload("mine", new File([out as BlobPart], `${base.replace(/\.\w{2,5}$/, "")}.pdf`, { type: "application/pdf" }), copyFolderId);
      }
      toast.success(`Saved “${made.filename}” to your files.`);
      onChanged?.();
    } catch (e) {
      failed(e, "Couldn't save a copy.");
    } finally {
      setBusy(null);
    }
  };

  const save = async (finish: Finish = {}, sure = false): Promise<void> => {
    if (!at || busy) return;
    if (!canEdit) return saveCopy(finish);
    await settle();
    const list = now.current.now.pages;
    if (!sure && hasBlack(list)) return setDialog({ black: "save", finish });
    setBusy("Saving…");
    try {
      const saved = await pdfApi.build(at, "save", toPlan(list, kept(finish)), await along(list));
      const next = await pdfApi.load(fileId);
      const pass = finish.password === null ? undefined : password;
      setRevision(next.revision ?? saved.revision);
      setPassword(pass);
      await begin(next.data, pass);
      toast.success("Saved. The version before is in the version history.");
      void qc.invalidateQueries({ queryKey: ["file-versions", fileId] });
      onChanged?.();
    } catch (e) {
      if (status(e) === 409) {
        setBusy(null);
        const ok = await confirm({
          title: "Someone else saved this PDF",
          message: "It changed after you opened it, so your changes no longer fit it. Reload it to go on? Your unsaved changes are lost.",
          confirmLabel: "Reload",
          danger: true,
        });
        if (ok) onReload?.();
        return;
      }
      failed(e, "Couldn't save the PDF.");
    } finally {
      setBusy(null);
    }
  };

  const split = async (parts: number[][]) => {
    if (!at || busy) return;
    setDialog("");
    await settle();
    const list = now.current.now.pages;
    let done = 0;
    try {
      for (const part of parts) {
        setBusy(`Making PDF ${done + 1} of ${parts.length}…`);
        const some = part.map((i) => list[i]);
        await pdfApi.build(at, "copy", toPlan(some, kept({})), await along(some), { name: `${base} (${describePages(part)})`, folderId: copyFolderId });
        done++;
      }
      toast.success(`Saved ${done} PDFs to your files.`);
    } catch (e) {
      failed(e, done ? `Only ${done} of ${parts.length} PDFs were saved.` : "Couldn't split the PDF.");
    } finally {
      setBusy(null);
      if (done) onChanged?.();
    }
  };

  const reading = useRef(false);
  const readScans = async () => {
    if (!at || busy) return;
    reading.current = true;
    const list = pages.filter((p) => p.from === "base" && !p.read);
    const read = new Map<string, { text: string; box: number[] }[]>();
    try {
      let n = 0;
      for (const p of list) {
        if (!reading.current) break;
        setBusy(`Looking at page ${++n} of ${list.length}…`);
        const info = await qc.fetchQuery({ queryKey: wordsKey(p.index), queryFn: () => pdfApi.words(at, p.index), staleTime: Infinity });
        if (!info.scan) continue;
        setBusy(`Reading page ${n} of ${list.length}…`);
        for (let tries = 0; ; tries++) {
          try {
            read.set(p.key, await pdfApi.read(at, p.index));
            break;
          } catch (e) {
            const why = apiErrorMessage(e, "");
            if (status(e) !== 503 || !/^Getting/.test(why) || tries > 60 || !reading.current) throw e;
            setBusy("Getting the text reader ready…");
            await new Promise((r) => window.setTimeout(r, 5000));
          }
        }
      }
    } catch (e) {
      failed(e, "The text reader didn't answer.");
    } finally {
      setBusy(null);
      reading.current = false;
    }
    const some = [...read].filter(([, lines]) => lines.length);
    if (some.length) {
      act((s) => some.reduce((st, [key, lines]) => onPage(key, (p) => ({ ...p, read: lines }))(st), s));
      toast.success(`Found the words on ${some.length === 1 ? "one page" : `${some.length} pages`}. Save the PDF to search and copy them.`);
    } else if (read.size) toast.info("There are no words on the scanned pages.");
    else toast.info("Nothing to read: every page's words can be searched already.");
  };
  useEffect(() => () => void (reading.current = false), []);

  // ---------------------------------------------------------------- keys
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (!ready || anyLayer() || dialog === "history") return;
    const t = e.target as HTMLElement;
    const own = !!t.closest?.("[data-pdf-viewer]") || t === document.body;
    if (!own) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable;
    const ours = !!t.closest?.("[data-typing]");
    const stop = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (k === "f") {
        stop();
        setFinding(true);
        window.setTimeout(() => document.getElementById(`pdf-find-${fileId}`)?.focus(), 0);
      } else if (k === "s") {
        stop();
        if (dirty) void save();
      } else if ((k === "z" || k === "y") && (!typing || ours)) {
        stop();
        dispatch({ type: k === "y" || e.shiftKey ? "redo" : "undo" });
      } else if (k === "d" && targetMark && targetMark.type !== "other") {
        stop();
        copyPicked();
      } else if (k === "=" || k === "+" || k === "-" || k === "0") {
        stop();
        if (k === "0") setZoom(null);
        else zoomBy(k === "-" ? 1 / 1.2 : 1.2);
      }
      return;
    }
    if (e.key === "Escape") {
      if (typing && !ours) return;
      if (picked) {
        stop();
        t.blur?.();
        pick(null);
      } else if (tool !== "select") {
        stop();
        choose("select");
      } else if (finding) {
        stop();
        setFinding(false);
      } else if (panel === "wide" || (panel && small)) {
        stop();
        setPanel(small ? "" : "side");
      }
      return;
    }
    if (typing || !picked || !target) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      stop();
      removePicked();
    } else if (e.key.startsWith("Arrow") && targetMark && targetMark.type !== "other" && !targetMark.quads) {
      stop();
      const by = e.shiftKey ? 10 : 1;
      const back = faces.get(target.key)!.view.back;
      const [u, v] = e.key === "ArrowLeft" ? [-by, 0] : e.key === "ArrowRight" ? [by, 0] : e.key === "ArrowUp" ? [0, -by] : [0, by];
      act(changeMark(target.key, targetMark, moved(targetMark, back[0] * u + back[2] * v, back[1] * u + back[3] * v)), `move-${targetMark.id}`);
    }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, []);

  // ---------------------------------------------------------------- the bars
  const group = GROUPS.find((g) => g.tools.some(([k]) => k === tool));
  const kinds = group && group.tools.length > 1 ? group.tools : tool.startsWith("field-") ? FIELDS : null;
  const scan = tool === "words" && !!infoOf(pages[page])?.scan && !pages[page].read;

  let bar: React.ReactNode = null;
  if (editable && targetMark && target && targetMark.type !== "note") {
    const change = (c: Look) => {
      if (targetMark.type in looks) keepLook(targetMark.type as Tool, c);
      const { size: s, ...rest } = c;
      if (s && targetMark.box && targetMark.type !== "text") {
        const [x0, y0, x1, y1] = targetMark.box;
        act(changeMark(target.key, targetMark, { box: [(x0 + x1 - s) / 2, (y0 + y1 - s) / 2, (x0 + x1 + s) / 2, (y0 + y1 + s) / 2] }), `look-${targetMark.id}`);
        return;
      }
      act(changeMark(target.key, targetMark, targetMark.type === "text" ? fitText(targetMark, c as Partial<Mark>) : (rest as Partial<Mark>)), `look-${targetMark.id}`);
    };
    const looked: Look = { ...START[targetMark.type], ...(targetMark as Look), ...(targetMark.box && targetMark.type !== "text" ? { size: Math.min(targetMark.box[2] - targetMark.box[0], targetMark.box[3] - targetMark.box[1]) } : {}) };
    bar = (
      <>
        {targetMark.type === "field" && <FieldBar mark={targetMark} onChange={(c) => act(changeMark(target.key, targetMark, c), `field-${targetMark.id}`)} />}
        <LookBar parts={partsOf(targetMark.type)} look={looked} onChange={change} />
        {targetMark.type !== "field" && partsOf(targetMark.type).length > 0 && <Divide />}
        <EndButtons what={labelOf(targetMark.type).toLowerCase()} onCopy={targetMark.type === "other" ? undefined : copyPicked} onDelete={removePicked} />
      </>
    );
  } else if (editable && picked?.what === "words" && targetBlock && target) {
    const change = target.words[picked.n];
    bar = (
      <>
        {targetBlock.locked ? (
          <span className="pdf-hint">These letters can't be read, so they can only be moved or deleted</span>
        ) : (
          <LookBar parts={partsOf("words")} look={wordsNow(targetBlock, change)} onChange={(c) => editWords(target.key, picked.n, c as WordChange, `look-${picked.n}`)} />
        )}
        <Divide />
        {change && <BarButton label="Back to how it was" icon={RotateCcw} onClick={() => editWords(target.key, picked.n, null)} />}
        <EndButtons what="these words" onDelete={removePicked} />
      </>
    );
  } else if (editable && picked?.what === "picture" && target) {
    bar = (
      <>
        <button type="button" className="pdf-button px-2 text-[13px]" onClick={() => { replacing.current = { page: target.key, n: picked.n }; pictureInput.current?.click(); }}>
          <ImagePlus className="h-[18px] w-[18px]" /> Replace
        </button>
        <EndButtons what="picture" onDelete={removePicked} />
      </>
    );
  } else if (editable && tool !== "select") {
    const parts = tool in START ? partsOf(tool as Mark["type"]) : [];
    bar = (
      <>
        {kinds?.map(([k, label, I]) => <BarButton key={k} label={label} icon={I} on={tool === k} onClick={() => choose(k)} />)}
        {kinds && parts.length > 0 && <Divide />}
        <LookBar parts={parts} look={looks[tool] ?? {}} onChange={(c) => keepLook(tool, c)} />
        {scan ? (
          <span className="pdf-hint">
            This page is a scan. <button type="button" className="font-medium underline decoration-[var(--border-strong)] underline-offset-2 underline-offset-2" onClick={() => void readScans()}>Make its words searchable</button>
          </span>
        ) : (
          HINTS[tool] && <span className="pdf-hint">{tool === "words" && pages[page] && pages[page].from !== "base" ? "Save first, then the words on this added page can be changed" : HINTS[tool]}</span>
        )}
      </>
    );
  }

  const name = `${dirty ? "Unsaved changes. " : ""}Save`;
  const taking = tool !== "select" && tool !== "words";

  return (
    <div
      data-pdf-viewer
      data-tool={tool}
      className="pdf-editor"
      onDragOver={(e) => editable && e.dataTransfer.types.includes("Files") && e.preventDefault()}
      onDrop={(e) => {
        const dropped = [...e.dataTransfer.files];
        if (!editable || !dropped.length) return;
        e.preventDefault();
        insertAt.current = pages.length ? page + 1 : 0;
        void addSources(dropped.map((f) => ({ name: f.name, read: async () => f })));
      }}
    >
      {panel && ready && (
        <PagesPanel pages={pages} faces={faces} pictures={pictures} current={page} wide={small || panel === "wide"} editable={editable} onWide={(w) => setPanel(w ? "wide" : "side")} onDone={small ? () => setPanel("") : undefined} onGo={(i) => goTo.current(i)} ops={ops} />
      )}
      <div className="pdf-room">
        <div
          ref={stage}
          className={cn("pdf-stage promptly-scroll", tool === "words" && "is-words")}
          tabIndex={0}
          aria-label={filename}
          onScroll={onScroll}
          onPointerDown={(e) => {
            const t = e.target as HTMLElement;
            if (picked && !t.closest("[data-typing],[data-words]")) pick(null);
          }}
          onPointerUp={() => {
            if (tool === "highlight" || tool === "underline" || tool === "strike") window.setTimeout(() => markSelected(tool), 0);
          }}
        >
          <div className="pdfViewer">
            {pages.map((p, i) => {
              const face = faces.get(p.key);
              return (
                face && (
                  <Sheet
                    key={p.key}
                    page={p}
                    face={face}
                    typing={heldPage === p.key}
                    number={i + 1}
                    scale={scale}
                    doc={p.from === "base" ? doc : null}
                    links={links}
                    target={initialPage === i + 1 && !dirty}
                    onText={onText}
                    at={at}
                    wordsKey={wordsKey}
                    overlay={
                      editable
                        ? (info, wordless, ground) => (
                            <>
                              <Overlay
                                page={p}
                                view={face.view}
                                scale={scale}
                                tool={tool}
                                look={clean(looks[tool])}
                                info={info}
                                boxes={face.boxes}
                                shownWords={face.words}
                                picked={picked}
                                pictures={pictures}
                                placing={placing}
                                wordless={wordless}
                                ground={ground}
                                onPick={pick}
                                onAdd={(m, typing) => add(p.key, m, typing)}
                                onChange={(m, c, tag) => act(changeMark(p.key, m, c), tag)}
                                onWords={(n, c, tag) => editWords(p.key, n, c, tag)}
                                onPicture={(n, c) => act(changePicture(p.key, n, c))}
                                onSettle={() => dispatch({ type: "settle" })}
                              />
                              {target?.key === p.key && targetMark?.type === "note" && (
                                <NoteCard
                                  key={targetMark.id}
                                  note={targetMark}
                                  me={me}
                                  readOnly={false}
                                  style={noteAt(targetMark, face, scale)}
                                  onChange={(c, tag) => act(changeMark(p.key, targetMark, c), tag)}
                                  onDelete={removePicked}
                                  onSettle={() => dispatch({ type: "settle" })}
                                />
                              )}
                            </>
                          )
                        : null
                    }
                  />
                )
              );
            })}
          </div>
        </div>

        {error && <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-red-300">{error}</div>}
        {locked && <div className="absolute inset-0 flex p-6"><Unlock wrong={locked === "wrong"} onTry={(p) => void open(p)} /></div>}
        {!doc && !error && !locked && <div className="absolute inset-0 flex items-center justify-center text-white/60"><Loader2 className="h-6 w-6 animate-spin" /></div>}

        {ready && editable && (
          <div className="pdf-tools" data-pdf-bar="">
            <div role="toolbar" aria-label="PDF tools" className="pdf-pill">
              <BarButton label="Pages" icon={PanelLeft} on={!!panel} onClick={() => setPanel(panel ? "" : "side")} />
              <Divide />
              <BarButton label="Select" icon={MousePointer2} on={tool === "select"} shortcut="Esc" onClick={() => choose("select")} />
              <BarButton label="Change words and pictures" icon={SquarePen} on={tool === "words"} className="pdf-edit" onClick={() => choose(tool === "words" ? "select" : "words")}>
                <span>Edit</span>
              </BarButton>
              <Divide />
              {GROUPS.map((g) => (
                <BarButton key={g.key} label={g.label} icon={g.icon} on={group === g} onClick={() => choose(group === g ? "select" : (lastOf[g.key] ?? g.tools[0][0]))} />
              ))}
              <span ref={(el) => void (signButton.current = el?.querySelector("button") ?? null)} className="flex">
                <BarButton label="Sign" icon={SignIcon} on={tool === "signature" || signOpen} onClick={() => {
                  if (tool === "signature") return choose("select");
                  if (signatures.data?.length) setSignOpen((o) => !o);
                  else setDialog("sign");
                }} />
              </span>
              <BarButton label="Note" icon={StickyNote} on={tool === "note"} onClick={() => choose(tool === "note" ? "select" : "note")} />
              <MenuButton
                label="More tools"
                className={cn("pdf-button", (tool === "redact" || tool === "picture" || tool.startsWith("field-")) && "is-on")}
                items={[
                  { label: "Add a picture…", icon: ImagePlus, onSelect: () => { replacing.current = null; pictureInput.current?.click(); } },
                  { label: "Black out", icon: EyeOff, onSelect: () => { if (!markSelected("redact")) choose("redact"); } },
                  { label: "Fields to fill in", icon: FormInput, onSelect: () => choose("field-text") },
                ]}
              >
                <Plus className="h-[18px] w-[18px]" aria-hidden />
                <span className="sr-only">More tools</span>
              </MenuButton>
            </div>
            {bar && <div role="toolbar" aria-label="Options" className="pdf-pill pdf-options" key={picked ? `${picked.page}-${picked.what === "mark" ? picked.id : picked.n}` : (group?.key ?? tool)}>{bar}</div>}
          </div>
        )}

        {ready && (
          <div className="pdf-actions" data-pdf-bar="">
            <div role="toolbar" aria-label="File" className="pdf-pill">
              {busy && <span className="pdf-busy" role="status"><Loader2 className="h-3.5 w-3.5 animate-spin" /> <span>{busy}</span>{/^(Looking|Reading|Getting)/.test(busy) && <button type="button" className="underline" onClick={() => (reading.current = false)}>Stop</button>}</span>}
              {editable && !busy && (
                <>
                  <BarButton label="Undo" icon={Undo2} shortcut="Ctrl+Z" disabled={!history.past.length} onClick={() => { pick(null); dispatch({ type: "undo" }); }} />
                  <BarButton label="Redo" icon={Redo2} shortcut="Ctrl+Y" disabled={!history.future.length} onClick={() => dispatch({ type: "redo" })} />
                </>
              )}
              <MenuButton
                label="More"
                className="pdf-button"
                items={[
                  { label: at ? "Save a copy" : "Save as a PDF", icon: Copy, disabled: !!busy, onSelect: () => void saveCopy() },
                  editable && { label: "Split into several PDFs…", icon: Scissors, disabled: !!busy || pages.length < 2, onSelect: () => setDialog("split") },
                  editable && { label: "Make the file smaller…", icon: Shrink, disabled: !!busy, onSelect: () => setDialog("shrink") },
                  editable && { label: "Make scans searchable", icon: ScanText, disabled: !!busy, onSelect: () => void readScans() },
                  editable && { type: "divider" },
                  editable && { label: "A copy with a password…", icon: Lock, disabled: !!busy, onSelect: () => setDialog("password") },
                  editable && !!password && canEdit && { label: "Take the password off", icon: LockOpen, disabled: !!busy, onSelect: () => void save({ password: null }) },
                  editable && { label: "A copy with the marks fixed", icon: Layers, disabled: !!busy, onSelect: () => void saveCopy({ flatten: true }, `${base} (final)`) },
                  { type: "divider" },
                  { label: "Version history", icon: History, onSelect: () => setDialog("history") },
                ]}
              />
              {editable && (
                <button type="button" aria-label={canEdit ? name : "Save a copy"} className="pdf-save" disabled={!dirty || !!busy} onClick={() => void save()}>
                  {canEdit ? "Save" : "Save a copy"}
                </button>
              )}
            </div>
          </div>
        )}

        {ready && (
          <div className="pdf-place" data-pdf-bar="">
            <div role="toolbar" aria-label="Place in the PDF" className="pdf-pill">
              {finding ? (
                <form className="flex items-center" role="search" onSubmit={(e) => { e.preventDefault(); find.step(1); }}>
                  <Search className="ml-2 h-4 w-4 opacity-50" aria-hidden />
                  <input
                    id={`pdf-find-${fileId}`}
                    autoFocus
                    value={find.query}
                    onChange={(e) => find.setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setFinding(false);
                      } else if (e.key === "Enter" && e.shiftKey) {
                        e.preventDefault();
                        find.step(-1);
                      }
                    }}
                    placeholder="Find"
                    aria-label="Find in this PDF"
                    className="h-9 w-32 bg-transparent px-2 text-sm outline-none placeholder:text-[var(--text-muted)] sm:w-48"
                  />
                  <span className="min-w-14 text-center text-xs tabular-nums text-[var(--text-muted)]" aria-live="polite">
                    {find.query.trim() ? (find.count ? `${find.at + 1} of ${find.count}` : find.looking ? "…" : "None") : ""}
                  </span>
                  <BarButton label="Previous" icon={ChevronUp} side="top" disabled={!find.count} onClick={() => find.step(-1)} />
                  <BarButton label="Next" icon={ChevronDown} side="top" disabled={!find.count} onClick={() => find.step(1)} />
                  <BarButton label="Close search" icon={X} side="top" onClick={() => setFinding(false)} />
                </form>
              ) : (
                <>
                  {!editable && <BarButton label="Pages" icon={PanelLeft} side="top" on={!!panel} onClick={() => setPanel(panel ? "" : "side")} />}
                  <PageBox at={page} count={pages.length} onGo={(i) => goTo.current(i)} />
                  <Divide />
                  <span className="pdf-zoom">
                    <BarButton label="Zoom out" icon={Minus} side="top" onClick={() => zoomBy(1 / 1.2)} />
                    <BarButton label="Fit to the window" side="top" onClick={() => { const el = stage.current; if (el) take(el.clientWidth / 2, el.clientHeight / 3); setZoom(null); }}>
                      <span className="w-10 text-center text-xs tabular-nums">{Math.round((scale / DPI) * 100)}%</span>
                    </BarButton>
                    <BarButton label="Zoom in" icon={Plus} side="top" onClick={() => zoomBy(1.2)} />
                    <Divide />
                  </span>
                  <BarButton label="Search in the PDF" icon={Search} side="top" shortcut="Ctrl+F" onClick={() => setFinding(true)} />
                </>
              )}
            </div>
          </div>
        )}

        {selBar && !taking && (
          <div className="pdf-pill pdf-selection" data-pdf-bar="" role="toolbar" aria-label="Selected words" style={{ left: selBar.x, top: selBar.y, translate: `-50% ${selBar.below ? "0" : "-100%"}` }} onPointerDown={(e) => e.preventDefault()}>
            <BarButton label="Copy" icon={Copy} onClick={() => { void copyText(window.getSelection()?.toString() ?? ""); window.getSelection()?.removeAllRanges(); }} />
            {editable && (
              <>
                {GROUPS[0].tools.map(([k, label, I]) => <BarButton key={k} label={label} icon={I} onClick={() => markSelected(k as "highlight")} />)}
                <BarButton label="Black out" icon={EyeOff} onClick={() => markSelected("redact")} />
              </>
            )}
          </div>
        )}
      </div>

      <input ref={pictureInput} type="file" accept="image/*" className="hidden" aria-label="Picture to add" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void placePicture(f); }} />
      <input ref={pagesInput} type="file" accept="application/pdf,.pdf,image/*" multiple className="hidden" aria-label="Pages to add" onChange={(e) => { const all = [...(e.target.files ?? [])]; e.target.value = ""; if (all.length) void addSources(all.map((f) => ({ name: f.name, read: async () => f }))); }} />

      <Popover open={signOpen} onClose={() => setSignOpen(false)} anchor={signButton.current} aria-label="Your signatures">
        <SignaturePicker onUse={(s) => void placeSignature(s)} onNew={() => { setSignOpen(false); setDialog("sign"); }} />
      </Popover>
      <SignDialog open={dialog === "sign"} name={me} onClose={() => setDialog("")} onUse={(s) => void placeSignature(s)} />
      {dialog === "split" && <SplitDialog count={pages.length} onClose={() => setDialog("")} onChoose={(parts) => void split(parts)} />}
      {dialog === "shrink" && at && (
        <ShrinkDialog
          size={size}
          onSize={async (shrink) => (await pdfApi.build(at, "size", toPlan(pages, kept({ shrink })), await along(pages))).size_bytes}
          onClose={() => setDialog("")}
          onChoose={(shrink) => { setDialog(""); void (canEdit ? save({ shrink }) : saveCopy({ shrink }, `${base} (small)`)); }}
        />
      )}
      {dialog === "password" && <PasswordDialog onClose={() => setDialog("")} onChoose={(p) => { setDialog(""); void saveCopy({ password: p }, `${base} (locked)`); }} />}
      {typeof dialog === "object" && (
        <BlackDialog
          canOver={canEdit && dialog.black === "save"}
          onClose={() => setDialog("")}
          onChoose={(how) => {
            const { finish, name: as } = dialog;
            setDialog("");
            void (how === "over" ? save(finish, true) : saveCopy(finish, as ?? `${base} (blacked out)`, undefined, true));
          }}
        />
      )}
      <MyFilesPicker
        open={dialog === "files"}
        onClose={() => setDialog("")}
        title="Add pages from your files"
        description="PDFs and pictures. Their pages go after the one you are on."
        verb="Add"
        accept={isPageSource}
        onConfirm={(ids) => void addSources(ids.map((id) => ({ name: "That file", key: `file:${id}`, read: async () => new Blob([(await pdfApi.load(id)).data]) })))}
      />
      {dialog === "history" && (
        <div className="absolute inset-0 z-30">
          <VersionHistoryPanel
            fileId={fileId}
            onClose={() => setDialog("")}
            onRestored={() => {
              setDialog("");
              onDirtyChange?.(false);
              onChanged?.();
              onReload?.();
            }}
          />
        </div>
      )}
    </div>
  );
}

const isPageSource = (f: FileItem) => f.mime_type === "application/pdf" || (f.mime_type ?? "").startsWith("image/");

/** A look without what it doesn't say. */
const clean = (look: Look | undefined): Partial<Mark> => Object.fromEntries(Object.entries(look ?? {}).filter(([, v]) => v !== undefined && v !== null));

function noteAt(m: Mark, face: Face, scale: number): React.CSSProperties {
  const a = mapBox(face.view.m, areaOf(m) ?? [0, 0, 0, 0]);
  const [x, y]: Point = [a[2] * scale + 8, a[1] * scale];
  const wide = face.view.w * scale;
  return x + 270 > wide + 40 ? { right: Math.max(8, wide - a[0] * scale + 8), top: y } : { left: x, top: y };
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Not allowed on a plain http address.
    document.execCommand("copy");
  }
}

/** A picture the server can surely read, turned as the camera held it, not larger than needed. */
async function tidyPicture(blob: Blob): Promise<{ blob: Blob; w: number; h: number }> {
  const im = await createImageBitmap(blob);
  const k = Math.min(1, 2600 / Math.max(im.width, im.height));
  const [w, h] = [Math.max(1, Math.round(im.width * k)), Math.max(1, Math.round(im.height * k))];
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [w, h];
  canvas.getContext("2d")!.drawImage(im, 0, 0, w, h);
  im.close();
  const type = blob.type === "image/jpeg" ? "image/jpeg" : "image/png";
  const made = await new Promise<Blob | null>((r) => canvas.toBlob(r, type, 0.92));
  if (!made) throw new Error("no picture");
  return { blob: made, w, h };
}

/** One page with what can be done on it. */
function Sheet({ page, face, typing, number, scale, doc, links, target, onText, at, wordsKey, overlay }: {
  page: PageState;
  face: Face;
  /** Someone is typing on it: it is drawn again when they stop. */
  typing: boolean;
  number: number;
  scale: number;
  doc: PDFDocumentProxy | null;
  links: LinkService | null;
  target: boolean;
  onText: (key: string, map: TextMap | null) => void;
  at: PdfAt | null;
  wordsKey: (index: number) => readonly unknown[];
  overlay: ((info: PageWords | null, wordless: boolean, ground: (x: number, y: number) => string) => React.ReactNode) | null;
}) {
  const [wordless, setWordless] = useState(false);
  const text = useCallback(
    (map: TextMap | null) => {
      onText(page.key, map);
      if (map) setWordless(!map.items.some((t) => t.trim()));
    },
    [onText, page.key],
  );
  return (
    <PageView number={number} view={face.view} scale={scale} shown={face.shown} own={face.own} doc={doc} linkService={links} blank={page.from === "blank"} target={target} onText={text}>
      {overlay && <OnTop page={page} face={face} number={number} at={at} wordsKey={wordsKey} wordless={wordless || page.from === "blank"} overlay={overlay} />}
      {face.waiting && !typing && <span className="pdf-redrawing" aria-hidden />}
    </PageView>
  );
}

/** Only for pages on or near the screen: it asks the server what is on the page. */
function OnTop({ page, face, number, at, wordsKey, wordless, overlay }: {
  page: PageState;
  face: Face;
  number: number;
  at: PdfAt | null;
  wordsKey: (index: number) => readonly unknown[];
  wordless: boolean;
  overlay: (info: PageWords | null, wordless: boolean, ground: (x: number, y: number) => string) => React.ReactNode;
}) {
  // Not for every page someone scrolls past.
  const [stays, setStays] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setStays(true), 200);
    return () => window.clearTimeout(t);
  }, []);
  const { data } = useQuery({
    queryKey: wordsKey(page.index),
    queryFn: () => pdfApi.words(at!, page.index),
    enabled: stays && !!at && page.from === "base",
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: 1,
  });
  const { w, h } = face.view;
  const ground = useCallback(
    (x: number, y: number) => {
      const canvas = document.querySelector<HTMLCanvasElement>(`.pdf-sheet[data-page-number="${number}"] .pdf-picture canvas`);
      const c = canvas?.getContext("2d");
      if (!canvas || !c) return "#ffffff";
      const [px, py] = [Math.round((x / w) * canvas.width), Math.round((y / h) * canvas.height)];
      const [r, g, b, a] = c.getImageData(Math.min(canvas.width - 1, Math.max(0, px)), Math.min(canvas.height - 1, Math.max(0, py)), 1, 1).data;
      return a < 250 ? "#ffffff" : `rgb(${r}, ${g}, ${b})`;
    },
    [number, w, h],
  );
  return <>{overlay(data ?? null, wordless, ground)}</>;
}

/** "Page 3 of 12": the number can be typed over. */
function PageBox({ at, count, onGo }: { at: number; count: number; onGo: (i: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const go = () => {
    const n = Number(draft);
    if (draft && n >= 1) onGo(Math.min(count, Math.floor(n)) - 1);
    setDraft(null);
  };
  return (
    <span className="flex items-center px-2 text-xs tabular-nums">
      <span className="sr-only" aria-live="polite">{`Page ${at + 1} of ${count}`}</span>
      <input
        aria-label="Go to page"
        inputMode="numeric"
        value={draft ?? String(at + 1)}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ""))}
        onBlur={go}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        className="h-7 w-9 rounded-md bg-[var(--hover)] text-center text-xs outline-none focus:ring-1 focus:ring-[var(--ring)]"
      />
      <span aria-hidden className="pl-1.5 text-[var(--text-muted)]">of {count}</span>
    </span>
  );
}

function FieldBar({ mark, onChange }: { mark: Mark; onChange: (c: Partial<Mark>) => void }) {
  const box = "h-8 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-[13px]";
  return (
    <>
      <input aria-label="Name of the field" value={mark.name ?? ""} maxLength={80} onChange={(e) => onChange({ name: e.target.value })} className={cn(box, "w-32")} />
      {mark.kind === "text" && <BarButton label="Several lines" icon={TextCursorInput} on={!!mark.multiline} onClick={() => onChange({ multiline: !mark.multiline })} />}
      {mark.kind === "choice" && (
        <input aria-label="Choices, with commas between" placeholder="Choices, with commas" defaultValue={(mark.options ?? []).join(", ")} onChange={(e) => onChange({ options: e.target.value.split(",").map((o) => o.trim()).filter(Boolean) })} className={cn(box, "w-56")} />
      )}
      <Divide />
    </>
  );
}

