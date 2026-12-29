import { Check, Clock, Paperclip, Star, Trash2 } from "lucide-react";
import { memo, useEffect, useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

import { IconButton } from "@/components/shared/IconButton";
import { prefersReducedMotion } from "@/components/shared/usePresence";

import { pastHello, shortWhen, subjectOf, type ListFile, type MailLabel, type ThreadRow } from "./api";
import { Face, shownName, type People } from "./Face";
import { FileChips } from "./FileChips";
import { LabelPill } from "./Labels";
import { CHIPS_FULL, CHIPS_SPLIT } from "./listFiles";
import { marked } from "./search";
import { idOf } from "./sections";
import { ACTS_AT, swipeAct, swipeWay, type SwipeAct } from "./swipe";

const FLY_MS = 200;
const HOLD_MS = 450;
const ACTS = {
  done: { icon: Check, words: "Done" },
  later: { icon: Clock, words: "Later" },
  delete: { icon: Trash2, words: "Delete" },
} as const;

/** What a row can do. One object for the whole list, so a row only draws again when it changed. */
export interface RowDoes {
  open: (row: ThreadRow, e?: ReactMouseEvent) => void;
  pick: (row: ThreadRow, e?: ReactMouseEvent) => void;
  menu: (row: ThreadRow, e: ReactMouseEvent) => void;
  act: (row: ThreadRow, act: SwipeAct) => void;
  file: (row: ThreadRow, file: ListFile) => void;
  drag?: (e: ReactPointerEvent<HTMLElement>, row: ThreadRow) => void;
}

export interface RowProps {
  row: ThreadRow;
  does: RowDoes;
  people: People;
  /** Its mailbox's colour, only where there are more than one on the screen. */
  colour?: string;
  labels: MailLabel[];
  wide: boolean;
  on: boolean;
  /** The one you just closed: where you were. */
  was: boolean;
  picked: boolean;
  leaving: boolean;
  dragged: boolean;
  last: boolean;
  /** What you searched for, to mark. */
  typed?: string;
  /** Who it's to, instead of who it's from: what you sent. */
  toThem?: boolean;
  /** Said in place of the time. */
  when?: string;
  /** Said in place of its first words. */
  gist?: string;
  /** A button of its own, under the words. */
  extra?: ReactNode;
  swipe: { left: "later" | "delete"; done: boolean } | null;
  /** Under the pointer, on a computer. */
  quick: SwipeAct[];
}

export function Marked({ line, typed }: { line: string; typed?: string }) {
  if (!typed) return <>{line}</>;
  return <>{marked(line, typed).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : p.text))}</>;
}

/** Follows the finger. Written straight to the page: a list of a thousand doesn't draw
 *  again for every step of a thumb. */
function useSwipe(props: RowProps) {
  const row = useRef<HTMLDivElement>(null);
  const under = useRef<HTMLDivElement>(null);
  const now = useRef(props);
  now.current = props;

  // Put back by Undo while it was still closing up: where it was.
  useEffect(() => {
    if (props.leaving || !row.current) return;
    row.current.style.transform = "";
    if (under.current) under.current.style.visibility = "";
  }, [props.leaving]);

  useEffect(() => {
    const el = row.current;
    const back = under.current;
    if (!el || !back) return;
    let from: { x: number; y: number; width: number } | null = null;
    let way: "side" | "scroll" | null = null;
    let at: { act: SwipeAct; hot: boolean } | null = null;
    let hold = 0;
    let swallow = false;

    const tick = (ms: number) => navigator.vibrate?.(ms);
    const show = (next: { act: SwipeAct; hot: boolean }) => {
      if (at && (at.hot !== next.hot || (next.hot && at.act !== next.act))) tick(next.hot ? 10 : 5);
      at = next;
      back.dataset.act = next.act;
      if (next.hot) back.dataset.hot = "";
      else delete back.dataset.hot;
    };
    const settle = () => {
      el.dataset.fly = "";
      el.style.transform = "";
      window.setTimeout(() => { delete el.dataset.fly; back.style.visibility = ""; }, 230);
    };
    const start = (e: TouchEvent) => {
      if (e.touches.length > 1) { window.clearTimeout(hold); from = null; return; }
      const t = e.touches[0];
      from = { x: t.clientX, y: t.clientY, width: el.offsetWidth };
      way = null;
      at = null;
      swallow = false;
      hold = window.setTimeout(() => {
        way = "scroll";
        swallow = true;
        tick(12);
        now.current.does.pick(now.current.row);
      }, HOLD_MS);
    };
    const move = (e: TouchEvent) => {
      if (!from) return;
      const t = e.touches[0];
      const dx = t.clientX - from.x;
      const dy = t.clientY - from.y;
      if (Math.abs(dx) > 9 || Math.abs(dy) > 9) window.clearTimeout(hold);
      const can = now.current.swipe;
      if (way === null) {
        way = swipeWay(dx, dy);
        if (way === "side" && (!can || now.current.leaving || (dx > 0 && !can.done))) way = "scroll";
        if (way === "side") back.style.visibility = "visible";
      }
      if (way !== "side" || !can) return;
      // Nothing that way: it gives a little, and that's all.
      const x = dx > 0 && !can.done ? dx * 0.15 : dx;
      el.style.transform = `translateX(${x}px)`;
      if (x !== 0) show(swipeAct(x, from.width, can.left));
    };
    const end = () => {
      window.clearTimeout(hold);
      const width = from?.width ?? 0;
      from = null;
      if (way !== "side") return;
      swallow = true;
      way = null;
      if (!at?.hot) return settle();
      const act = at.act;
      const { row: which, does } = now.current;
      // Later first asks until when: it springs back, and leaves once you've picked.
      if (act === "later") { settle(); does.act(which, act); return; }
      if (prefersReducedMotion()) { does.act(which, act); return; }
      el.dataset.fly = "";
      el.style.transform = `translateX(${act === "done" ? width : -width}px)`;
      window.setTimeout(() => { delete el.dataset.fly; does.act(which, act); }, FLY_MS);
    };
    const cancel = () => {
      window.clearTimeout(hold);
      from = null;
      if (way === "side") settle();
      way = null;
    };
    // The tap that ends a swipe or a long press isn't a tap.
    const click = (e: MouseEvent) => {
      if (!swallow) return;
      swallow = false;
      e.stopPropagation();
      e.preventDefault();
    };
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: true });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", cancel);
    el.addEventListener("click", click, true);
    return () => {
      window.clearTimeout(hold);
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", cancel);
      el.removeEventListener("click", click, true);
    };
  }, []);

  return { row, under };
}

function Under({ at }: { at: React.RefObject<HTMLDivElement> }) {
  return (
    <div ref={at} aria-hidden className="em-under" data-acts-at={ACTS_AT}>
      {(Object.keys(ACTS) as SwipeAct[]).map((a) => {
        const Icon = ACTS[a].icon;
        return <span key={a} data-for={a} className="em-undert"><Icon size={22} />{ACTS[a].words}</span>;
      })}
    </div>
  );
}

export const Row = memo(function Row(props: RowProps) {
  const { row, does, people, colour, labels, wide, on, was, picked, leaving, dragged, last, typed, toThem, when, gist, extra, quick } = props;
  const { row: el, under } = useSwipe(props);
  const unread = row.unread > 0;
  const person = toThem && row.to?.length ? row.to[0] : row.from;
  const name = toThem && row.to?.length
    ? `To ${shownName(row.to[0], people)}${row.to.length > 1 ? ` and ${row.to.length - 1} more` : ""}`
    : shownName(row.from, people);
  const words = gist ?? ((typed && row.excerpt) || row.summary || pastHello(row.snippet));
  const files = (row.files?.length ?? 0) > 0;
  const clip = row.attachments && !files;
  return (
    <div className="em-wrap" data-mail-row={idOf(row)} data-gone={leaving || undefined} data-last={last || undefined} role="listitem">
      <div>
        <Under at={under} />
        <div
          ref={el}
          className="em-row"
          data-unread={unread || undefined}
          data-on={on || picked || undefined}
          data-was={was || undefined}
          data-files={files || undefined}
          data-dragged={dragged || undefined}
          onContextMenu={(e) => does.menu(row, e)}
          onPointerDown={does.drag ? (e) => does.drag!(e, row) : undefined}
        >
          <button type="button" className="em-pf" aria-pressed={picked} aria-label={`Choose ${name}: ${subjectOf(row.subject)}`} tabIndex={-1} onClick={(e) => does.pick(row, e)}>
            {picked ? <span className="em-tick"><Check size={20} /></span> : <Face person={person} people={people} />}
            {colour && !picked && <span aria-hidden className="em-box" style={{ background: colour }} />}
          </button>
          <div className="em-main">
            <button
              type="button"
              className="em-rb"
              aria-current={on || was ? "true" : undefined}
              // Shift would otherwise select the text between the two rows.
              onMouseDown={(e) => { if (e.shiftKey || e.ctrlKey || e.metaKey) e.preventDefault(); }}
              onClick={(e) => does.open(row, e)}
            >
              <span className="em-l1">
                <span className="em-who">{unread && <span className="sr-only">Unread. </span>}<Marked line={name} typed={typed} />{row.count > 1 && <small>{row.count}</small>}</span>
                <span className="em-when">
                  {row.place && <span className="em-place">{row.place}</span>}
                  {clip && <Paperclip aria-label="Has a file" size={14} />}
                  {row.starred && <Star aria-label="Starred" size={14} className="em-star" />}
                  {when ?? shortWhen(row.at)}
                </span>
              </span>
              <span className="em-mid">
                <span className="em-sj"><Marked line={subjectOf(row.subject)} typed={typed} /></span>
                {words && <span className="em-gs"><Marked line={words} typed={typed} /></span>}
                {(labels.length > 0 || row.back) && (
                  <span className="em-tags">
                    {row.back && <span className="em-place">Back again</span>}
                    {labels.slice(0, 2).map((l) => <LabelPill key={l.id} label={l} />)}
                  </span>
                )}
              </span>
            </button>
            {extra && <div className="em-extra">{extra}</div>}
            {files && <FileChips files={row.files} total={row.files_total} room={wide ? CHIPS_FULL : CHIPS_SPLIT} onOpen={(f) => does.file(row, f)} className="em-files" />}
          </div>
          {quick.length > 0 && (
            <div role="group" aria-label="Quick buttons" className="em-quick" onPointerDown={(e) => e.stopPropagation()}>
              {quick.map((a) => <IconButton key={a} label={ACTS[a].words} icon={ACTS[a].icon} onClick={() => does.act(row, a)} />)}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
