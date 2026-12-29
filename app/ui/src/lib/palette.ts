/**
 * The themes: every colour a side of Promptly wears, from a handful.
 *
 * This file is in the app twice, word for word: `app/ui/src/lib/palette.ts` (Projects and the
 * Browser) and `frontend/src/theme/palette.ts` (Promptly itself). `palette.test.ts` in the first
 * holds them to it. It knows nothing of either's names for its colours.
 *
 * A theme says three things for light and for dark: what lies at the back, what the panels on it
 * are, and the accent. The rest follows, and is moved until it can be read: whatever is chosen, words
 * have the contrast they need. "promptly" is the look the style sheets have by themselves.
 */

export type Mode = "light" | "dark";

/** What a person chose by hand. */
export interface Own {
  accent: string;
  light: { back: string; panel: string };
  dark: { back: string; panel: string };
}

export interface Colours {
  /** One of `THEMES`, or "own". */
  name: string;
  own?: Own;
}

export interface Roles {
  back: string;
  panel: string;
  /** What lies behind the panels, at the window's edge. */
  frame: string;
  /** Insets on a panel, and stronger ones. */
  inset: string;
  inset2: string;
  /** Menus and dialogs. */
  over: string;
  fg: string;
  fgMuted: string;
  fgSubtle: string;
  fgDisabled: string;
  /** Lines and scroll bars, without how strong they are: "122 105 95". */
  line: string;
  accent: string;
  accentHover: string;
  accentText: string;
  /** Without how strong it is. */
  accentRgb: string;
}

type Lch = [l: number, c: number, h: number];
interface Preset {
  id: string;
  label: string;
  /** What the greys lean to: hue, and how much of it. Not there: as the style sheets have it. */
  grey?: [h: number, c: number];
  accent?: Lch;
  /** Black at the back when it is dark, and plain white when it is light. */
  black?: true;
}

export const THEMES: Preset[] = [
  { id: "promptly", label: "Promptly" },
  { id: "graphite", label: "Graphite", grey: [260, 0.002], accent: [0.62, 0.13, 258] },
  { id: "midnight", label: "Midnight", grey: [60, 0.004], accent: [0.672, 0.131, 38.8], black: true },
  { id: "ocean", label: "Ocean", grey: [245, 0.022], accent: [0.62, 0.13, 240] },
  { id: "forest", label: "Forest", grey: [150, 0.018], accent: [0.6, 0.1, 152] },
  { id: "plum", label: "Plum", grey: [320, 0.02], accent: [0.62, 0.14, 325] },
  { id: "rose", label: "Rose", grey: [10, 0.016], accent: [0.64, 0.15, 8] },
  { id: "slate", label: "Slate", grey: [215, 0.016], accent: [0.6, 0.09, 195] },
];

export const PLAIN: Colours = { name: "promptly" };

/** What the style sheets have, for the pictures of it and to begin one's own from. */
const PROMPTLY: Own = { accent: "#d97757", light: { back: "#faf9f7", panel: "#ffffff" }, dark: { back: "#1c1917", panel: "#27231e" } };

// ---- colour ---------------------------------------------------------------------------------------------

const line = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const curve = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const clamp = (v: number, from: number, to: number) => Math.min(to, Math.max(from, v));

function rgbOf(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toLch(hex: string): Lch {
  const [r, g, b] = rgbOf(hex).map((v) => line(v / 255)) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const k = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(a, k), ((Math.atan2(k, a) * 180) / Math.PI + 360) % 360];
}

/** As strong as the screen can show it, and never another hue or lightness than asked for. */
function toHex([l, c, h]: Lch): string {
  const at = (c: number) => {
    const [a, b] = [c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];
    const [x, y, z] = [(l + 0.3963377774 * a + 0.2158037573 * b) ** 3, (l - 0.1055613458 * a - 0.0638541728 * b) ** 3, (l - 0.0894841775 * a - 1.291485548 * b) ** 3];
    return [4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z, -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z, -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z];
  };
  let rgb = at(c);
  for (let k = c; rgb.some((v) => v < -0.0005 || v > 1.0005) && k > 0; k -= 0.004) rgb = at(Math.max(0, k));
  return `#${rgb.map((v) => Math.round(clamp(curve(clamp(v, 0, 1)), 0, 1) * 255).toString(16).padStart(2, "0")).join("")}`;
}

function light(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((v) => line(v / 255)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Lighter or darker until it can be read on all of these. */
function readable(from: Lch, on: string[], least: number, dark: boolean): string {
  let [l] = from;
  for (let i = 0; i < 60; i++) {
    const hex = toHex([l, from[1], from[2]]);
    if (on.every((o) => contrast(hex, o) >= least)) return hex;
    l = clamp(l + (dark ? 0.012 : -0.012), 0, 1);
  }
  return dark ? "#ffffff" : "#000000";
}

// ---- themes ---------------------------------------------------------------------------------------------

const preset = (name: string) => THEMES.find((t) => t.id === name);

/** The three colours of a theme, to show it by. */
export function threeOf(colours: Colours, mode: Mode): { back: string; panel: string; frame: string; accent: string } {
  const r = roles(colours, mode);
  if (r) return { back: r.back, panel: r.panel, frame: r.frame, accent: r.accent };
  return { ...PROMPTLY[mode], frame: mode === "dark" ? "#141110" : "#efece7", accent: PROMPTLY.accent };
}

/** Where one's own begins: with the look one has. */
export function ownFrom(colours: Colours): Own {
  if (colours.name === "own" && colours.own) return colours.own;
  const [l, d] = [threeOf(colours, "light"), threeOf(colours, "dark")];
  return { accent: l.accent, light: { back: l.back, panel: l.panel }, dark: { back: d.back, panel: d.panel } };
}

const HEX = /^#[0-9a-f]{6}$/;
const hexOr = (v: unknown, or: string) => (typeof v === "string" && HEX.test(v.toLowerCase()) ? v.toLowerCase() : or);

/** What was kept, or came from somewhere else: only what is known of it, or the plain look. */
export function coloursOf(v: unknown): Colours {
  const had = (v && typeof v === "object" ? v : {}) as { name?: unknown; own?: Partial<Record<keyof Own, unknown>> };
  const o = had.own && typeof had.own === "object" ? had.own : null;
  const two = (v: unknown, or: { back: string; panel: string }) => {
    const t = (v && typeof v === "object" ? v : {}) as { back?: unknown; panel?: unknown };
    return { back: hexOr(t.back, or.back), panel: hexOr(t.panel, or.panel) };
  };
  const own: Own | undefined = o ? { accent: hexOr(o.accent, PROMPTLY.accent), light: two(o.light, PROMPTLY.light), dark: two(o.dark, PROMPTLY.dark) } : undefined;
  if (had.name === "own" && own) return { name: "own", own };
  const name = typeof had.name === "string" && preset(had.name) ? had.name : "promptly";
  // Kept beside it, so that going back to one's own finds it as it was.
  return own ? { name, own } : { name };
}

/** All of a theme's colours. `null`: the style sheets have them already. */
export function roles(colours: Colours, mode: Mode): Roles | null {
  const dark = mode === "dark";
  let back: Lch, panel: Lch, accent: Lch, frame: Lch;
  if (colours.name === "own" && colours.own) {
    const o = colours.own;
    // A light look stays light and a dark one dark, or half of what lies on it could not be read.
    const hold = ([l, c, h]: Lch): Lch => [dark ? clamp(l, 0, 0.36) : clamp(l, 0.86, 1), Math.min(c, dark ? 0.09 : 0.06), h];
    back = hold(toLch(o[mode].back));
    panel = hold(toLch(o[mode].panel));
    accent = toLch(o.accent);
    accent = [clamp(accent[0], 0.45, 0.7), accent[1], accent[2]];
    // White words lie on it.
    while (accent[0] > 0.45 && contrast("#ffffff", toHex(accent)) < 3) accent = [accent[0] - 0.01, accent[1], accent[2]];
    frame = [clamp(back[0] - (dark ? 0.04 : 0.055), 0, 1), dark ? back[1] : Math.max(back[1], panel[1]) * 1.4, back[2]];
  } else {
    const t = preset(colours.name);
    if (!t?.grey || !t.accent) return null;
    const [h, c] = t.grey;
    accent = t.accent;
    if (t.black && dark) [back, panel, frame] = [[0, 0, h], [0.17, c, h], [0, 0, h]];
    else if (t.black) [back, panel, frame] = [[1, 0, h], [0.985, 0, h], [0.955, 0, h]];
    else if (dark) [back, panel, frame] = [[0.205, c, h], [0.255, c, h], [0.165, c, h]];
    else [back, panel, frame] = [[0.982, c * 0.35, h], [1, 0, h], [0.925, c * 1.1, h]];
  }
  // What the greys lean to, also where the panels are plain white.
  const lean: Lch = back[1] >= panel[1] ? back : panel;
  const [c, h] = [Math.max(lean[1], frame[1]), lean[1] > 0.0005 ? lean[2] : frame[2]];
  const step = (n: number, strong: number): Lch => [clamp(panel[0] + (dark ? n : -n), 0, 1), dark ? Math.max(panel[1], 0) : c * strong, h];
  const [inset, inset2] = [toHex(step(dark ? 0.03 : 0.04, 0.6)), toHex(step(dark ? 0.06 : 0.068, 0.8))];
  const on = [toHex(back), toHex(panel), inset];
  const edge = toHex([dark ? 0.68 : 0.54, Math.min(c, 0.03), h]);
  const accentHex = toHex(accent);
  return {
    back: on[0]!,
    panel: on[1]!,
    frame: toHex(frame),
    inset,
    inset2,
    over: dark ? toHex(step(0.015, 0)) : on[1]!,
    fg: readable([dark ? 0.965 : 0.21, Math.min(c * 0.4, 0.012), h], [...on, inset2], 7, dark),
    fgMuted: readable([dark ? 0.72 : 0.5, Math.min(c, 0.03), h], [...on, inset2], 4.6, dark),
    fgSubtle: readable([dark ? 0.63 : 0.57, Math.min(c, 0.03), h], on.slice(0, 2), 4.5, dark),
    fgDisabled: toHex([dark ? 0.46 : 0.76, Math.min(c, 0.02), h]),
    line: rgbOf(edge).join(" "),
    accent: accentHex,
    accentHover: toHex([accent[0] + (dark ? 0.05 : -0.07), accent[1], accent[2]]),
    accentText: readable([dark ? Math.max(accent[0], 0.7) : Math.min(accent[0], 0.52), accent[1], accent[2]], on, 4.5, dark),
    accentRgb: rgbOf(accentHex).join(" "),
  };
}
