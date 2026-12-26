import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, FilePlus2, LayoutGrid, PanelLeft, RotateCw, Scissors, Trash2 } from "lucide-react";

import { Menu, MenuButton, useContextMenu } from "@/components/shared/Menu";
import { cn } from "@/utils/cn";

import { BarButton } from "./bars";
import { drawMark } from "./marks";
import type { PageState } from "./model";
import type { Face } from "./useFaces";

export interface PageOps {
  move: (keys: string[], to: number) => void;
  turn: (keys: string[]) => void;
  copy: (keys: string[]) => void;
  remove: (keys: string[]) => void;
  extract: (keys: string[]) => void;
  /** After the page at ``at`` (0: at the front). */
  addFiles: (at: number) => void;
  addFromPromptly: (at: number) => void;
  addBlank: (at: number) => void;
}

/** The pages, small: click to go there, drag to reorder, pick several with
 *  Ctrl or Shift. Wide, they fill the window for putting a document in order. */
export function PagesPanel({ pages, faces, pictures, current, wide, editable, onWide, onDone, onGo, ops }: {
  pages: PageState[];
  faces: Map<string, Face>;
  pictures: Map<string, string>;
  current: number;
  wide: boolean;
  editable: boolean;
  onWide: (w: boolean) => void;
  /** On a phone the pages always fill the screen; this goes back. */
  onDone?: () => void;
  onGo: (index: number) => void;
  ops: PageOps;
}) {
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const anchor = useRef(0);
  const list = useRef<HTMLOListElement | null>(null);
  const [drag, setDrag] = useState<{ keys: Set<string>; dx: number; dy: number; to: number } | null>(null);
  const menu = useContextMenu<string>();

  // A page that went is no longer chosen.
  const here = useMemo(() => pages.filter((p) => chosen.has(p.key)).map((p) => p.key), [pages, chosen]);
  const keys = here.length ? here : pages[current] ? [pages[current].key] : [];
  const last = Math.max(...keys.map((k) => pages.findIndex((p) => p.key === k)), -1);

  const pick = (i: number, e: React.MouseEvent) => {
    const key = pages[i].key;
    if (e.shiftKey) {
      const [a, b] = [Math.min(anchor.current, i), Math.max(anchor.current, i)];
      setChosen(new Set(pages.slice(a, b + 1).map((p) => p.key)));
      return;
    }
    anchor.current = i;
    if (e.ctrlKey || e.metaKey) {
      setChosen((had) => {
        const next = new Set(had);
        if (!next.delete(key)) next.add(key);
        return next;
      });
      return;
    }
    setChosen(new Set([key]));
    onGo(i);
  };

  /** Where a page let go at a point would land. */
  const landing = (x: number, y: number) => {
    const rects = [...(list.current?.querySelectorAll<HTMLElement>("[data-page]") ?? [])].map((el) => el.getBoundingClientRect());
    let best = 0;
    let far = Infinity;
    rects.forEach((r, i) => {
      const d = Math.hypot(x - (r.left + r.right) / 2, y - (r.top + r.bottom) / 2);
      if (d < far) {
        far = d;
        best = (wide ? x > (r.left + r.right) / 2 : y > (r.top + r.bottom) / 2) ? i + 1 : i;
      }
    });
    return best;
  };

  const down = (e: React.PointerEvent, i: number) => {
    if (e.button !== 0 || !editable || pages.length < 2) return;
    const [sx, sy, id] = [e.clientX, e.clientY, e.pointerId];
    const moving = new Set(chosen.has(pages[i].key) ? here : [pages[i].key]);
    const top = list.current?.scrollTop ?? 0;
    // A finger scrolls the list, unless it rests first.
    let ready = e.pointerType !== "touch";
    const hold = window.setTimeout(() => (ready = true), 280);
    let to = -1;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      if (!ready) return end();
      if (to < 0 && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
      const box = list.current?.getBoundingClientRect();
      if (box && list.current) {
        if (ev.clientY < box.top + 36) list.current.scrollTop -= 12;
        if (ev.clientY > box.bottom - 36) list.current.scrollTop += 12;
      }
      to = landing(ev.clientX, ev.clientY);
      setDrag({ keys: moving, dx: ev.clientX - sx, dy: ev.clientY - sy + (list.current?.scrollTop ?? 0) - top, to });
    };
    const end = () => {
      window.clearTimeout(hold);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("touchmove", still);
      setDrag(null);
    };
    const up = () => {
      end();
      if (to >= 0) {
        ops.move([...moving], to);
        // The click that follows a drag is not a click.
        window.addEventListener("click", (ev) => { ev.stopPropagation(); ev.preventDefault(); }, { capture: true, once: true });
        window.setTimeout(() => window.dispatchEvent(new MouseEvent("click")), 0);
      }
    };
    const cancel = () => end();
    const still = (ev: TouchEvent) => ready && ev.preventDefault();
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("touchmove", still, { passive: false });
  };

  const onKey = (e: React.KeyboardEvent, i: number) => {
    const go = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (go) {
      e.preventDefault();
      e.stopPropagation();
      if (e.altKey && editable) ops.move([pages[i].key], go > 0 ? i + 2 : i - 1);
      window.setTimeout(() => list.current?.querySelectorAll<HTMLElement>("[data-page]")[i + go]?.focus(), 0);
    } else if ((e.key === "Delete" || e.key === "Backspace") && editable && keys.length < pages.length) {
      e.preventDefault();
      e.stopPropagation();
      ops.remove(chosen.has(pages[i].key) ? keys : [pages[i].key]);
    }
  };

  const all = keys.length >= pages.length;
  const what = keys.length > 1 ? `${keys.length} pages` : "page";
  const add = [
    { label: "From this device…", icon: FilePlus2, onSelect: () => ops.addFiles(last + 1) },
    { label: "From Promptly Files…", icon: Copy, onSelect: () => ops.addFromPromptly(last + 1) },
    { label: "Blank page", icon: PanelLeft, onSelect: () => ops.addBlank(last + 1) },
  ];

  return (
    <aside aria-label="Pages" data-pdf-bar="" className={cn("pdf-pages", wide && "is-wide")}>
      <div className="flex shrink-0 items-center gap-0.5 p-1.5">
        {editable && (
          <>
            <BarButton label={`Turn ${what}`} icon={RotateCw} onClick={() => ops.turn(keys)} />
            <BarButton label={all ? "A PDF needs at least one page" : `Delete ${what}`} icon={Trash2} danger disabled={all} onClick={() => ops.remove(keys)} />
            <MenuButton label="Add pages" className="pdf-button" items={add}><FilePlus2 className="h-[18px] w-[18px]" aria-hidden /><span className="sr-only">Add pages</span></MenuButton>
          </>
        )}
        <span className="flex-1" />
        {onDone ? (
          <BarButton label="Done" icon={Check} className="pdf-edit" onClick={onDone}>
            <span>Done</span>
          </BarButton>
        ) : (
          <BarButton label={wide ? "Pages at the side" : "All pages"} icon={wide ? PanelLeft : LayoutGrid} onClick={() => onWide(!wide)} />
        )}
      </div>
      <ol ref={list} className="pdf-page-list">
        {pages.map((p, i) => {
          const face = faces.get(p.key);
          const lifted = drag?.keys.has(p.key);
          return (
            <li key={p.key} className={cn("relative", drag && drag.to === i && "drop-before", drag && drag.to === pages.length && i === pages.length - 1 && "drop-after")}>
              <button
                type="button"
                data-page={i}
                aria-label={`Page ${i + 1}`}
                aria-current={current === i ? "page" : undefined}
                aria-pressed={chosen.has(p.key)}
                className={cn("pdf-thumb", chosen.has(p.key) && "is-chosen", current === i && "is-current", lifted && "is-lifted")}
                style={lifted ? { transform: `translate(${drag!.dx}px, ${drag!.dy}px) scale(1.03)` } : undefined}
                onPointerDown={(e) => down(e, i)}
                onClick={(e) => pick(i, e)}
                onDoubleClick={() => { onGo(i); if (onDone) onDone(); else onWide(false); }}
                onKeyDown={(e) => onKey(e, i)}
                onContextMenu={editable ? (e) => { if (!chosen.has(p.key)) setChosen(new Set([p.key])); menu.open(e, p.key); } : undefined}
              >
                {face && <Thumb face={face} page={p} pictures={pictures} />}
                <span className="mt-1 block text-[11px] tabular-nums opacity-70">{i + 1}</span>
              </button>
            </li>
          );
        })}
      </ol>
      <Menu
        {...menu.menuProps}
        items={[
          { label: `Turn ${what}`, icon: RotateCw, onSelect: () => ops.turn(keys) },
          { label: `Duplicate ${what}`, icon: Copy, onSelect: () => ops.copy(keys) },
          { label: `Save ${what} as a new PDF`, icon: Scissors, onSelect: () => ops.extract(keys) },
          { type: "divider" },
          ...add.map((a) => ({ ...a, label: `Add after: ${a.label[0].toLowerCase()}${a.label.slice(1)}` })),
          { type: "divider" },
          { label: `Delete ${what}`, icon: Trash2, danger: true, disabled: all, onSelect: () => ops.remove(keys) },
        ]}
      />
    </aside>
  );
}

/** A page drawn small, once it comes into view. */
function Thumb({ face, page, pictures }: { face: Face; page: PageState; pictures: Map<string, string> }) {
  const host = useRef<HTMLSpanElement | null>(null);
  const picture = useRef<HTMLSpanElement | null>(null);
  const [near, setNear] = useState(false);
  const { view, shown } = face;
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setNear(true), { rootMargin: "300px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!near || !shown) return;
    let off = false;
    const canvas = document.createElement("canvas");
    const base = shown.getViewport({ scale: 1, rotation: view.turn });
    const viewport = shown.getViewport({ scale: 260 / Math.max(base.width, base.height * 0.7), rotation: view.turn });
    [canvas.width, canvas.height] = [Math.ceil(viewport.width), Math.ceil(viewport.height)];
    const task = shown.render({ canvas, viewport });
    task.promise.then(() => !off && picture.current?.replaceChildren(canvas)).catch(() => {});
    return () => {
      off = true;
      task.cancel();
    };
  }, [near, shown, view.turn]);
  return (
    <span ref={host} className="pdf-thumb-page" style={{ aspectRatio: `${view.w} / ${view.h}` }}>
      <span ref={picture} aria-hidden />
      <svg viewBox={`0 0 ${view.w} ${view.h}`} aria-hidden>
        {page.marks.map((m) => <g key={m.id}>{drawMark(m, view, pictures)}</g>)}
      </svg>
    </span>
  );
}
