/** How marks look on screen: the same as the server draws them into the PDF. */
import type { ReactNode } from "react";

import { apply, arrowHead, boxOf, css, frameOf, mul, smooth, type Box, type View } from "./geometry";
import type { FontKind, Mark } from "./model";

export const LINE_HEIGHT = 1.2;

/** The fonts the server uses, by the names computers have for them or their equals. */
export const FONTS: Record<FontKind, string> = {
  sans: '"P PDF Sans", "Liberation Sans", Arial, Helvetica, sans-serif',
  serif: '"Liberation Serif", "Times New Roman", Times, serif',
  mono: '"Liberation Mono", "Courier New", Courier, monospace',
};
/** Where the letters stand in a line, in parts of their size. */
export const ASCENT: Record<FontKind, number> = { sans: 0.905, serif: 0.891, mono: 0.833 };
const DESCENT: Record<FontKind, number> = { sans: 0.212, serif: 0.216, mono: 0.3 };
export const baseline = (font: FontKind, size: number, lead: number) => (lead - (ASCENT[font] + DESCENT[font]) * size) / 2 + ASCENT[font] * size;

let asked = false;
/** Phones have no Arial; pdf.js brings its equal along. */
export function loadFonts() {
  if (asked || typeof FontFace === "undefined") return;
  asked = true;
  for (const [file, weight, style] of [["Regular", "400", "normal"], ["Bold", "700", "normal"], ["Italic", "400", "italic"], ["BoldItalic", "700", "italic"]]) {
    const f = new FontFace("P PDF Sans", `url(/pdfjs/standard_fonts/LiberationSans-${file}.ttf)`, { weight, style });
    document.fonts.add(f);
    void f.load().catch(() => document.fonts.delete(f));
  }
}

let ruler: CanvasRenderingContext2D | null = null;
export function measure(text: string, m: Pick<Mark, "font" | "bold" | "italic">, size: number): number {
  ruler ??= document.createElement("canvas").getContext("2d");
  if (!ruler) return text.length * size * 0.5;
  ruler.font = `${m.italic ? "italic " : ""}${m.bold ? "700 " : ""}100px ${FONTS[m.font ?? "sans"]}`;
  return (ruler.measureText(text).width * size) / 100;
}

/** Breaks text into the lines that fit in ``width``. */
export function wrap(text: string, m: Pick<Mark, "font" | "bold" | "italic">, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/(?<=\s)/)) {
      if (line && measure((line + word).trimEnd(), m, size) > width + 0.5) {
        out.push(line.trimEnd());
        line = "";
      }
      line += word;
      // A word longer than the line is cut.
      while (line.length > 1 && measure(line.trimEnd(), m, size) > width + 0.5) {
        let n = line.length - 1;
        while (n > 1 && measure(line.slice(0, n), m, size) > width) n--;
        out.push(line.slice(0, n));
        line = line.slice(n);
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

export const DEFAULT_COLOR: Partial<Record<Mark["type"], string>> = { highlight: "#ffd933", note: "#ffd933" };

/** A mark's own rectangle on the page. */
export function areaOf(m: Mark): Box | null {
  if (m.box) return m.box;
  if (m.at) return [m.at[0], m.at[1] - 20, m.at[0] + 20, m.at[1]];
  if (m.from && m.to) return boxOf(m.from, m.to);
  const n = (m.quads ?? m.paths ?? []).flatMap((q) => (q.length === 4 && m.quads ? [q[0], q[1], q[2], q[3]] : q));
  if (n.length < 2) return null;
  const xs = n.filter((_, i) => i % 2 === 0);
  const ys = n.filter((_, i) => i % 2 === 1);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function moved(m: Mark, dx: number, dy: number): Partial<Mark> {
  const shift = (n: number[]) => n.map((v, i) => v + (i % 2 ? dy : dx));
  if (m.box) return { box: shift(m.box) as Box };
  if (m.at) return { at: [m.at[0] + dx, m.at[1] + dy] };
  if (m.from && m.to) return { from: [m.from[0] + dx, m.from[1] + dy], to: [m.to[0] + dx, m.to[1] + dy] };
  if (m.paths) return { paths: m.paths.map(shift) };
  if (m.quads) return { quads: m.quads.map(shift) };
  return {};
}

/** Eight numbers (corners) from four or eight. */
const corners = (q: number[]) => (q.length === 8 ? q : [q[0], q[3], q[2], q[3], q[0], q[1], q[2], q[1]]);

/** ``pictures``: a file's key → an address that shows it. */
export function drawMark(m: Mark, view: View, pictures: Map<string, string>): ReactNode {
  const color = m.color ?? DEFAULT_COLOR[m.type] ?? "#000000";
  const width = m.width ?? 1.5;
  const page = css(view.m);
  const own = (box: Box) => {
    const f = frameOf(box, m.turn ?? 0);
    return { t: css(mul(f.m, view.m)), w: f.w, h: f.h };
  };
  switch (m.type) {
    case "highlight":
      return (
        <g transform={page} fill={color} style={{ mixBlendMode: "multiply" }} opacity={m.opacity}>
          {(m.quads ?? []).map((q, i) => {
            const c = corners(q);
            return <path key={i} d={`M${c[0]} ${c[1]}L${c[2]} ${c[3]}L${c[6]} ${c[7]}L${c[4]} ${c[5]}Z`} />;
          })}
        </g>
      );
    case "underline":
    case "strike":
      return (
        <g transform={page} stroke={color} opacity={m.opacity} fill="none">
          {(m.quads ?? []).map((q, i) => {
            const [ulx, uly, urx, ury, llx, lly, lrx, lry] = corners(q);
            const k = m.type === "underline" ? 0.08 : 0.42;
            const high = Math.hypot(ulx - llx, uly - lly);
            return (
              <path key={i} strokeWidth={Math.max(0.6, high * 0.06)} d={`M${llx + (ulx - llx) * k} ${lly + (uly - lly) * k}L${lrx + (urx - lrx) * k} ${lry + (ury - lry) * k}`} />
            );
          })}
        </g>
      );
    case "ink":
      return (
        <g transform={page} stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" fill="none" opacity={m.opacity}>
          {(m.paths ?? []).map((p, i) => (
            <path key={i} d={smooth(p)} />
          ))}
        </g>
      );
    case "line":
    case "arrow": {
      if (!m.from || !m.to) return null;
      const [p, q] = arrowHead(m.from, m.to, width);
      return (
        <g transform={page} stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" fill="none" opacity={m.opacity}>
          <path d={`M${m.from.join(" ")}L${m.to.join(" ")}${m.type === "arrow" ? `M${p.join(" ")}L${m.to.join(" ")}L${q.join(" ")}` : ""}`} />
        </g>
      );
    }
    case "rect":
    case "ellipse": {
      if (!m.box) return null;
      const [x0, y0, x1, y1] = m.box;
      const i = width / 2;
      const w = Math.max(0, x1 - x0 - width);
      const h = Math.max(0, y1 - y0 - width);
      const look = { stroke: color, strokeWidth: width, fill: m.fill || "none", opacity: m.opacity };
      return (
        <g transform={page}>
          {m.type === "rect" ? <rect x={x0 + i} y={y0 + i} width={w} height={h} {...look} /> : <ellipse cx={(x0 + x1) / 2} cy={(y0 + y1) / 2} rx={w / 2} ry={h / 2} {...look} />}
        </g>
      );
    }
    case "text": {
      if (!m.box) return null;
      const f = own(m.box);
      const size = m.size ?? 12;
      const font = m.font ?? "sans";
      const x = m.align === "center" ? f.w / 2 : m.align === "right" ? f.w : 0;
      return (
        <g transform={f.t} opacity={m.opacity}>
          {m.fill && <rect width={f.w} height={f.h} fill={m.fill} />}
          <text
            fill={color}
            fontSize={size}
            fontFamily={FONTS[font]}
            fontWeight={m.bold ? 700 : 400}
            fontStyle={m.italic ? "italic" : "normal"}
            textAnchor={m.align === "center" ? "middle" : m.align === "right" ? "end" : "start"}
            style={{ whiteSpace: "pre" }}
          >
            {(m.lines ?? wrap(m.text ?? "", m, size, f.w)).map((line, i) => (
              <tspan key={i} x={x} y={baseline(font, size, size * LINE_HEIGHT) + i * size * LINE_HEIGHT}>
                {line || " "}
              </tspan>
            ))}
          </text>
        </g>
      );
    }
    case "tick":
    case "cross":
    case "dot": {
      if (!m.box) return null;
      const f = own(m.box);
      const s = Math.min(f.w, f.h);
      const x = (f.w - s) / 2;
      const y = (f.h - s) / 2;
      const at = (u: number, v: number) => `${x + s * u} ${y + s * (1 - v)}`;
      return (
        <g transform={f.t} opacity={m.opacity} stroke={color} strokeWidth={s * 0.13} strokeLinecap="round" strokeLinejoin="round" fill="none">
          {m.type === "tick" ? (
            <path d={`M${at(0.16, 0.5)}L${at(0.4, 0.24)}L${at(0.84, 0.78)}`} />
          ) : m.type === "cross" ? (
            <path d={`M${at(0.2, 0.2)}L${at(0.8, 0.8)}M${at(0.2, 0.8)}L${at(0.8, 0.2)}`} />
          ) : (
            <circle cx={f.w / 2} cy={f.h / 2} r={s * 0.3} fill={color} stroke="none" />
          )}
        </g>
      );
    }
    case "picture":
    case "signature": {
      const src = (m.file && pictures.get(m.file)) || m.picture;
      if (!m.box || !src) return null;
      const f = own(m.box);
      return <image transform={f.t} href={src} width={f.w} height={f.h} preserveAspectRatio="none" opacity={m.opacity} />;
    }
    case "note": {
      if (!m.at) return null;
      const [x, y] = apply(view.m, m.at[0], m.at[1]);
      return (
        <g transform={`translate(${x} ${y})`}>
          <path d="M4.5 15L5 19L10 15H15.5Q19 15 19 11.5V4.5Q19 1 15.5 1H4.5Q1 1 1 4.5V11.5Q1 15 4.5 15Z" fill={color} stroke="rgba(0,0,0,.45)" />
          <path d="M5 5.5H15M5 9.5H12" stroke="rgba(0,0,0,.45)" />
        </g>
      );
    }
    case "redact": {
      if (!m.box) return null;
      const [x0, y0, x1, y1] = m.box;
      return (
        <g transform={page}>
          <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} fill="#000" />
        </g>
      );
    }
    case "field": {
      if (!m.box) return null;
      const f = own(m.box);
      return (
        <g transform={f.t}>
          <rect x={0.5} y={0.5} width={Math.max(0, f.w - 1)} height={Math.max(0, f.h - 1)} fill="#f5f7ff" stroke="#8f9bbd" />
          {m.kind !== "check" && (
            <text x={4} y={Math.min(f.h * 0.68, 13)} fontSize={Math.min(10, f.h * 0.6)} fill="#5b678c" fontFamily={FONTS.sans}>
              {m.name || (m.kind === "choice" ? "List" : "Text")}
            </text>
          )}
          {m.kind === "choice" && <path d={`M${f.w - 13} ${f.h / 2 - 2}l3.5 4 3.5-4`} stroke="#5b678c" fill="none" />}
        </g>
      );
    }
    default:
      return null;
  }
}

/** A text mark after a change: its lines, and as tall as they are. Its upper left corner stays. */
export function fitText(m: Mark, change: Partial<Mark>, width?: number): Partial<Mark> {
  const next = { ...m, ...change };
  if (!next.box) return change;
  const f = frameOf(next.box, next.turn ?? 0);
  const size = next.size ?? 12;
  const w = Math.max(size, width ?? f.w);
  const text = next.text ?? (next.lines ?? []).join("\n");
  const lines = wrap(text, next, size, w);
  return { ...change, text, lines, box: boxOf(apply(f.m, 0, 0), apply(f.m, w, Math.max(1, lines.length) * size * LINE_HEIGHT)) };
}
