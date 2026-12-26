/** What someone did to a PDF, as a plan about the file as it was opened: every
 *  step is a new state, so everything can be undone, and nothing touches the
 *  file until it is saved (``backend/app/files/pdfed`` carries the plan out). */
import type { Box, Point } from "./geometry";

export type MarkType =
  | "highlight" | "underline" | "strike" | "ink" | "line" | "arrow" | "rect" | "ellipse"
  | "text" | "tick" | "cross" | "dot" | "picture" | "signature" | "note" | "redact" | "field" | "other";

export interface Reply {
  author?: string;
  text: string;
  when?: string | null;
}

export type FontKind = "sans" | "serif" | "mono";
export type Align = "left" | "center" | "right" | "justify";

export interface Mark {
  id: string;
  type: MarkType;
  color?: string;
  opacity?: number;
  width?: number;
  fill?: string | null;
  turn?: number;
  /** highlight, underline, strike: a rectangle per line (or eight numbers, from other programs). */
  quads?: number[][];
  paths?: number[][];
  from?: Point;
  to?: Point;
  box?: Box;
  text?: string;
  lines?: string[];
  size?: number;
  font?: FontKind;
  bold?: boolean;
  italic?: boolean;
  align?: Align;
  /** A picture's key among the files that go along with the plan. */
  file?: string;
  /** A picture that was in the PDF already. */
  picture?: string | null;
  at?: Point;
  author?: string;
  when?: string | null;
  replies?: Reply[];
  /** Its place in the page's list, for one that was in the PDF already. */
  annot?: number;
  /** A field to fill in. */
  kind?: "text" | "check" | "choice";
  name?: string;
  multiline?: boolean;
  options?: string[];
}

export interface WordChange {
  text?: string;
  delete?: boolean;
  dx?: number;
  dy?: number;
  size?: number;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  font?: FontKind;
  align?: Align;
  width?: number;
}

export interface PictureChange {
  box?: Box;
  delete?: boolean;
  file?: string;
}

export interface ReadLine {
  text: string;
  box: number[];
}

export interface PageState {
  key: string;
  /** ``base``, ``blank`` or another document's key. */
  from: string;
  index: number;
  /** Turned by, on top of how the page is. */
  turn: number;
  /** A blank page's size. */
  size?: [number, number];
  words: Record<number, WordChange>;
  pictures: Record<number, PictureChange>;
  /** Marks of the PDF that were changed or deleted. */
  drop: number[];
  marks: Mark[];
  read?: ReadLine[];
}

export interface EditState {
  pages: PageState[];
}

let made = 0;
/** ``crypto.randomUUID`` isn't there on a plain http address. */
export const newId = (stem = "m") => `${stem}${Date.now().toString(36)}${(made++).toString(36)}`;

export const newPage = (from: string, index: number, more: Partial<PageState> = {}): PageState => ({
  key: newId("p"),
  from,
  index,
  turn: 0,
  words: {},
  pictures: {},
  drop: [],
  marks: [],
  ...more,
});

export const startState = (count: number): EditState => ({
  pages: Array.from({ length: count }, (_, i) => newPage("base", i)),
});

// ------------------------------------------------------------------ history

export interface History {
  past: EditState[];
  now: EditState;
  future: EditState[];
  /** Steps with the same tag right after each other are one (typing, a slider). */
  tag: string | null;
}

export const startHistory = (now: EditState): History => ({ past: [], now, future: [], tag: null });

export type HistoryAction =
  | { type: "do"; change: (s: EditState) => EditState; tag?: string }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "settle" }
  /** The last step never happened (a text that stayed empty). */
  | { type: "cancel" }
  | { type: "reset"; state: EditState };

const MAX_STEPS = 200;

export function historyReducer(h: History, a: HistoryAction): History {
  switch (a.type) {
    case "do": {
      const now = a.change(h.now);
      if (now === h.now) return h;
      if (a.tag && a.tag === h.tag) return { ...h, now, future: [] };
      return { past: [...h.past, h.now].slice(-MAX_STEPS), now, future: [], tag: a.tag ?? null };
    }
    case "undo":
      if (!h.past.length) return h;
      return { past: h.past.slice(0, -1), now: h.past[h.past.length - 1], future: [h.now, ...h.future], tag: null };
    case "redo":
      if (!h.future.length) return h;
      return { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1), tag: null };
    case "cancel":
      return h.past.length ? { ...h, past: h.past.slice(0, -1), now: h.past[h.past.length - 1], tag: null } : h;
    case "settle":
      return h.tag ? { ...h, tag: null } : h;
    case "reset":
      return startHistory(a.state);
  }
}

// ------------------------------------------------------------------ changes

export const onPage = (key: string, change: (p: PageState) => PageState) => (s: EditState): EditState => {
  let hit = false;
  const pages = s.pages.map((p) => {
    if (p.key !== key) return p;
    const next = change(p);
    if (next !== p) hit = true;
    return next;
  });
  return hit ? { ...s, pages } : s;
};

export const addMark = (key: string, mark: Mark) => onPage(key, (p) => ({ ...p, marks: [...p.marks, mark] }));

/** Change a mark. One that was in the PDF is left out there and becomes one of ours, with ``id``. */
export const changeMark = (key: string, mark: Mark, change: Partial<Mark>, id = mark.id) =>
  onPage(key, (p) => {
    if (p.marks.some((m) => m.id === mark.id)) {
      return { ...p, marks: p.marks.map((m) => (m.id === mark.id ? { ...m, ...change } : m)) };
    }
    if (mark.annot === undefined || p.drop.includes(mark.annot)) return p;
    const { annot, ...rest } = mark;
    return { ...p, drop: [...p.drop, annot], marks: [...p.marks, { ...rest, ...change, id }] };
  });

export const removeMark = (key: string, mark: Mark) =>
  onPage(key, (p) => {
    if (p.marks.some((m) => m.id === mark.id)) return { ...p, marks: p.marks.filter((m) => m.id !== mark.id) };
    if (mark.annot === undefined || p.drop.includes(mark.annot)) return p;
    return { ...p, drop: [...p.drop, mark.annot] };
  });

export const changeWords = (key: string, n: number, change: WordChange | null) =>
  onPage(key, (p) => {
    const words = { ...p.words };
    if (change) words[n] = { ...words[n], ...change };
    else delete words[n];
    return { ...p, words };
  });

export const changePicture = (key: string, n: number, change: PictureChange) =>
  onPage(key, (p) => ({ ...p, pictures: { ...p.pictures, [n]: { ...p.pictures[n], ...change } } }));

/** Move the pages ``keys`` in front of the page now at ``to`` (the count: to the end). */
export function movePages(keys: string[], to: number) {
  return (s: EditState): EditState => {
    const moving = new Set(keys);
    const before = s.pages.slice(0, to).filter((p) => !moving.has(p.key));
    const after = s.pages.slice(to).filter((p) => !moving.has(p.key));
    const pages = [...before, ...s.pages.filter((p) => moving.has(p.key)), ...after];
    return pages.every((p, i) => p === s.pages[i]) ? s : { ...s, pages };
  };
}

export const turnPages = (keys: string[], by: number) => (s: EditState): EditState => ({
  ...s,
  pages: s.pages.map((p) => (keys.includes(p.key) ? { ...p, turn: (((p.turn + by) % 360) + 360) % 360 } : p)),
});

export const removePages = (keys: string[]) => (s: EditState): EditState => {
  const pages = s.pages.filter((p) => !keys.includes(p.key));
  return pages.length ? { ...s, pages } : s;
};

export const insertPages = (pages: PageState[], at: number) => (s: EditState): EditState => ({
  ...s,
  pages: [...s.pages.slice(0, at), ...pages, ...s.pages.slice(at)],
});

export const copyPage = (p: PageState): PageState => ({ ...p, key: newId("p"), marks: p.marks.map((m) => ({ ...m, id: newId() })) });

// ------------------------------------------------------------------ the plan

const isEmpty = (o: object) => Object.keys(o).length === 0;

/** Does the server have to draw this page again? New marks are drawn here. */
export const isRedrawn = (p: PageState) => !isEmpty(p.words) || !isEmpty(p.pictures) || p.drop.length > 0;

const words = (p: PageState) => Object.entries(p.words).map(([n, c]) => ({ n: Number(n), ...c }));
const pictures = (p: PageState) => Object.entries(p.pictures).map(([n, c]) => ({ n: Number(n), ...c }));

/** What the server is asked to draw: the same words mean the same picture. */
export const previewPlan = (p: PageState) => ({ index: p.index, words: words(p), pictures: pictures(p), drop: [...p.drop].sort((a, b) => a - b) });

function planPage(p: PageState) {
  const marks = p.marks
    .filter((m) => m.type !== "redact" && m.type !== "field" && m.type !== "other")
    .map(({ picture: _p, annot: _a, ...m }) => m);
  return {
    from: p.from,
    index: p.index,
    ...(p.turn ? { turn: p.turn } : {}),
    ...(p.size ? { size: p.size } : {}),
    ...(isEmpty(p.words) ? {} : { words: words(p) }),
    ...(isEmpty(p.pictures) ? {} : { pictures: pictures(p) }),
    ...(p.drop.length ? { drop: p.drop } : {}),
    ...(marks.length ? { marks } : {}),
    ...(p.read ? { read: p.read } : {}),
    redact: p.marks.filter((m) => m.type === "redact").map((m) => m.box),
    fields: p.marks
      .filter((m) => m.type === "field")
      .map((m) => ({ kind: m.kind, box: m.box, name: m.name, lines: m.multiline, options: m.options, turn: m.turn })),
  };
}

export interface Finish {
  shrink?: "light" | "strong" | null;
  flatten?: boolean;
  password?: string | null;
}

export const toPlan = (pages: PageState[], finish: Finish = {}) => ({ pages: pages.map(planPage), ...finish });

/** The pictures ``pages`` need. */
export const filesOf = (pages: PageState[]) =>
  new Set(pages.flatMap((p) => [...p.marks.map((m) => m.file), ...Object.values(p.pictures).map((c) => c.file)]).filter((f): f is string => !!f));

export const hasBlack = (pages: PageState[]) => pages.some((p) => p.marks.some((m) => m.type === "redact"));

/** "page 3" / "pages 2–4, 7" — 0-based indices in, 1-based words out. */
export function describePages(indices: number[]): string {
  const sorted = [...new Set(indices)].sort((a, b) => a - b).map((i) => i + 1);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(j > i ? `${sorted[i]}–${sorted[j]}` : `${sorted[i]}`);
    i = j;
  }
  return `${sorted.length === 1 ? "page" : "pages"} ${parts.join(", ")}`;
}

/** Where a PDF is cut: one page each, every ``n`` pages, or new parts starting at the pages named. */
export function splitAt(count: number, how: { every: number } | { starts: string }): number[][] {
  let cuts: number[];
  if ("every" in how) {
    const n = Math.max(1, Math.floor(how.every) || 1);
    cuts = Array.from({ length: Math.ceil(count / n) }, (_, i) => i * n);
  } else {
    const named = (how.starts.match(/\d+/g) ?? []).map((v) => Number(v) - 1).filter((v) => v > 0 && v < count);
    cuts = [...new Set([0, ...named])].sort((a, b) => a - b);
  }
  return cuts.map((c, i) => Array.from({ length: (cuts[i + 1] ?? count) - c }, (_, k) => c + k));
}
