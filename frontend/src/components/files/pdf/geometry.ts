/** Places on a PDF's page. A page has its own coordinates (points, y upwards);
 *  the screen shows it cut to its view, perhaps turned, with y downwards. */

export type Box = [number, number, number, number];
export type Point = [number, number];
/** a b c d e f, as in SVG: x' = ax + cy + e, y' = bx + dy + f. */
export type Matrix = [number, number, number, number, number, number];

export interface View {
  /** Size as seen, at 100%. */
  w: number;
  h: number;
  /** From the page to what is seen. */
  m: Matrix;
  /** And back. */
  back: Matrix;
  /** 0, 90, 180 or 270, clockwise. */
  turn: number;
}

export const apply = (m: Matrix, x: number, y: number): Point => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** First ``m``, then ``n``. */
export function mul(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

export function invert([a, b, c, d, e, f]: Matrix): Matrix {
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export const normTurn = (t: number) => (((Math.round(t / 90) * 90) % 360) + 360) % 360;

export function viewOf([x0, y0, x1, y1]: Box, turn: number): View {
  const t = normTurn(turn);
  const m: Matrix =
    t === 90 ? [0, 1, 1, 0, -y0, -x0] : t === 180 ? [-1, 0, 0, 1, x1, -y0] : t === 270 ? [0, -1, -1, 0, y1, x1] : [1, 0, 0, -1, -x0, y1];
  const [w, h] = t % 180 ? [y1 - y0, x1 - x0] : [x1 - x0, y1 - y0];
  return { w, h, m, back: invert(m), turn: t };
}

export const boxOf = (...ps: Point[]): Box => [
  Math.min(...ps.map((p) => p[0])),
  Math.min(...ps.map((p) => p[1])),
  Math.max(...ps.map((p) => p[0])),
  Math.max(...ps.map((p) => p[1])),
];

export const mapBox = (m: Matrix, b: Box): Box => boxOf(apply(m, b[0], b[1]), apply(m, b[2], b[3]));

export const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** From a mark's own upright corner (upper left, y down) to the page, and its size.
 *  ``turn``: how the page was turned when the mark was put there. */
export function frameOf([x0, y0, x1, y1]: Box, turn: number): { m: Matrix; w: number; h: number } {
  const w = x1 - x0;
  const h = y1 - y0;
  switch (normTurn(turn)) {
    case 90:
      return { m: [0, 1, 1, 0, x0, y0], w: h, h: w };
    case 180:
      return { m: [-1, 0, 0, 1, x1, y0], w, h };
    case 270:
      return { m: [0, -1, -1, 0, x1, y1], w: h, h: w };
    default:
      return { m: [1, 0, 0, -1, x0, y1], w, h };
  }
}

export const css = (m: Matrix) => `matrix(${m.map((v) => +v.toFixed(5)).join(",")})`;

/** Rectangles of selected words (as seen) as one per line. */
export function joinRects(rects: Box[]): Box[] {
  const lines: Box[] = [];
  for (const r of [...rects].sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
    const high = r[3] - r[1];
    if (r[2] - r[0] < 0.5 || high < 1) continue;
    const line = lines.find((l) => {
      const shared = Math.min(l[3], r[3]) - Math.max(l[1], r[1]);
      return shared > 0.6 * Math.min(high, l[3] - l[1]) && r[0] - l[2] < 2.5 * high && l[0] - r[2] < 2.5 * high;
    });
    if (line) {
      line[0] = Math.min(line[0], r[0]);
      line[1] = Math.min(line[1], r[1]);
      line[2] = Math.max(line[2], r[2]);
      line[3] = Math.max(line[3], r[3]);
    } else lines.push([...r]);
  }
  return lines;
}

/** Fewer points for a drawn line, without changing how it looks. */
export function thin(path: number[], eps: number): number[] {
  if (path.length <= 4) return path;
  const keep = new Set([0, path.length / 2 - 1]);
  const walk = (a: number, b: number) => {
    const [ax, ay, bx, by] = [path[2 * a], path[2 * a + 1], path[2 * b], path[2 * b + 1]];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let far = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((path[2 * i] - ax) * (by - ay) - (path[2 * i + 1] - ay) * (bx - ax)) / len;
      if (d > far) [far, at] = [d, i];
    }
    if (far > eps) {
      keep.add(at);
      walk(a, at);
      walk(at, b);
    }
  };
  walk(0, path.length / 2 - 1);
  return [...keep].sort((a, b) => a - b).flatMap((i) => [path[2 * i], path[2 * i + 1]]);
}

/** The same smooth line the server draws, as an SVG path. */
export function smooth(p: number[]): string {
  const n = p.length / 2;
  if (n < 2) return `M${p[0]} ${p[1]}h0`;
  let d = `M${p[0]} ${p[1]}`;
  for (let i = 1; i < n - 1; i++) {
    d += `Q${p[2 * i]} ${p[2 * i + 1]} ${(p[2 * i] + p[2 * i + 2]) / 2} ${(p[2 * i + 1] + p[2 * i + 3]) / 2}`;
  }
  return `${d}L${p[2 * n - 2]} ${p[2 * n - 1]}`;
}

/** The two short strokes at an arrow's end, as the server draws them. */
export function arrowHead([x0, y0]: Point, [x1, y1]: Point, width: number): [Point, Point] {
  const a = Math.atan2(y1 - y0, x1 - x0);
  const n = Math.min(width * 3.2 + 4, Math.max(Math.hypot(x1 - x0, y1 - y0) * 0.6, 1));
  return [0.5, -0.5].map((s) => [x1 - n * Math.cos(a + s), y1 - n * Math.sin(a + s)]) as [Point, Point];
}
