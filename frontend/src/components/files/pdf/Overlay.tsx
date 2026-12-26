import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointer } from "react";
import { GripVertical } from "lucide-react";

import type { PageWords, WordBlock } from "@/api/pdf";
import { cn } from "@/utils/cn";

import { apply, boxOf, css, frameOf, invert, mapBox, mul, thin, type Box, type Matrix, type Point, type View } from "./geometry";
import { areaOf, baseline, drawMark, FONTS, fitText, LINE_HEIGHT, measure, moved } from "./marks";
import { newId, type Mark, type MarkType, type PageState, type PictureChange, type WordChange } from "./model";

export type Tool =
  | "select" | "words" | "highlight" | "underline" | "strike" | "ink" | "line" | "arrow" | "rect" | "ellipse" | "text"
  | "tick" | "cross" | "dot" | "picture" | "signature" | "note" | "redact" | "field-text" | "field-check" | "field-choice";

export type Picked =
  | { page: string; what: "mark"; id: string; typing?: boolean }
  | { page: string; what: "words"; n: number }
  | { page: string; what: "picture"; n: number };

export interface OverlayProps {
  page: PageState;
  view: View;
  scale: number;
  tool: Tool;
  /** The look new marks get. */
  look: Partial<Mark>;
  info: PageWords | null;
  /** Where changed words lie, and which changes the page's picture shows. */
  boxes: Record<number, Box>;
  shownWords: string;
  picked: Picked | null;
  pictures: Map<string, string>;
  /** What a click puts down with the picture and signature tools. */
  placing: { file: string; ratio: number } | null;
  /** No words to select: marks are drawn as boxes. */
  wordless: boolean;
  /** The page's colour at a place as seen. */
  ground: (x: number, y: number) => string;
  onPick: (p: Picked | null) => void;
  onAdd: (m: Mark, typing?: boolean) => void;
  onChange: (m: Mark, change: Partial<Mark>, tag?: string) => void;
  onWords: (n: number, change: WordChange | null, tag?: string) => void;
  onPicture: (n: number, change: PictureChange) => void;
  onSettle: () => void;
}

const DRAGGED = new Set<Tool>(["line", "arrow", "rect", "ellipse", "redact", "field-text", "field-check", "field-choice"]);
const TEXT_TOOLS = new Set<Tool>(["highlight", "underline", "strike"]);

/** The marks of a page: those of the PDF that weren't changed, and ours on top. */
export function marksOf(page: PageState, info: PageWords | null): Mark[] {
  const old = page.from === "base" ? (info?.marks ?? []).filter((m) => !page.drop.includes(m.annot)).map((m) => ({ ...m, id: `pdf${m.annot}` }) as Mark) : [];
  return [...old, ...page.marks];
}

/** Words of a block as they are now. */
export const wordsNow = (b: WordBlock, c: WordChange | undefined) => ({
  text: c?.text ?? b.text,
  size: c?.size ?? b.size,
  color: c?.color ?? b.color,
  bold: c?.bold ?? b.bold,
  italic: c?.italic ?? b.italic,
  font: c?.font ?? b.font,
  align: c?.align ?? b.align,
});

export function Overlay(p: OverlayProps) {
  const { page, view, scale, tool, look, info, picked, onPick } = p;
  const svg = useRef<SVGSVGElement | null>(null);
  // What is being drawn, moved or resized right now.
  const [live, setLive] = useState<Mark | null>(null);
  const [livePicture, setLivePicture] = useState<{ n: number; box: Box } | null>(null);
  const marks = useMemo(() => marksOf(page, info), [page, info]);
  const mine = picked?.page === page.key ? picked : null;
  const px = 1 / scale;

  const at = (e: { clientX: number; clientY: number }): Point => {
    const r = svg.current!.getBoundingClientRect();
    return apply(view.back, ((e.clientX - r.left) / r.width) * view.w, ((e.clientY - r.top) / r.height) * view.h);
  };

  /** Follows the pointer until it is let go. */
  const follow = (e: RPointer, move: (to: Point, e: PointerEvent) => void, done: (moved: boolean, kept: boolean) => void) => {
    e.preventDefault();
    e.stopPropagation();
    (document.activeElement as HTMLElement | null)?.blur?.();
    const id = e.pointerId;
    const [sx, sy] = [e.clientX, e.clientY];
    let far = false;
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      far ||= Math.hypot(ev.clientX - sx, ev.clientY - sy) > 3;
      if (!far) return;
      for (const c of ev.getCoalescedEvents?.() ?? [ev]) move(at(c), ev);
    };
    const stop = (ev: PointerEvent) => {
      // A second finger: this was the start of a pinch.
      if (ev.type === "pointerdown" ? ev.pointerType !== "touch" : ev.pointerId !== id) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", stop, true);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      done(far && ev.type === "pointerup", ev.type === "pointerup");
    };
    window.addEventListener("pointerdown", stop, true);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  /** A box of w × h (as seen) with its middle at a point. */
  const around = ([x, y]: Point, w: number, h: number): Box => {
    const [u, v] = apply(view.m, x, y);
    const cu = Math.min(Math.max(u, w / 2), Math.max(w / 2, view.w - w / 2));
    const cv = Math.min(Math.max(v, h / 2), Math.max(h / 2, view.h - h / 2));
    return mapBox(view.back, [cu - w / 2, cv - h / 2, cu + w / 2, cv + h / 2]);
  };

  // ---------------------------------------------------------------- putting down

  const down = (e: RPointer<SVGSVGElement>) => {
    if (e.button !== 0) return;
    if (tool === "select" || tool === "words") {
      onPick(null);
      return;
    }
    const start = at(e);
    const fresh: Mark = { ...look, id: newId(), type: tool as MarkType, turn: view.turn };
    if (tool === "ink") {
      const path = [...start];
      const m = { ...fresh, paths: [path] };
      setLive(m);
      follow(
        e,
        (to) => {
          path.push(...to);
          setLive({ ...m, paths: [[...path]] });
        },
        (_, kept) => {
          setLive(null);
          if (kept) p.onAdd({ ...m, paths: [thin(path, 0.35).map((v) => +v.toFixed(2))] });
        },
      );
      return;
    }
    if (TEXT_TOOLS.has(tool) || DRAGGED.has(tool)) {
      const field = tool.startsWith("field-") ? (tool.slice(6) as Mark["kind"]) : undefined;
      if (field) Object.assign(fresh, { type: "field", kind: field, color: undefined });
      const line = tool === "line" || tool === "arrow";
      let m: Mark = fresh;
      follow(
        e,
        (to, ev) => {
          let end = to;
          if (ev.shiftKey && line) {
            // Along the nearest eighth of a turn.
            const a = Math.round(Math.atan2(to[1] - start[1], to[0] - start[0]) / (Math.PI / 4)) * (Math.PI / 4);
            const n = Math.hypot(to[0] - start[0], to[1] - start[1]);
            end = [start[0] + n * Math.cos(a), start[1] + n * Math.sin(a)];
          } else if (ev.shiftKey) {
            const n = Math.max(Math.abs(to[0] - start[0]), Math.abs(to[1] - start[1]));
            end = [start[0] + n * Math.sign(to[0] - start[0]), start[1] + n * Math.sign(to[1] - start[1])];
          }
          const box = boxOf(start, end);
          m = line ? { ...fresh, from: start, to: end } : TEXT_TOOLS.has(tool) ? { ...fresh, quads: [box] } : { ...fresh, box };
          setLive(m);
        },
        (dragged, kept) => {
          setLive(null);
          if (!kept) return;
          if (dragged) p.onAdd(m);
          else if (field) p.onAdd({ ...fresh, box: field === "check" ? around(start, 14, 14) : around(start, 180, 22) });
          else if (tool === "rect" || tool === "ellipse") p.onAdd({ ...fresh, box: around(start, 120, 72) });
          else if (line) p.onAdd({ ...fresh, from: [start[0], start[1]], to: apply(view.back, ...(([u, v]: Point): Point => [u + 90, v])(apply(view.m, ...start))) });
        },
      );
      return;
    }
    e.preventDefault();
    if (tool === "text") {
      // Ends the typing in another one first.
      if (mine?.what === "mark" && mine.typing) {
        onPick(null);
        return;
      }
      const size = look.size ?? 14;
      const [u, v] = apply(view.m, ...start);
      const w = Math.max(size * 3, Math.min(240, view.w - u - 12));
      const top = v - (size * LINE_HEIGHT) / 2;
      const box = mapBox(view.back, [u, top, u + w, top + size * LINE_HEIGHT]);
      p.onAdd({ ...fresh, box, text: "", lines: [""] }, true);
    } else if (tool === "note") {
      p.onAdd({ ...fresh, at: start, text: "", replies: [] }, true);
    } else if (tool === "tick" || tool === "cross" || tool === "dot") {
      const s = look.size ?? 18;
      p.onAdd({ ...fresh, box: around(start, s, s) });
    } else if (p.placing) {
      const w = Math.min(tool === "signature" ? 150 : 240, view.w * 0.6);
      const h = w / p.placing.ratio;
      // A signature stands on the line that was clicked.
      const [u, v] = apply(view.m, ...start);
      const middle = tool === "signature" ? apply(view.back, u, v - h * 0.3) : start;
      p.onAdd({ ...fresh, file: p.placing.file, box: around(middle, w, h) });
    }
  };

  // ---------------------------------------------------------------- moving and resizing

  const grab = (e: RPointer, m: Mark) => {
    if (e.button !== 0) return;
    const again = mine?.what === "mark" && mine.id === m.id;
    if (!again) onPick({ page: page.key, what: "mark", id: m.id });
    const start = at(e);
    let change: Partial<Mark> = {};
    if (m.type === "other" || m.quads) {
      e.stopPropagation();
      e.preventDefault();
      return;
    }
    follow(
      e,
      (to) => {
        change = moved(m, to[0] - start[0], to[1] - start[1]);
        setLive({ ...m, ...change });
      },
      (did) => {
        setLive(null);
        if (did) p.onChange(m, change);
        else if (again && m.type === "text") onPick({ page: page.key, what: "mark", id: m.id, typing: true });
      },
    );
  };

  const resize = (e: RPointer, m: Mark, corner: Point) => {
    const box = m.box!;
    const f = frameOf(box, m.turn ?? 0);
    const back = invert(f.m);
    const ratio = m.type === "picture" || m.type === "signature" || m.type === "tick" || m.type === "cross" || m.type === "dot" || m.kind === "check" ? f.w / Math.max(f.h, 0.1) : 0;
    let change: Partial<Mark> = {};
    follow(
      e,
      (to) => {
        const [x, y] = apply(back, ...to);
        const own = stretched([0, 0, f.w, f.h], corner, [x, y], ratio);
        const next = mapBox(f.m, own);
        change = m.type === "text" ? fitText({ ...m, box: next }, {}, own[2] - own[0]) : { box: next };
        setLive({ ...m, ...change });
      },
      (did) => {
        setLive(null);
        if (did) p.onChange(m, change);
      },
    );
  };

  const drawn = marks.map((m) => (live && live.id === m.id ? live : m));
  const old = (m: Mark) => m.annot !== undefined;
  const picker = tool === "select" || tool === "words";
  const chosen = mine?.what === "mark" ? drawn.find((m) => m.id === mine.id) : undefined;

  const handle = (x: number, y: number, key: string, onDown: (e: RPointer) => void, cursor: string) => (
    <circle key={key} cx={x} cy={y} r={5.5 * px} className="pdf-handle" strokeWidth={1.5 * px} style={{ cursor }} onPointerDown={onDown} />
  );

  const frame = (m: Mark) => {
    if (m.type === "line" || m.type === "arrow") {
      const ends = (["from", "to"] as const).map((end) => {
        const [x, y] = apply(view.m, ...m[end]!);
        return handle(x, y, end, (e) => {
          let change: Partial<Mark> = {};
          follow(
            e,
            (to) => {
              change = { from: m.from, to: m.to, [end]: to };
              setLive({ ...m, ...change });
            },
            (did) => {
              setLive(null);
              if (did) p.onChange(m, change);
            },
          );
        }, "move");
      });
      return <g>{ends}</g>;
    }
    const area = areaOf(m);
    if (!area || (mine?.what === "mark" && mine.typing && m.type === "text")) return null;
    const f = m.box ? frameOf(m.box, m.turn ?? 0) : null;
    const b = mapBox(view.m, area);
    const pad = m.type === "ink" ? (m.width ?? 1.5) / 2 + 3 : 2;
    const spots: Point[] = m.type === "text" ? [[0, 0.5], [1, 0.5]] : [[0, 0], [1, 0], [0, 1], [1, 1]];
    return (
      <g>
        <rect x={b[0] - pad} y={b[1] - pad} width={b[2] - b[0] + 2 * pad} height={b[3] - b[1] + 2 * pad} rx={3 * px} className="pdf-frame" strokeWidth={1.25 * px} />
        {f && m.type !== "other" && spots.map((c) => {
          const [x, y] = apply(view.m, ...apply(f.m, c[0] * f.w, c[1] * f.h));
          return handle(x, y, c.join(), (e) => resize(e, m, c), c[1] === 0.5 ? "ew-resize" : c[0] === c[1] ? "nwse-resize" : "nesw-resize");
        })}
      </g>
    );
  };

  /** Where a mark is taken hold of. */
  const hit = (m: Mark) => {
    const cursor = m.quads || m.type === "other" ? "pointer" : "move";
    const events = { onPointerDown: (e: RPointer) => grab(e, m), style: { cursor }, role: "button", "aria-label": LABELS[m.type], tabIndex: -1 };
    const near = Math.max((m.width ?? 1.5) + 6, 10 * px);
    if (m.type === "ink" || m.type === "line" || m.type === "arrow") {
      const d = m.paths ? m.paths.map((q) => `M${pairs(q)}`).join("") : `M${m.from!.join(" ")}L${m.to!.join(" ")}`;
      return <path key={m.id} data-mark={m.type} d={d} transform={css(view.m)} fill="none" stroke="transparent" strokeWidth={near} pointerEvents="stroke" {...events} />;
    }
    const a = areaOf(m);
    if (!a) return null;
    const hollow = (m.type === "rect" || m.type === "ellipse") && !m.fill && chosen?.id !== m.id;
    return (
      <rect
        key={m.id}
        data-mark={m.type}
        x={a[0]}
        y={a[1]}
        width={a[2] - a[0]}
        height={a[3] - a[1]}
        transform={css(view.m)}
        fill="transparent"
        stroke="transparent"
        strokeWidth={hollow ? near : 0}
        pointerEvents={hollow ? "stroke" : "all"}
        {...events}
      />
    );
  };

  const taking = !picker && !(TEXT_TOOLS.has(tool) && !p.wordless);

  return (
    <>
      <svg
        ref={svg}
        className={cn("pdf-overlay", taking && "pdf-taking")}
        viewBox={`0 0 ${view.w} ${view.h}`}
        style={{ pointerEvents: taking ? "all" : "none", cursor: taking ? (tool === "text" ? "text" : "crosshair") : undefined, touchAction: taking ? "none" : undefined }}
        onPointerDown={taking ? down : undefined}
      >
        {/* Marks of the PDF are in its picture already, unless they are being moved. */}
        {drawn.map((m) => ((old(m) && m !== live) || (chosen?.id === m.id && mine?.what === "mark" && mine.typing && m.type === "text") ? null : <g key={m.id}>{drawMark(m, view, p.pictures)}</g>))}
        {live && !marks.some((m) => m.id === live.id) && drawMark(live, view, p.pictures)}
        {picker && drawn.map(hit)}
        {picker && chosen && frame(chosen)}
        {tool === "words" && info && page.from === "base" && (
          <Pictures {...p} info={info} at={at} follow={follow} live={livePicture} setLive={setLivePicture} handle={handle} mine={mine} />
        )}
      </svg>
      <div className="pdf-html" style={{ width: view.w, height: view.h, transform: `scale(${scale})` }}>
        {info && page.from === "base" && <Words {...p} info={info} mine={mine} at={at} follow={follow} />}
        {chosen?.type === "text" && mine?.what === "mark" && mine.typing && (
          <Typing mark={chosen} view={view} onChange={(c) => p.onChange(chosen, c, `text-${chosen.id}`)} onDone={() => { p.onSettle(); onPick(null); }} />
        )}
      </div>
    </>
  );
}

const LABELS: Record<MarkType, string> = {
  highlight: "Highlight", underline: "Underline", strike: "Strikethrough", ink: "Drawing", line: "Line", arrow: "Arrow", rect: "Rectangle", ellipse: "Oval",
  text: "Text", tick: "Tick", cross: "Cross", dot: "Dot", picture: "Picture", signature: "Signature", note: "Note", redact: "Black box", field: "Form field", other: "Mark",
};
export const labelOf = (t: MarkType) => LABELS[t];

const pairs = (q: number[]) => q.reduce((d, v, i) => d + (i ? (i % 2 ? " " : "L") : "") + v, "");

/** A box with one corner (0–1) dragged to a point; with ``ratio`` it keeps its shape. */
export function stretched(b: Box, [cx, cy]: Point, [x, y]: Point, ratio: number): Box {
  let [x0, y0, x1, y1] = b;
  const least = 4;
  if (cx === 0) x0 = Math.min(x, x1 - least);
  else if (cx === 1) x1 = Math.max(x, x0 + least);
  if (cy === 0) y0 = Math.min(y, y1 - least);
  else if (cy === 1) y1 = Math.max(y, y0 + least);
  if (ratio) {
    const w = Math.max(x1 - x0, (y1 - y0) * ratio);
    const h = w / ratio;
    if (cx === 0) x0 = x1 - w;
    else x1 = x0 + w;
    if (cy === 0) y0 = y1 - h;
    else y1 = y0 + h;
  }
  return [x0, y0, x1, y1];
}

type Follow = (e: RPointer, move: (to: Point, e: PointerEvent) => void, done: (moved: boolean, kept: boolean) => void) => void;
type At = (e: { clientX: number; clientY: number }) => Point;

// ------------------------------------------------------------------ pictures the page has

function Pictures(p: OverlayProps & {
  info: PageWords;
  at: At;
  follow: Follow;
  live: { n: number; box: Box } | null;
  setLive: (v: { n: number; box: Box } | null) => void;
  handle: (x: number, y: number, key: string, onDown: (e: RPointer) => void, cursor: string) => React.ReactNode;
  mine: Picked | null;
}) {
  const { info, page, view, mine } = p;
  return (
    <g>
      {info.pictures.map(({ n, box }) => {
        const c = page.pictures[n];
        if (c?.delete) return null;
        const now = p.live?.n === n ? p.live.box : (c?.box ?? box);
        const s = mapBox(view.m, now);
        const chosen = mine?.what === "picture" && mine.n === n;
        const drag = (e: RPointer, next: (to: Point) => Box) => {
          let to = now;
          p.follow(
            e,
            (q) => {
              to = next(q);
              p.setLive({ n, box: to });
            },
            (did) => {
              p.setLive(null);
              if (did) p.onPicture(n, { box: to.map((v) => +v.toFixed(2)) as Box });
            },
          );
        };
        return (
          <g key={n}>
            <rect
              x={s[0]} y={s[1]} width={s[2] - s[0]} height={s[3] - s[1]}
              className={cn("pdf-old", chosen && "is-chosen")}
              strokeWidth={1.25 / p.scale}
              pointerEvents="all"
              role="button"
              aria-label="Picture"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                p.onPick({ page: page.key, what: "picture", n });
                const start = p.at(e);
                drag(e, (q) => [now[0] + q[0] - start[0], now[1] + q[1] - start[1], now[2] + q[0] - start[0], now[3] + q[1] - start[1]]);
              }}
            />
            {chosen && ([[0, 0], [1, 0], [0, 1], [1, 1]] as Point[]).map((k) =>
              p.handle(s[0] + k[0] * (s[2] - s[0]), s[1] + k[1] * (s[3] - s[1]), k.join(), (e) => drag(e, (q) => mapBox(view.back, stretched(s, k, apply(view.m, ...q), (s[2] - s[0]) / (s[3] - s[1])))), k[0] === k[1] ? "nwse-resize" : "nesw-resize"),
            )}
          </g>
        );
      })}
    </g>
  );
}

// ------------------------------------------------------------------ words the page has

/** From a block's own upper left corner to what is seen. */
function blockMatrix(b: WordBlock, c: WordChange | undefined, view: View): Matrix {
  const a = (b.turn * Math.PI) / 180;
  const [cos, sin] = [Math.cos(a), Math.sin(a)];
  // A larger first line grows upwards: its foot stays where it was.
  const up = 0.92 * ((c?.size ?? b.size) - b.size);
  const x = b.corner[0] + (c?.dx ?? 0) - sin * up;
  const y = b.corner[1] + (c?.dy ?? 0) + cos * up;
  return mul([cos, sin, sin, -cos, x, y], view.m);
}

function wordStyle(b: WordBlock, c: WordChange | undefined, ground: string) {
  const w = wordsNow(b, c);
  const lead = (b.leading * w.size) / b.size;
  const many = b.lines.length > 1 || !!c?.width;
  const own = many ? (c?.width ?? b.w) : Math.max(b.w, ...w.text.split("\n").map((t) => measure(t, w, w.size))) + w.size * 0.6;
  // Our letters are a little wider or narrower than the PDF's: near enough to type in.
  const natural = Math.max(...b.lines.map((t) => measure(t, { font: b.font, bold: b.bold, italic: b.italic }, b.size)), 1);
  const fit = c?.font || c?.bold !== undefined ? 1 : Math.min(1.15, Math.max(0.85, b.w / natural));
  return {
    w,
    many,
    style: {
      width: own,
      fontFamily: FONTS[w.font],
      fontSize: w.size,
      lineHeight: `${lead}px`,
      fontWeight: w.bold ? 700 : 400,
      fontStyle: w.italic ? "italic" : "normal",
      color: w.color,
      textAlign: w.align,
      letterSpacing: `${((fit - 1) * w.size * 0.5).toFixed(3)}px`,
      whiteSpace: many ? ("pre-wrap" as const) : ("pre" as const),
      background: ground,
      top: 0.92 * w.size - baseline(w.font, w.size, lead),
    },
  };
}

function Words(p: OverlayProps & { info: PageWords; mine: Picked | null; at: At; follow: Follow }) {
  const { info, page, view, tool, mine } = p;
  const shown = useMemo<Record<string, unknown>>(() => {
    try {
      return Object.fromEntries((JSON.parse(p.shownWords || "[]") as { n: number }[]).map(({ n, ...c }) => [n, JSON.stringify(c)]));
    } catch {
      return {};
    }
  }, [p.shownWords]);
  return (
    <>
      {info.blocks.map((b) => {
        const c = page.words[b.n];
        const chosen = tool === "words" && mine?.what === "words" && mine.n === b.n;
        const waiting = !!c && shown[b.n] !== JSON.stringify(c);
        if (chosen) return <BlockEditor key={b.n} {...p} block={b} change={c} />;
        const out = [];
        if (waiting && !c.delete) out.push(<BlockStill key={`s${b.n}`} block={b} change={c} view={view} ground={p.ground} />);
        if (tool === "words" && !c?.delete) {
          const box = c && p.boxes[b.n] ? mapBox(view.m, p.boxes[b.n]) : null;
          out.push(
            <button
              key={b.n}
              type="button"
              data-words={b.n}
              className={cn("pdf-words", b.locked && "is-locked")}
              title={b.locked ? "These letters can't be read, so they can only be deleted" : undefined}
              aria-label={`Change: ${(c?.text ?? b.text).slice(0, 80)}`}
              style={box ? { left: box[0], top: box[1], width: box[2] - box[0], height: box[3] - box[1] } : { width: b.w, height: b.h, transform: css(blockMatrix(b, c, view)) }}
              onClick={() => p.onPick({ page: page.key, what: "words", n: b.n })}
            />,
          );
        }
        return out.length ? out : null;
      })}
    </>
  );
}

/** The changed words, until the page's own picture shows them. */
function BlockStill({ block, change, view, ground }: { block: WordBlock; change: WordChange; view: View; ground: OverlayProps["ground"] }) {
  const m = blockMatrix(block, change, view);
  const { style, w } = wordStyle(block, change, groundOf(block, view, ground));
  const { top, background, ...text } = style;
  const was = css(blockMatrix(block, undefined, view));
  return (
    <>
      <div className="pdf-cover" style={{ width: block.w, height: block.h, transform: was, background }} />
      <div className="pdf-still" style={{ transform: css(m) }}>
        <div style={{ ...text, marginTop: top }}>{w.text}</div>
      </div>
    </>
  );
}

const groundOf = (b: WordBlock, view: View, ground: OverlayProps["ground"]) => {
  const [x, y] = apply(blockMatrix(b, undefined, view), -2, b.size * 0.5);
  return ground(x, y);
};

function BlockEditor(p: OverlayProps & { block: WordBlock; change: WordChange | undefined; at: At; follow: Follow }) {
  const { block: b, change: c, view } = p;
  const area = useRef<HTMLTextAreaElement | null>(null);
  const [live, setLive] = useState<WordChange | null>(null);
  const now = live ?? c;
  const paper = useMemo(() => groundOf(b, view, p.ground), [b, view, p.ground]);
  const { style, w, many } = wordStyle(b, now, paper);
  const { top, ...text } = style;
  const tag = `words-${b.n}`;

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "0";
    el.style.height = `${el.scrollHeight}px`;
  });

  const drag = (e: RPointer, next: (from: Point, to: Point) => WordChange) => {
    const start = p.at(e);
    let to: WordChange = {};
    p.follow(
      e,
      (q) => {
        to = next(start, q);
        setLive({ ...c, ...to });
      },
      (did) => {
        setLive(null);
        if (did) p.onWords(b.n, to);
        area.current?.focus({ preventScroll: true });
      },
    );
  };
  const m = blockMatrix(b, now, view);

  return (
    <>
      <div className="pdf-cover" style={{ width: b.w, height: b.h, transform: css(blockMatrix(b, undefined, view)), background: paper }} />
      <div className="pdf-editing" data-typing="" style={{ transform: css(m), ["--px" as string]: `${1 / p.scale}px` }}>
        <button
          type="button"
          className="pdf-grip"
          aria-label="Move these words"
          title="Drag to move"
          onPointerDown={(e) => drag(e, (a, q) => ({ dx: +((c?.dx ?? 0) + q[0] - a[0]).toFixed(2), dy: +((c?.dy ?? 0) + q[1] - a[1]).toFixed(2) }))}
        >
          <GripVertical />
        </button>
        <textarea
          ref={area}
          value={w.text}
          readOnly={b.locked}
          spellCheck
          aria-label="Words on the page"
          rows={1}
          wrap={many ? "soft" : "off"}
          style={{ ...text, marginTop: top }}
          onChange={(e) => p.onWords(b.n, { text: e.target.value }, tag)}
          onBlur={p.onSettle}
        />
        {many && (
          <button
            type="button"
            className="pdf-side"
            aria-label="Change how wide the paragraph is"
            onPointerDown={(e) => {
              const turned = invert(m);
              const from = c?.width ?? b.w;
              drag(e, (a, q) => {
                const [x0] = apply(turned, ...apply(view.m, ...a));
                const [x1] = apply(turned, ...apply(view.m, ...q));
                return { width: +Math.max(b.size * 3, from + x1 - x0).toFixed(1) };
              });
            }}
          />
        )}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ typing in a text mark

function Typing({ mark, view, onChange, onDone }: { mark: Mark; view: View; onChange: (c: Partial<Mark>) => void; onDone: () => void }) {
  const area = useRef<HTMLTextAreaElement | null>(null);
  const f = frameOf(mark.box!, mark.turn ?? 0);
  const size = mark.size ?? 12;
  const font = mark.font ?? "sans";
  useEffect(() => {
    // After the click that put it down has done its part.
    const t = window.setTimeout(() => {
      area.current?.focus({ preventScroll: true });
      area.current?.setSelectionRange(area.current.value.length, area.current.value.length);
    }, 0);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div className="pdf-editing" data-typing="" style={{ transform: css(mul(f.m, view.m)) }}>
      <textarea
        ref={area}
        value={mark.text ?? (mark.lines ?? []).join("\n")}
        aria-label="Text"
        placeholder="Type here"
        rows={1}
        spellCheck
        style={{
          width: f.w + 1,
          height: f.h,
          fontFamily: FONTS[font],
          fontSize: size,
          lineHeight: LINE_HEIGHT,
          fontWeight: mark.bold ? 700 : 400,
          fontStyle: mark.italic ? "italic" : "normal",
          color: mark.color ?? "#000000",
          textAlign: mark.align === "justify" ? "left" : mark.align,
          background: mark.fill || "transparent",
          whiteSpace: "pre-wrap",
          overflow: "hidden",
        }}
        onChange={(e) => onChange(fitText(mark, { text: e.target.value }))}
        onBlur={(e) => {
          // The bar with its look belongs to the typing.
          if ((e.relatedTarget as HTMLElement | null)?.closest?.("[data-pdf-bar]")) return;
          onDone();
        }}
      />
    </div>
  );
}
