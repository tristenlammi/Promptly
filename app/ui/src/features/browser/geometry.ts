/** Left, top, right, bottom. */
export type Area = [number, number, number, number];

/** The room between two pages side by side. */
export const GAP = 8;
/** No page gets narrower than this by dragging. */
export const NARROWEST = 260;

const round = (a: Area): Area => a.map(Math.round) as Area;

/** `all` without `holes`, in pieces that do not overlap. */
export function without(all: Area, holes: Area[]): Area[] {
  const cuts = holes.filter(([l, t, r, b]) => r > l && b > t);
  const ys = [...new Set([all[1], all[3], ...cuts.flatMap(([, t, , b]) => [t, b])])].filter((y) => y >= all[1] && y <= all[3]).sort((a, b) => a - b);
  const out: Area[] = [];
  for (let i = 0; i + 1 < ys.length; i++) {
    const [top, bottom] = [ys[i]!, ys[i + 1]!];
    let x = all[0];
    for (const [l, , r] of cuts.filter(([, t, , b]) => t <= top && b >= bottom).sort((a, b) => a[0] - b[0])) {
      if (l > x) out.push([x, top, Math.min(l, all[2]), bottom]);
      x = Math.max(x, r);
    }
    if (x < all[2]) out.push([x, top, all[2], bottom]);
  }
  return out;
}

/** The little squares in a page's corners where the app draws the rounding. */
export function corners([l, t, r, b]: Area, size: number): Area[] {
  return [
    [l, t, l + size, t + size],
    [r - size, t, r, t + size],
    [l, b - size, l + size, b],
    [r - size, b - size, r, b],
  ];
}

/** Where pages with these shares lie, from left to right. */
export function columns([l, t, r, b]: Area, sizes: number[]): Area[] {
  const room = r - l - GAP * (sizes.length - 1);
  const all = sizes.reduce((a, s) => a + s, 0) || 1;
  let x = l;
  return sizes.map((s) => {
    const w = (room * s) / all;
    const one: Area = [x, t, x + w, b];
    x += w + GAP;
    return one;
  });
}

/** The shares after the line behind page `at` was dragged by `dx`. */
export function dragged(sizes: number[], at: number, dx: number, width: number): number[] {
  const room = width - GAP * (sizes.length - 1);
  const least = Math.min(NARROWEST / room, 1 / sizes.length);
  const both = sizes[at]! + sizes[at + 1]!;
  const left = Math.max(least, Math.min(both - least, sizes[at]! + dx / room));
  return sizes.map((s, i) => (i === at ? left : i === at + 1 ? both - left : s));
}

/** Which place a tab dropped at `x` gets among the pages that are there. */
export function slot(x: number, panes: Area[]): number {
  return panes.filter(([l, , r]) => (l + r) / 2 < x).length;
}

export function scaled(a: Area, by: number): Area {
  return round(a.map((v) => v * by) as Area);
}

/** What lies outside the rounding at the corners of `a`, line by line, `r` round. */
export function outside([l, t, rt, b]: Area, r: number): Area[] {
  return Array.from({ length: r }, (_, y) => {
    const gap = r - Math.sqrt(r * r - (r - y - 0.5) ** 2);
    const lines: Area[] = [
      [l, t + y, l + gap, t + y + 1],
      [rt - gap, t + y, rt, t + y + 1],
      [l, b - y - 1, l + gap, b - y],
      [rt - gap, b - y - 1, rt, b - y],
    ];
    return lines;
  }).flat();
}
