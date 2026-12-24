import { observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { useRegisterCommands } from "@/lib/commands";
import { registerActions, useShortcut } from "@/lib/keys";
import { cn } from "@/lib/cn";
import "@/features/files/shortcuts";
import { useItemIds, useRootItemIds, useThreadDetailStore, useTurnIds } from "@/stores";
import { FindBar } from "./find/FindBar";
import { clearHighlights, paintHighlights } from "./find/highlight";
import { findHits, keysToOpen } from "./find/search";
import { openFind, setFindIndex, useFind } from "./find/store";
import { ExploreGroup } from "./items/Explore";
import { ItemRow } from "./items/ItemRow";
import { fileKey, setExpanded, useOpenOf } from "./model/collapse";
import { BOTTOM_SLACK, distanceFromBottom, follow, initialFollow, isAtBottom, unseenCount, UP_KEYS } from "./model/follow";
import { buildRows, estimateRowSize, exploreKey, reuseRows, type Row } from "./model/rows";
import { foldRows, visibleRows } from "./model/work";
import { useReveal } from "./reveal";
import { TurnFooter } from "./turn/TurnFooter";
import { WorkLine } from "./turn/WorkLine";
import { turnCollapseKeys } from "./turn/keys";

export const TIMELINE_ACTIONS = {
  jumpToEnd: "timeline.jumpToEnd",
  /** One chord for both finds: the file viewer takes it while the keyboard is in a file. */
  find: "files.find",
} as const;

registerActions([{ id: TIMELINE_ACTIONS.jumpToEnd, title: "Jump to the latest message", defaultChord: "alt+end", group: "Thread" }]);

/** How long after a wheel, touch or key a scroll still counts as the person's. */
const GESTURE_MS = 400;

/**
 * The scroller's size, or the window's while the scroller reports none (not laid out yet, or a
 * test environment without layout), so the first rows still draw.
 */
const observeRectOrWindow: typeof observeElementRect = (instance, cb) =>
  observeElementRect(instance, (rect) =>
    cb(rect.height > 0 ? rect : { width: rect.width || window.innerWidth, height: window.innerHeight }),
  );

/** The permission requests nobody has answered, and the turns still going, as one string each. */
function useLive(threadId: string, itemIds: readonly string[], turnIds: readonly string[]) {
  const kinds = useThreadDetailStore.getState().details[threadId]?.data?.items;
  const approvals = useMemo(() => itemIds.filter((id) => kinds?.[id]?.kind.type === "approval"), [itemIds, kinds]);
  const waiting = useThreadDetailStore((s) => approvals.filter((id) => s.details[threadId]?.data?.items[id]?.status === "in_progress").join("\n"));
  const running = useThreadDetailStore((s) => turnIds.filter((id) => s.details[threadId]?.data?.turns[id]?.status === "running").join("\n"));
  return { waiting, running };
}

/** The rows of a thread, folded steps included, rebuilt only when items or turns are added or a turn or request ends. */
export function useRows(threadId: string): Row[] {
  const rootIds = useRootItemIds(threadId);
  const itemIds = useItemIds(threadId);
  const turnIds = useTurnIds(threadId);
  const { waiting, running } = useLive(threadId, itemIds, turnIds);
  const prev = useRef<Row[]>([]);
  return useMemo(() => {
    const items = useThreadDetailStore.getState().details[threadId]?.data?.items ?? {};
    const folded = foldRows(buildRows({ rootIds, itemIds, items, turnIds }), {
      kindOf: (id) => items[id]?.kind,
      running: new Set(running.split("\n")),
      waiting: new Set(waiting.split("\n")),
    });
    const next = reuseRows(prev.current, folded);
    prev.current = next;
    return next;
  }, [threadId, rootIds, itemIds, turnIds, waiting, running]);
}

function kindOf(threadId: string, row: Row | undefined): string | undefined {
  if (!row || row.type !== "item") return undefined;
  return useThreadDetailStore.getState().details[threadId]?.data?.items[row.itemId]?.kind.type;
}

/** The virtualised list of a thread's rows, following the end while the person is there. */
export function TimelineList({ threadId, rows: allRows, side = false }: { threadId: string; rows: Row[]; side?: boolean }) {
  // What is behind a closed work line is not drawn; find still looks through all of it.
  const openWork = useOpenOf(useMemo(() => allRows.flatMap((r) => (r.type === "work" ? [r.key] : [])), [allRows]));
  const rows = useMemo(() => visibleRows(allRows, (k) => openWork.has(k)), [allRows, openWork]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rootCount = useRootItemIds(threadId).length;
  const [followState, dispatch] = useReducer(follow, rootCount, initialFollow);
  const following = followState.following;
  const gestureUntil = useRef(0);
  const pointerDown = useRef(false);
  const countRef = useRef(rootCount);
  // While the pointer is over a request that waits for an answer, its card stays where it is:
  // other helpers go on writing, and the buttons would move from under the click.
  const [heldCard, setHeldCard] = useState<HTMLElement | null>(null);
  const goesToEnd = following && !heldCard;

  useEffect(() => {
    countRef.current = rootCount;
  }, [rootCount]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => estimateRowSize(rows[i]!, kindOf(threadId, rows[i])),
    getItemKey: (i) => rows[i]?.key ?? i,
    overscan: 8,
    paddingStart: 24,
    paddingEnd: 16,
    anchorTo: "end",
    followOnAppend: goesToEnd,
    scrollEndThreshold: BOTTOM_SLACK,
    observeElementRect: observeRectOrWindow,
  });

  // While following, every change of size (text streaming in, a row measured, a new row) ends
  // with the end in view. Runs before paint, so nothing visibly jumps.
  useLayoutEffect(() => {
    if (!goesToEnd) return;
    const el = scrollRef.current;
    if (el && distanceFromBottom(el) > 0.5) el.scrollTop = el.scrollHeight;
  });

  // Text streaming into one row renders only that row, not this list, and the virtualiser
  // hears of the new height only at its next resize callback. A mutation observer runs right
  // after React writes the DOM and before paint, so the end stays in view on every delta.
  const followingRef = useRef(goesToEnd);
  useLayoutEffect(() => {
    followingRef.current = goesToEnd;
  }, [goesToEnd]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !heldCard) return;
    let top = heldCard.getBoundingClientRect().top;
    let frame = requestAnimationFrame(function hold() {
      if (!heldCard.isConnected || !heldCard.matches("[data-open-request]")) return setHeldCard(null);
      const now = heldCard.getBoundingClientRect().top;
      if (performance.now() < gestureUntil.current) top = now;
      else if (Math.abs(now - top) > 0.5) el.scrollTop += now - top;
      frame = requestAnimationFrame(hold);
    });
    return () => cancelAnimationFrame(frame);
  }, [heldCard]);
  useEffect(() => {
    const el = scrollRef.current;
    const content = el?.firstElementChild;
    if (!el || !content || typeof MutationObserver === "undefined") return;
    const mo = new MutationObserver(() => {
      if (followingRef.current && distanceFromBottom(el) > 0.5) el.scrollTop = el.scrollHeight;
    });
    mo.observe(content, { subtree: true, childList: true, characterData: true });
    return () => mo.disconnect();
  }, []);

  /** Whether the keyboard is in this timeline's part of the window (the thread's, or the side chat's). */
  const focusIsHere = useCallback(() => {
    const here = scrollRef.current?.closest("[data-thread-main],[data-thread-side]");
    const at = document.activeElement;
    return !!here && !!at && here.contains(at);
  }, []);

  const jump = useCallback(() => {
    dispatch({ type: "jump", itemCount: countRef.current });
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  useShortcut(TIMELINE_ACTIONS.jumpToEnd, () => {
    if (side && !focusIsHere()) return false;
    jump();
  });

  // The person's own new message always brings the end into view, wherever they had
  // scrolled or found their way to.
  const lastRootId = useRootItemIds(threadId).at(-1);
  const seenRootId = useRef(lastRootId);
  useEffect(() => {
    if (lastRootId === seenRootId.current) return;
    seenRootId.current = lastRootId;
    const kind = lastRootId ? useThreadDetailStore.getState().details[threadId]?.data?.items[lastRootId]?.kind.type : undefined;
    if (kind === "user_message") jump();
  }, [lastRootId, threadId, jump]);

  // Find within the thread. The words are looked for in the thread's data (most of a long
  // thread is not drawn), then the row is scrolled to, opened and its words marked.
  const find = useFind(threadId);
  const allItemIds = useItemIds(threadId);
  const hits = useMemo(() => {
    if (!find.open || !find.query.trim()) return [];
    const items = useThreadDetailStore.getState().details[threadId]?.data?.items ?? {};
    return findHits({ rows: allRows, itemIds: allItemIds, items, query: find.query });
  }, [find.open, find.query, allRows, allItemIds, threadId]);
  const hitIndex = hits.length ? Math.min(find.index, hits.length - 1) : 0;
  const currentHit = hits[hitIndex] ?? null;
  const currentKey = currentHit?.rowKey ?? null;
  const hitKeys = useMemo(() => new Set(hits.map((h) => h.rowKey)), [hits]);

  useShortcut(TIMELINE_ACTIONS.find, () => {
    // The file viewer and the terminal have a find of their own while the keyboard is there.
    // So has the side chat beside a thread: each finds in its own conversation.
    const at = document.activeElement;
    const nowhere = !at || at === document.body;
    if (side ? !focusIsHere() : !nowhere && !focusIsHere()) return false;
    openFind(threadId);
  });

  const stepFind = useCallback(
    (by: 1 | -1) => {
      if (!hits.length) return;
      setFindIndex(threadId, (hitIndex + by + hits.length) % hits.length);
    },
    [hits.length, hitIndex, threadId],
  );

  // Going to a hit: stop following the end, open what folds it away, bring it into view.
  const hitsRef = useRef(hits);
  useEffect(() => {
    hitsRef.current = hits;
  }, [hits]);
  useEffect(() => {
    const hit = hitsRef.current.find((h) => h.rowKey === currentKey);
    if (!hit) return;
    const items = useThreadDetailStore.getState().details[threadId]?.data?.items ?? {};
    setExpanded(keysToOpen(hit, find.query, allRows, items, { explore: exploreKey, file: fileKey }), true);
    dispatch({ type: "person-up", itemCount: countRef.current });
    // `allRows` changes as the thread grows; only a new hit or new words open anything.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentKey, find.index, find.query, threadId]);
  // Scrolled to once it is drawn: a hit behind a work line is only there after that has opened.
  const hitRow = currentKey ? rows.findIndex((r) => r.key === currentKey) : -1;
  const hitDrawn = hitRow >= 0;
  useEffect(() => {
    if (hitDrawn) virtualizer.scrollToIndex(hitRow, { align: "center" });
    // The row's place and `virtualizer` change as the thread grows; that must not move the view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentKey, find.index, find.query, threadId, hitDrawn]);

  // An item somebody asked to see from outside (the bar above the message box): brought into
  // view and given the keyboard once it is drawn.
  const revealed = useReveal((s) => (s.threadId === threadId ? s : null));
  const revealN = useRef(useReveal.getState().n);
  useEffect(() => {
    if (!revealed || revealed.n === revealN.current) return;
    revealN.current = revealed.n;
    const at = rows.findIndex((r) => r.type === "item" && r.itemId === revealed.itemId);
    if (at < 0) return;
    dispatch({ type: "person-up", itemCount: countRef.current });
    virtualizer.scrollToIndex(at, { align: "center" });
    let tries = 0;
    let frame = requestAnimationFrame(function focus() {
      const card = scrollRef.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(revealed.itemId)}"] [tabindex="-1"]`);
      if (card) card.focus({ preventScroll: true });
      else if (++tries < 30) frame = requestAnimationFrame(focus);
    });
    return () => cancelAnimationFrame(frame);
    // Only another ask moves the view; the rows change as the thread grows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealed]);

  // Marking the words where they are drawn, again whenever what is drawn changes (a scroll, a
  // row opening, text streaming in).
  const finding = find.open && find.query.trim().length > 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (!finding || !el) {
      clearHighlights();
      return;
    }
    let frame = 0;
    const paint = () => {
      frame = 0;
      const drawn = [...el.querySelectorAll<HTMLElement>("[data-row-key]")].filter((r) => hitKeys.has(r.dataset.rowKey ?? ""));
      paintHighlights(drawn, drawn.find((r) => r.dataset.rowKey === currentKey) ?? null, find.query);
    };
    const soon = () => {
      if (!frame) frame = requestAnimationFrame(paint);
    };
    soon();
    const mo = typeof MutationObserver === "undefined" ? null : new MutationObserver(soon);
    mo?.observe(el, { subtree: true, childList: true, characterData: true });
    return () => {
      mo?.disconnect();
      if (frame) cancelAnimationFrame(frame);
      clearHighlights();
    };
  }, [finding, find.query, hitKeys, currentKey]);

  // Opening or closing a work line leaves the line where it is: the steps appear under it,
  // and the end is not chased while the person reads them.
  const holdLine = useCallback((line: HTMLElement) => {
    const el = scrollRef.current;
    const key = line.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    if (!el || !key) return;
    const top = line.getBoundingClientRect().top;
    if (line.getAttribute("aria-expanded") === "false") dispatch({ type: "person-up", itemCount: countRef.current });
    let frames = 0;
    const gesture = gestureUntil.current;
    const hold = () => {
      const row = [...el.querySelectorAll<HTMLElement>("[data-row-key]")].find((r) => r.dataset.rowKey === key);
      const at = row?.querySelector("button")?.getBoundingClientRect().top;
      if (at !== undefined && Math.abs(at - top) > 0.5) el.scrollTop += at - top;
      if (++frames < 12 && gestureUntil.current === gesture) requestAnimationFrame(hold);
      // All of it fits after all: there is no end to jump to.
      else if (isAtBottom(el)) dispatch({ type: "scroll", atBottom: true, byPerson: false, itemCount: countRef.current });
    };
    requestAnimationFrame(hold);
  }, []);

  const setAll = useCallback(
    (value: boolean) => {
      const data = useThreadDetailStore.getState().details[threadId]?.data;
      if (!data) return;
      setExpanded(
        data.turnIds.flatMap((t) => turnCollapseKeys(data, t)),
        value,
      );
    },
    [threadId],
  );

  useRegisterCommands(
    side ? [] : [
      { id: "timeline.jumpToLatest", title: "Jump to the latest message", group: "Thread", shortcut: TIMELINE_ACTIONS.jumpToEnd, run: jump },
      { id: "timeline.find", title: "Find in this thread", group: "Thread", shortcut: TIMELINE_ACTIONS.find, run: () => openFind(threadId) },
      { id: "timeline.expandAll", title: "Expand everything in this thread", group: "Thread", run: () => setAll(true) },
      { id: "timeline.collapseAll", title: "Collapse everything in this thread", group: "Thread", run: () => setAll(false) },
    ],
    [jump, setAll, threadId, side],
  );

  useEffect(() => {
    const up = () => {
      pointerDown.current = false;
    };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, []);

  const markGesture = () => {
    gestureUntil.current = performance.now() + GESTURE_MS;
  };

  const unseen = unseenCount(followState, rootCount);
  const items = virtualizer.getVirtualItems();
  const topKey = rows[0]?.key;

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <FindBar threadId={threadId} count={hits.length} current={hitIndex} onStep={stepFind} />
      <div
        ref={scrollRef}
        data-testid="timeline-scroller"
        className="pp-timeline-scroller min-h-0 flex-1 overflow-y-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          dispatch({
            type: "scroll",
            atBottom: isAtBottom(el),
            byPerson: pointerDown.current || performance.now() < gestureUntil.current,
            itemCount: countRef.current,
          });
        }}
        onWheel={(e) => {
          markGesture();
          if (e.deltaY < 0) dispatch({ type: "person-up", itemCount: countRef.current });
        }}
        onTouchMove={markGesture}
        onPointerOver={(e) => {
          if (e.pointerType === "mouse") setHeldCard((e.target as Element).closest<HTMLElement>("[data-open-request]"));
        }}
        onPointerLeave={() => setHeldCard(null)}
        onKeyDown={(e) => {
          markGesture();
          if (UP_KEYS.has(e.key) && e.target === e.currentTarget) dispatch({ type: "person-up", itemCount: countRef.current });
        }}
        onPointerDown={(e) => {
          // On the scroll bar (the scroller itself, not a row in it).
          if (e.target === e.currentTarget) pointerDown.current = true;
        }}
      >
        <div className="relative mx-auto w-full max-w-3xl" style={{ height: virtualizer.getTotalSize() }}>
          {items.map((v) => {
            const row = rows[v.index];
            if (!row) return null;
            return (
              <div
                key={v.key as string}
                data-index={v.index}
                data-row-key={row.key}
                ref={virtualizer.measureElement}
                className="absolute top-0 left-0 w-full px-5"
                style={{ transform: `translateY(${v.start}px)` }}
              >
                <div className={cn(finding && row.key === currentKey && "pp-find-row")}>
                  <RowView threadId={threadId} row={row} top={row.key === topKey} onToggleWork={holdLine} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {!following ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <button
            type="button"
            onClick={jump}
            className={cn(
              "pointer-events-auto inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-overlay px-3 text-xs font-medium text-fg shadow-md",
              "animate-pop-in hover:bg-hover focus-ring",
            )}
          >
            <ArrowDown className="size-3.5" aria-hidden />
            {unseen > 0 ? `${unseen} new` : "Jump to latest"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** One row: an item, an explore group or a turn's footer. Renders only when its row changes. */
const RowView = memo(function RowView({ threadId, row, top, onToggleWork }: { threadId: string; row: Row; top: boolean; onToggleWork: (line: HTMLElement) => void }) {
  // Behind a work line: set in, along a rule that runs from step to step.
  if (row.fold) return <div className="ml-3.5 border-l border-border-subtle pl-1.5">{drawRow(threadId, row, top, onToggleWork)}</div>;
  return drawRow(threadId, row, top, onToggleWork);
});

function drawRow(threadId: string, row: Row, top: boolean, onToggleWork: (line: HTMLElement) => void) {
  switch (row.type) {
    case "work":
      return (
        <div className={cn("py-px", row.first && !top && "pt-7")}>
          <WorkLine threadId={threadId} row={row} onToggle={onToggleWork} />
        </div>
      );
    case "item":
      return (
        <div className={cn(row.first && !top && "pt-7")}>
          <ItemRow threadId={threadId} itemId={row.itemId} superseded={row.superseded} />
        </div>
      );
    case "explore":
      return (
        <div className={cn("py-px", row.first && !top && "pt-7")}>
          <ExploreGroup threadId={threadId} itemIds={row.itemIds} />
        </div>
      );
    case "footer":
      return <TurnFooter threadId={threadId} row={row} />;
  }
}
