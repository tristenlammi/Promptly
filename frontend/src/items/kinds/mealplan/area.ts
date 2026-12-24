/*
 * A recipe shown for the person reading it: oven temperatures, weights,
 * cups and spoons in what they use at home.
 *
 * What's stored is always what the recipe said. Everything here works on a
 * copy for the screen, by fixed rules (no AI), so the same recipe always
 * reads the same way, and "As written" is one tap away.
 *
 *   areaFor()           what this person cooks with (from their account)
 *   sourceArea()        what the recipe was written in (its site, its own units)
 *   convertText()       a step or note: "350°F" → "180°C (160°C fan)"
 *   convertIngredient() one ingredient line, scaled
 *
 * A number is only touched when a temperature or measure is written next to
 * it. Oven models, years, counts and times are left alone.
 */
import { ingredientKey, normalize, singular } from "./foods";
import FOODS from "./foods.json";
import type { Ingredient } from "./types";
import { UNITS, fmtFraction, fmtNumber, roundFraction, roundMetric, scaleIngredient } from "./units";

export type AreaSystem = "metric" | "imperial";

export interface Area {
  system: AreaSystem;
  /** ISO country, or null when we can't tell. */
  country: string | null;
  /** What a cup and spoons hold here, in ml. */
  cup: number;
  tbsp: number;
  tsp: number;
  /** Give the fan-oven setting beside °C, and gas marks. */
  fan: boolean;
  gas: boolean;
}

export interface Source {
  /** null = the recipe doesn't say. */
  system: AreaSystem | null;
  country: string | null;
  /** null = read the reader's own cups and spoons. */
  cup: number | null;
  tbsp: number | null;
  tsp: number | null;
}

/* ------------------------------------------------------------ the reader */

const US_SIZES = { cup: 236.588, tbsp: 14.7868, tsp: 4.92892 };
const METRIC_SIZES = { cup: 250, tbsp: 15, tsp: 5 };
const sizesOf = (country: string | null) => (country === "US" ? US_SIZES : country === "AU" ? { ...METRIC_SIZES, tbsp: 20 } : METRIC_SIZES);

const PLACES: [string, RegExp, RegExp][] = [
  ["AU", /\baustralia\b/g, /^Australia\//],
  ["NZ", /\bnew zealand\b|\baotearoa\b/g, /^Pacific\/(Auckland|Chatham)$|^NZ/],
  ["GB", /\bunited kingdom\b|\buk\b|\bengland\b|\bscotland\b|\bwales\b(?! st)|\bnorthern ireland\b|\bgreat britain\b/g, /^Europe\/London$|^GB/],
  ["IE", /(?<!northern )\bireland\b/g, /^Europe\/Dublin$/],
  ["CA", /\bcanada\b/g, /^America\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina|Montreal)$|^Canada\//],
  [
    "US",
    /\bunited states\b|\busa\b|\bus\b|\bamerica\b/g,
    /^America\/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Detroit|Anchorage|Boise|Juneau|Adak|Indiana\/.+|Kentucky\/.+|North_Dakota\/.+)$|^Pacific\/Honolulu$|^US\//,
  ],
];
export const COUNTRY_NAME: Record<string, string> = { AU: "Australia", NZ: "New Zealand", GB: "the UK", IE: "Ireland", CA: "Canada", US: "the US" };

export function countryOf(location?: string | null, timezone?: string | null): string | null {
  const loc = normalize((location || "").replace(/new south wales/gi, " ")); // NSW isn't Wales
  let best: [number, string] | null = null;
  for (const [code, name] of PLACES) for (const m of loc.matchAll(name)) if (!best || m.index > best[0]) best = [m.index, code];
  if (best) return best[1];
  // A place we don't have a rule for still beats the time zone's guess.
  if (loc.includes(" ") && /,/.test(location || "") && !timezone) return null;
  for (const [code, , zone] of PLACES) if (timezone && zone.test(timezone)) return code;
  return null;
}

/** The reader's kitchen. ``units`` is what they chose (account, or this
 *  app's own switch for its owner); without one, their country decides. */
export function areaFor(who: { units?: AreaSystem | null; location?: string | null; timezone?: string | null }): Area {
  const country = countryOf(who.location, who.timezone);
  const system: AreaSystem = who.units ?? (country === "US" ? "imperial" : "metric");
  return inSystem({ country, system, ...METRIC_SIZES, fan: false, gas: false }, system);
}

/** The same person, reading in the other system ("Metric" / "US" switch). */
export function inSystem(area: Area, system: AreaSystem): Area {
  const { country } = area;
  const sizes = system === "imperial" ? (country && country !== "US" ? sizesOf(country) : US_SIZES) : country === "US" ? METRIC_SIZES : sizesOf(country);
  const metric = system === "metric";
  return { country, system, ...sizes, fan: metric && country !== "US", gas: metric && country === "GB" };
}

/** "°C, 250 ml cups, 20 ml tablespoons" */
export function describeArea(a: Area): string {
  const cup = Math.round(a.cup);
  return a.system === "metric" ? `°C, grams and ml, ${cup} ml cups, ${Math.round(a.tbsp)} ml tablespoons` : `°F, ounces and pounds, ${cup} ml cups, ${Math.round(a.tbsp)} ml tablespoons`;
}

/* ------------------------------------------------------------ the recipe */

const SITES: [RegExp, string][] = [
  [/(^|\.)(allrecipes|foodnetwork|seriouseats|epicurious|bonappetit|kingarthurbaking|simplyrecipes|thekitchn|delish|budgetbytes|sallysbakingaddiction|food52|americastestkitchen|bettycrocker|pillsbury|tasteofhome|eatingwell|cooking\.nytimes|thepioneerwoman)\.com$/, "US"],
  [/(^|\.)food\.com$|(^|\.)tasty\.co$/, "US"],
  [/(^|\.)(bbcgoodfood|jamieoliver|nigella|maryberry)\.com$/, "GB"],
  [/\.au$/, "AU"],
  [/\.nz$/, "NZ"],
  [/\.uk$/, "GB"],
  [/\.ie$/, "IE"],
  [/\.ca$/, "CA"],
];
const US_WORDS = /\b(all[- ]purpose flour|kosher salt|confectioners'?|powdered sugar|heavy cream|half[- ]and[- ]half|cilantro|scallions?|broil(?:er)?|sticks? (?:of )?(?:unsalted |salted )?butter|graham crackers?)\b/i;
const LOCAL_WORDS = /\b(plain flour|self[- ]raising|caster sugar|icing sugar|bicarb(?:onate)?|cornflour|double cream|thickened cream|gas mark|fan[- ]forced)\b/i;

type SourceRecipe = { source_url?: string; steps: string[]; notes?: string; ingredients: Pick<Ingredient, "unit" | "item" | "note">[] };

export function sourceArea(r: SourceRecipe): Source {
  let country: string | null = null;
  try {
    const host = new URL(r.source_url || "").hostname.toLowerCase();
    country = SITES.find(([re]) => re.test(host))?.[1] ?? null;
  } catch {
    /* no link */
  }
  const text = [...r.steps, r.notes ?? "", ...r.ingredients.map((i) => `${i.item} ${i.note}`)].join("\n");
  const inF = /\d\s*(?:°|º|˚|degrees?)?\s*F\b/.test(text);
  const inC = /\d\s*(?:°|º|˚|degrees?)?\s*C\b/.test(text);
  const units = new Set(r.ingredients.map((i) => i.unit));
  const oz = ["oz", "lb", "floz", "pint", "quart", "stick"].some((u) => units.has(u));
  const grams = ["g", "kg", "ml", "l", "dl", "cl"].some((u) => units.has(u));
  if (!country && !LOCAL_WORDS.test(text)) {
    if (US_WORDS.test(text) || (inF && !inC) || (oz && !grams && !inC)) country = "US";
  }
  const system: AreaSystem | null = country ? (country === "US" ? "imperial" : "metric") : (inC && !inF) || grams ? "metric" : null;
  return { country, system, ...(country ? sizesOf(country) : { cup: null, tbsp: null, tsp: null }) };
}

/* ----------------------------------------------------------- what weighs what */

// Grams in a US cup (King Arthur Baking's ingredient weight chart, rounded),
// for the dry things people weigh. Anything not here stays in cups.
const CUP_GRAMS: Record<string, number> = {
  "flour": 120, "plain flour": 120, "all purpose flour": 120, "self raising flour": 120, "self rising flour": 120, "bread flour": 120, "cake flour": 120,
  "strong flour": 120, "strong white flour": 120, "strong bread flour": 120, "wholemeal flour": 115, "whole wheat flour": 115,
  "almond flour": 96, "almond meal": 96, "ground almond": 96, "coconut flour": 128, "rice flour": 142, "cornflour": 112, "cornstarch": 112, "corn starch": 112,
  "sugar": 200, "white sugar": 200, "granulated sugar": 200, "caster sugar": 200, "superfine sugar": 200,
  "brown sugar": 213, "light brown sugar": 213, "dark brown sugar": 213,
  "icing sugar": 113, "powdered sugar": 113, "confectioners sugar": 113, "confectioners' sugar": 113,
  "butter": 227, "peanut butter": 270, "cream cheese": 227, "yogurt": 227, "yoghurt": 227, "greek yogurt": 227, "greek yoghurt": 227, "natural yoghurt": 227, "sour cream": 227,
  "cocoa": 84, "cocoa powder": 84, "oat": 90, "rolled oat": 90, "quick oat": 90, "old fashioned oat": 90, "old fashioned rolled oat": 90,
  "rice": 190, "white rice": 190, "basmati rice": 190, "jasmine rice": 190, "long grain rice": 190, "arborio rice": 190,
  "chocolate chip": 170, "panko": 50, "panko breadcrumb": 50, "sultana": 149, "raisin": 149,
};
// Weighed in grams, measured by the spoon in the US.
const SPOON_GRAMS: Record<string, number> = {
  "salt": 288, "sea salt": 288, "table salt": 288, "fine salt": 288, "fine sea salt": 288, "baking powder": 192, "baking soda": 288, "bicarbonate of soda": 288, "bicarb soda": 288, "bicarb": 288,
  "yeast": 149, "dried yeast": 149, "dry yeast": 149, "instant yeast": 149, "active dry yeast": 149, "instant dried yeast": 149, "fast action dried yeast": 149,
};
const PLAIN_WORDS = new Set([
  ...FOODS.prep_words, "unsalted", "salted", "cold", "warm", "hot", "boiling", "lukewarm", "soft", "softened", "melted", "sifted", "packed", "fine", "extra", "good", "quality", "unsweetened", "dark", "semisweet",
  "milk", "full", "fat", "low", "reduced", "skim", "whole", "chilled", "iced", "room", "temperature", "the", "of", "more", "remaining", "reserved", "additional", "uncooked", "raw", "firmly", "lightly", "level", "heaped", "each", "white",
  "chicken", "beef", "vegetable", "fish", "red", "dry", "orange", "apple", "lemon", "lime", "tomato", "olive", "canola", "sunflower", "neutral", "virgin", "coconut", "sesame", "peanut", "rice", "cider", "wine", "balsamic", "soy", "oyster", "maple", "golden", "almond", "oat",
]);
const LIQUIDS = [...new Set([...Object.keys(FOODS.liquids), ...FOODS.fluid_oz])].map((k) => normalize(k)).sort((a, b) => b.length - a.length);
const words = (s: string) => normalize(s.replace(/\([^)]*\)/g, " ").split(",")[0]).split(" ").filter(Boolean);

/** The name in ``table`` that ``item`` is, when every other word in it only
 *  describes it: "cold unsalted butter" is butter, "butter beans" and
 *  "apple butter" aren't. */
function named(item: string, table: Record<string, number>, plain: (w: string) => boolean): number | null {
  const w = words(item);
  if (!w.length) return null;
  w[w.length - 1] = singular(w[w.length - 1]);
  for (let n = 0; n < w.length; n++) {
    const hit = table[w.slice(n).join(" ")];
    if (hit !== undefined) return w.slice(0, n).every(plain) ? hit : null;
  }
  return null;
}
// Words that make a different food of a dry one ("rice flour", "coconut sugar").
const FOOD_WORDS = new Set(["chicken", "beef", "vegetable", "fish", "orange", "apple", "lemon", "lime", "tomato", "olive", "coconut", "sesame", "peanut", "rice", "cider", "wine", "soy", "oyster", "maple", "golden", "almond", "oat", "balsamic", "canola", "sunflower", "milk", "red"]);
const dry = (w: string) => PLAIN_WORDS.has(w) && !FOOD_WORDS.has(w);

/** Grams per ml, or null when it isn't something we know the weight of. */
export function gramsPerMl(item: string, spoons = false): number | null {
  const g = named(item, CUP_GRAMS, dry) ?? (spoons ? named(item, SPOON_GRAMS, dry) : null);
  return g === null ? null : g / US_SIZES.cup;
}

export function isLiquid(item: string): boolean {
  const w = words(item);
  if (!w.length || /\b(powder|paste|solids?|chocolate|cube|zest|cheese|sour|cream of)\b/.test(w.join(" "))) return false;
  w[w.length - 1] = singular(w[w.length - 1]);
  const s = w.join(" ");
  return LIQUIDS.some((l) => s === l || (s.endsWith(` ${l}`) && s.slice(0, -l.length).trim().split(" ").every((x) => PLAIN_WORDS.has(x))));
}

/* ------------------------------------------------------------- rounding */

interface Amount {
  qty: number;
  unit: string;
}

const near = (x: number, to: number) => Math.abs(x - to) <= to * 0.06;
const step = (x: number, by: number) => Math.round(x / by) * by;

/** ml in measuring cups and spoons that exist. */
function inCups(ml: number, a: { cup: number; tbsp: number; tsp: number }): Amount {
  const cups = ml / a.cup;
  if (cups >= 0.23) {
    const c = roundFraction(cups);
    if (cups >= 1 || near(c, cups)) return { qty: c, unit: "cup" };
  }
  return inSpoons(ml, a);
}

function inSpoons(ml: number, a: { tbsp: number; tsp: number }): Amount {
  const tbsp = ml / a.tbsp;
  const half = step(tbsp, 0.5);
  if (half >= 1 && near(half, tbsp)) return { qty: half, unit: "tbsp" };
  const tsp = ml / a.tsp;
  if (tsp <= 4.3) return { qty: tsp < 1 ? roundFraction(tsp, true) : Math.max(1, step(tsp, 0.5)), unit: "tsp" };
  return { qty: half, unit: "tbsp" };
}

const inGrams = (g: number): Amount => (g >= 1000 ? { qty: step(g / 1000, 0.05), unit: "kg" } : { qty: g >= 10 && g < 250 ? step(g, 5) : roundMetric(g), unit: "g" });
const inMl = (ml: number): Amount => (ml >= 1000 ? { qty: step(ml / 1000, 0.05), unit: "l" } : { qty: ml >= 100 ? step(ml, 10) : ml >= 10 ? step(ml, 5) : roundMetric(ml), unit: "ml" });
function inOunces(g: number): Amount {
  if (g >= 450) return { qty: step(g / 453.592, 0.25), unit: "lb" };
  const oz = g / 28.3495;
  return { qty: oz < 4 ? Math.max(0.25, step(oz, 0.25)) : oz < 10 ? step(oz, 0.5) : Math.round(oz), unit: "oz" };
}

/** ``x`` of ``unit`` the way ``like`` was rounded (the top of a range). */
function likeUnit(base: number, like: string, a: Area): number {
  if (like === "g" || like === "ml") return base >= 100 ? step(base, 10) : base >= 10 ? step(base, 5) : roundMetric(base);
  if (like === "kg" || like === "l") return step(base / 1000, 0.05);
  if (like === "oz") return step(base / 28.3495, 0.5);
  if (like === "lb") return step(base / 453.592, 0.25);
  if (like === "cup") return roundFraction(base / a.cup);
  if (like === "tbsp") return step(base / a.tbsp, 0.5);
  return roundFraction(base / a.tsp, true);
}

/** An amount in the reader's measures, or null when it should stay as it is. */
function convertAmount(qty: number, unit: string, item: string, a: Area, src: Source): (Amount & { perBase: number }) | null {
  const def = UNITS[unit];
  if (!def) {
    // A US stick of butter is 113 g; nobody else sells it that way.
    if (unit === "stick" && a.system === "metric" && gramsPerMl(item) !== null && /butter/i.test(item)) return { ...inGrams(qty * 113.4), perBase: 113.4 };
    return null;
  }
  const [dim, factor, , , own] = def;
  if (dim === "mass") {
    if (own === a.system) return null;
    const g = qty * factor;
    if (a.system === "metric") return { ...inGrams(g), perBase: factor };
    const d = gramsPerMl(item, true);
    if (d !== null) return { ...inCups(g / d, a), perBase: factor / d };
    if (g < 15) return null; // too little for an ounce scale: the grams are clearer
    return { ...inOunces(g), perBase: factor };
  }
  if (own === "metric") {
    if (a.system === "metric") return null;
    return { ...inCups(qty * factor, a), perBase: factor };
  }
  if (unit === "tsp" || unit === "tbsp") {
    const size = src[unit] ?? a[unit];
    const ml = qty * size;
    if (a.system === "metric" && ml >= 14 && gramsPerMl(item) !== null && /butter$/i.test(item.trim()) && src.country === "US") return { ...inGrams(ml * gramsPerMl(item)!), perBase: size * gramsPerMl(item)! };
    if (near(size, a[unit])) return null;
    return { ...inSpoons(ml, a), perBase: size };
  }
  // Cups, pints, quarts, gallons, fluid ounces.
  const size = unit === "cup" ? (src.cup ?? a.cup) : factor;
  const ml = qty * size;
  if (a.system === "imperial") return null; // cups differ by a spoonful at most
  if (unit === "cup" && src.system !== "imperial") return null; // written in the reader's own kind of cup
  if (isLiquid(item)) return { ...inMl(ml), perBase: size };
  const d = gramsPerMl(item);
  if (d !== null) return { ...inGrams(ml * d), perBase: size * d };
  if (unit === "cup") return null;
  if (unit === "floz") return { ...inMl(ml), perBase: size };
  return { ...inCups(ml, a), perBase: size };
}

function fmtAmount(qty: number, unit: string, max?: number | null): string {
  const metric = UNITS[unit]?.[4] === "metric";
  const f = metric ? fmtNumber : fmtFraction;
  const n = max && max > qty ? `${f(qty)}–${f(max)}` : f(qty);
  const many = (max ?? qty) > 1 + 1e-9;
  return `${n} ${UNITS[unit] ? UNITS[unit][many ? 3 : 2] : unit}`;
}

/* --------------------------------------------------------------- numbers */

const GLYPH: Record<string, number> = { "½": 0.5, "⅓": 1 / 3, "⅔": 2 / 3, "¼": 0.25, "¾": 0.75, "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875 };
const G = "[½⅓⅔¼¾⅛⅜⅝⅞]";
const NUM = `(?:\\d+\\s+\\d\\/\\d|\\d\\/\\d|\\d+\\s?${G}|\\d+(?:\\.\\d+)?|${G})`;
const TO = "\\s*(?:-|–|—|to)\\s*";

function num(s: string): number {
  const t = s.trim();
  const m = /^(?:(\d+)\s+)?(\d)\/(\d)$/.exec(t);
  if (m) return Number(m[1] ?? 0) + Number(m[2]) / Number(m[3]);
  const g = /^(\d+)?\s?([½⅓⅔¼¾⅛⅜⅝⅞])$/.exec(t);
  if (g) return Number(g[1] ?? 0) + GLYPH[g[2]];
  return Number(t);
}

interface Span {
  from: number;
  to: number;
  text: string;
}

/* ---------------------------------------------------------- temperatures */

type Range = [number, number | null];
interface Heat {
  c?: Range;
  f?: Range;
  fanC?: Range;
  fanF?: Range;
  gas?: number;
}

// What the dials say beside each other in cookbooks.
const F_TO_C: Record<number, number> = { 225: 110, 250: 120, 275: 140, 300: 150, 325: 160, 350: 180, 375: 190, 400: 200, 425: 220, 450: 230, 475: 240, 500: 260 };
const C_TO_F: Record<number, number> = { 110: 225, 120: 250, 140: 275, 150: 300, 160: 325, 170: 325, 180: 350, 190: 375, 200: 400, 210: 400, 220: 425, 230: 450, 240: 475, 250: 475, 260: 500 };
const GAS_TO_C: Record<string, number> = { "¼": 110, "½": 120, 1: 140, 2: 150, 3: 160, 4: 180, 5: 190, 6: 200, 7: 220, 8: 230, 9: 240 };
const C_TO_GAS: [number, string][] = [[110, "¼"], [120, "½"], [140, "1"], [150, "2"], [165, "3"], [180, "4"], [190, "5"], [200, "6"], [220, "7"], [230, "8"], [240, "9"]];

const FAN = "(?:fan(?:[- ]forced|[- ]assisted)?(?:[- ]oven)?|convection)";
const DEG = "(?:\\s?(?:°|º|˚|degrees?|deg\\.?)\\s?|-degree\\s?|\\s)?";
const T_UNIT = "(?:celsius|centigrade|fahrenheit|[CF](?![A-Za-z0-9]))";
const TEMP = new RegExp(
  `(?:(${FAN})\\s*(?:at\\s*)?)?(?:gas\\s*(?:mark\\s*)?(\\d|¼|½)(?!\\d|\\.\\d)|(\\d{1,3})(?:(?:\\s?(?:°|º|˚)\\s?[CF]?)?${TO}(\\d{2,3}))?(${DEG})(${T_UNIT}))(?:\\s+(?:conventional|static)\\b)?(?:\\s*\\(\\s*(${FAN})\\s*\\)|\\s+(${FAN})(?!\\s*(?:at\\s*)?\\d))?`,
  "giy",
);
const BARE_FIRST = /(\d{2,3})\s?\/\s?(?=\d{2,3}\s?(?:°|º|˚)?\s?C)/y; // "200/180C fan"

interface Tok {
  from: number;
  to: number;
  r: Range;
  unit: "C" | "F" | "gas";
  fan: boolean;
}

function tempAt(text: string, at: number): Tok | null {
  BARE_FIRST.lastIndex = at;
  const b = BARE_FIRST.exec(text);
  if (b) return { from: at, to: at + b[1].length, r: [Number(b[1]), null], unit: "C", fan: false };
  TEMP.lastIndex = at;
  const m = TEMP.exec(text);
  if (!m) return null;
  const fan = !!(m[1] || m[7] || m[8]);
  const to = at + m[0].length;
  if (m[2]) return { from: at, to, r: [GAS_TO_C[m[2]] ?? 0, null], unit: "gas", fan: false };
  const raw = m[6];
  const word = raw.length > 1;
  const unit = /^[Cc]/.test(raw) ? "C" : "F";
  // A bare "c" is a cup and "f" is nothing: the letter alone must be a capital.
  if (!word && raw !== raw.toUpperCase()) return null;
  const lo = Number(m[3]);
  const hi = m[4] ? Number(m[4]) : null;
  if (hi !== null && hi <= lo) return null;
  const marked = word || /[°º˚d]/.test(m[5]);
  const [min, max] = unit === "C" ? [marked ? 0 : 40, 300] : [marked ? 30 : 100, 600];
  if (lo < min || (hi ?? lo) > max) return null;
  return { from: at, to, r: [lo, hi], unit, fan };
}

const slot = (t: Tok): keyof Heat => (t.unit === "gas" ? "gas" : t.unit === "C" ? (t.fan ? "fanC" : "c") : t.fan ? "fanF" : "f");

/** The temperature written at ``at``, with everything beside it that says
 *  the same thing another way: "200°C/180°C fan/gas 6", "350°F (180°C)". */
function heatAt(text: string, at: number): { heat: Heat; to: number } | null {
  const first = tempAt(text, at);
  if (!first) return null;
  const heat: Heat = {};
  const put = (t: Tok) => {
    if (t.unit === "gas") heat.gas = t.r[0];
    else (heat as Record<string, Range>)[slot(t)] = t.r;
  };
  put(first);
  let to = first.to;
  let open: { heat: Heat; to: number } | null = null;
  for (;;) {
    const sep = /^\s*(?:(\()|[/,;|]|or\b)?\s*(?:or\s+|\/\s*)?/.exec(text.slice(to))!;
    if (!sep[0] || (sep[1] && open)) break;
    const next = tempAt(text, to + sep[0].length);
    if (!next || heat[slot(next)] !== undefined) break;
    if (sep[1]) open = { heat: { ...heat }, to };
    put(next);
    to = next.to;
  }
  if (open) {
    const close = /^\s*\)/.exec(text.slice(to));
    if (close) to += close[0].length;
    else return open; // the brackets say more than temperatures: leave them be
  }
  return { heat, to };
}

const eachOf = (r: Range, f: (x: number) => number): Range => [f(r[0]), r[1] === null ? null : f(r[1])];
const show = (r: Range, unit: string) => `${r[0]}${r[1] !== null && r[1] > r[0] ? `–${r[1]}` : ""}°${unit}`;

type Kind = "oven" | "dial" | "probe";
const ovenC = (f: number) => F_TO_C[f] ?? step(((f - 32) * 5) / 9, 5);
const ovenF = (c: number) => C_TO_F[c] ?? step((c * 9) / 5 + 32, 25);
const probeC = (f: number) => {
  const c = ((f - 32) * 5) / 9;
  return c < 100 ? Math.round(c) : step(c, 5);
};
const probeF = (c: number) => {
  const f = (c * 9) / 5 + 32;
  return c < 100 ? Math.round(f) : step(f, 5);
};

const OVEN = /\b(oven|bak(?:e|ing)|roast(?:ing)?|pre-?heat(?:ed|ing)?|broil(?:er)?|grill)\b/gi;
const NOT_OVEN = /\b(internal(?:ly)?|inside|thermometer|probe|reads?|reach(?:es)?|registers?|oil|deep[- ]?fry(?:er)?|syrup|caramel|sugar|water|milk|centre|center|thickest|fridge|refrigerat\w*|freezer|warm)\b/gi;
const lastAt = (s: string, re: RegExp) => [...s.matchAll(re)].pop()?.index ?? -1;

function kindOf(text: string, from: number, to: number, hotC: number): Kind {
  const start = Math.max(text.lastIndexOf(". ", from), text.lastIndexOf("\n", from), text.lastIndexOf("; ", from)) + 1;
  const before = text.slice(start, from);
  const after = text.slice(to, to + 45).split(/[.;\n]/)[0];
  if (/air[- ]?fryer/i.test(before + after)) return "dial";
  const oven = lastAt(before, OVEN);
  const other = lastAt(before, NOT_OVEN);
  if (other > oven) return "probe";
  if (oven < 0 && /^\s*(?:internal|oil|in the (?:thickest|cent)|on (?:a|an|the)[\w -]* thermometer|water|milk)/i.test(after)) return "probe";
  if (hotC < 80) return "probe";
  if (oven >= 0 || /^\s*(?:oven|for \d)/i.test(after)) return "oven";
  return /\b(oven|bake|baking|roast)/i.test(text) ? "oven" : "dial";
}

function sayHeat(h: Heat, kind: Kind, a: Area, inBrackets: boolean): string {
  const toC = kind === "probe" ? probeC : ovenC;
  const toF = kind === "probe" ? probeF : ovenF;
  // The recipe's own number for the reader's oven always wins over ours.
  const conv: Range = h.c ?? (h.fanC ? eachOf(h.fanC, (x) => x + 20) : h.f ? eachOf(h.f, toC) : h.gas !== undefined ? [h.gas, null] : eachOf(h.fanF!, (x) => ovenC(x + 25)));
  if (a.system === "imperial") {
    const f = h.f ?? (h.fanF ? eachOf(h.fanF, (x) => x + 25) : eachOf(conv, toF));
    return h.fanF ? `${show(f, "F")} ${inBrackets ? "/" : "("}${inBrackets ? " " : ""}${show(h.fanF, "F")} convection${inBrackets ? "" : ")"}` : show(f, "F");
  }
  const main = show(conv, "C");
  const extra: string[] = [];
  if (kind === "oven" && (a.fan || h.fanC)) extra.push(`${show(h.fanC ?? eachOf(conv, (x) => x - 20), "C")} fan`);
  if (kind === "oven" && a.gas && conv[1] === null) extra.push(`gas mark ${C_TO_GAS.reduce((b, x) => (Math.abs(x[0] - conv[0]) < Math.abs(b[0] - conv[0]) ? x : b))[1]}`);
  if (!extra.length) return main;
  return inBrackets ? [main, ...extra].join(" / ") : `${main} (${extra.join(", ")})`;
}

// "Bake at 350 degrees", "preheat the oven to 180": no letter, so the
// number itself has to settle it.
const BARE = /(?:(\boven\b[^.\d]{0,12}?(?:to|at)|\bpre-?heat(?:ed)?(?: (?:the|your|an?))?(?: \w+)? to|\b(?:bake|roast)(?: \w+)? at|\boven temperature to)\s+)(\d{3})((?:\s?(?:°|º|˚)|\s?degrees)?)(?!\d|\.\d|\s?(?:°|º|˚)?\s?(?:[CF]\b|celsius|fahrenheit|centigrade)|\s*(?:-|–|to)\s*\d|\s?\/\s?\d|\s*(?:g|kg|ml|min|minutes|grams|seconds|x)\b)|(?<![\w-])(\d{3})-degree(?=\s+oven)/gi;

function bareUnit(n: number, src: Source): "C" | "F" | null {
  if (n % 5 !== 0) return null;
  if (n >= 300 && n <= 550) return "F"; // no home oven has 300°C on it
  if (n < 100 || n > 290) return null;
  if (src.system === "imperial") return n >= 170 ? "F" : null;
  if (n <= 220) return src.system === "metric" || n < 200 ? "C" : null;
  return src.system === "metric" ? "C" : null;
}

function temperatures(text: string, a: Area, src: Source): Span[] {
  const out: Span[] = [];
  const start = /(?<![\w.,°-])(?:\d|gas\b|fan\b|convection\b)|(?<=\()(?:\d|gas\b|fan\b)/gi;
  let m: RegExpExecArray | null;
  while ((m = start.exec(text))) {
    if (/\b(?:model|no\.?|number|series)\s*$/i.test(text.slice(0, m.index))) continue;
    const got = heatAt(text, m.index);
    if (!got) continue;
    const h = got.heat;
    if (h.gas !== undefined && h.gas === 0) continue;
    const hot = h.c?.[0] ?? h.fanC?.[0] ?? (h.f ? ((h.f[0] - 32) * 5) / 9 : (h.gas ?? 150));
    const kind = kindOf(text, m.index, got.to, hot);
    out.push({ from: m.index, to: got.to, text: sayHeat(h, kind, a, text[m.index - 1] === "(") });
    start.lastIndex = got.to;
  }
  BARE.lastIndex = 0;
  while ((m = BARE.exec(text))) {
    const digits = m[2] ?? m[4];
    const from = m.index + (m[4] ? 0 : m[0].length - digits.length - m[3].length);
    const to = m.index + m[0].length;
    if (out.some((s) => s.from < to && from < s.to)) continue;
    const unit = bareUnit(Number(digits), src);
    if (!unit) continue;
    const r: Range = [Number(digits), null];
    out.push({ from, to, text: sayHeat(unit === "C" ? { c: r } : { f: r }, "oven", a, false) });
  }
  return out;
}

/* -------------------------------------------------------------- measures */

const TEXT_UNIT: [RegExp, string][] = [
  [/^(?:fl\.?\s?oz|fluid ounces?)$/i, "floz"],
  [/^(?:oz|ounces?)$/i, "oz"],
  [/^(?:lbs?|pounds?)$/i, "lb"],
  [/^cups?$/i, "cup"],
  [/^pints?$/i, "pint"],
  [/^quarts?$/i, "quart"],
  [/^gallons?$/i, "gallon"],
  [/^(?:tbsps?|tablespoons?)$/i, "tbsp"],
  [/^(?:tsps?|teaspoons?)$/i, "tsp"],
  [/^(?:kg|kilos?|kilograms?)$/i, "kg"],
  [/^(?:g|grams?)$/i, "g"],
  [/^(?:ml|millilit(?:er|re)s?)$/i, "ml"],
  [/^(?:l|lit(?:er|re)s?)$/i, "l"],
];
const UNIT_WORDS = "fl\\.?\\s?oz|fluid ounces?|oz|ounces?|lbs?|pounds?|cups?|pints?|quarts?|gallons?|tbsps?|tablespoons?|tsps?|teaspoons?|kg|kilos?|kilograms?|grams?|g|millilit(?:er|re)s?|ml|lit(?:er|re)s?|l";
const MEASURE = new RegExp(`(?<![\\w./,-]|\\d\\s)(${NUM})(?:${TO}(${NUM}))?(\\s?-\\s?|\\s*)(${UNIT_WORDS})\\b\\.?`, "gi");
const BESIDE = new RegExp(`^\\s*[(/]\\s*(?:about |approx\\.? |around )?${NUM}(?:${TO}${NUM})?\\s*-?\\s*(?:${UNIT_WORDS})\\b[^)/]{0,12}\\)?`, "i");

const unitOf = (raw: string) => TEXT_UNIT.find(([re]) => re.test(raw))?.[1] ?? "";

/** The food named right after an amount: "…of the warm milk and stir" → "warm milk". */
function foodAfter(rest: string): string {
  const w = rest.replace(/^[\s.]*(?:of\s+)?(?:the\s+|your\s+)?/i, "").split(/[.,;:()\n]/)[0].split(/\s+/).slice(0, 4);
  for (let n = w.length; n > 0; n--) {
    const s = w.slice(0, n).join(" ");
    if (isLiquid(s) || gramsPerMl(s, true) !== null) return s;
  }
  return "";
}

function measures(text: string, a: Area, src: Source, taken: Span[]): Span[] {
  const out: Span[] = [];
  MEASURE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MEASURE.exec(text))) {
    const from = m.index;
    const to = from + m[0].length;
    if (taken.some((s) => s.from < to && from < s.to)) continue;
    const rest = text.slice(to);
    const beside = BESIDE.exec(rest);
    if (beside) {
      MEASURE.lastIndex = to + beside[0].length; // it gives both already
      continue;
    }
    let unit = unitOf(m[4]);
    const hyphen = m[3].includes("-");
    if (unit === "lb" && /^\s+cake/i.test(rest)) continue;
    if (hyphen && (unit === "cup" || unit === "tbsp" || unit === "tsp")) continue; // "a 1-cup measure"
    const food = foodAfter(rest);
    if (unit === "oz" && food && isLiquid(food)) unit = "floz";
    const lo = num(m[1]);
    const got = convertAmount(lo, unit, food, a, src);
    if (!got) continue;
    const hi = m[2] ? num(m[2]) : null;
    const max = hi && hi > lo ? likeUnit(hi * got.perBase, got.unit, a) : null;
    out.push({ from, to: m[0].endsWith(".") && !/oz\.$|lbs?\.$|sp\.$/i.test(m[0]) ? to - 1 : to, text: fmtAmount(got.qty, got.unit, max) });
  }
  return out;
}

/* --------------------------------------------------------------- lengths */

const INCH = new RegExp(`(?<![\\w./-])(${NUM})(?:(\\s?(?:x|×|by)\\s?)(${NUM}))?(?:(\\s?-\\s?|\\s*)(inch(?:es)?)\\b|(?<=\\dx\\d+|\\d\\s?[x×]\\s?\\d+)["”])(?!\\s*\\()`, "gi");
const CM = /(?<![\w./-])(\d+(?:\.\d+)?)(?:(\s?(?:x|×|by)\s?)(\d+(?:\.\d+)?))?(\s?-?\s?)cm\b(?!\s*[(/])/gi;

function lengths(text: string, a: Area): Span[] {
  const out: Span[] = [];
  const cm = (i: number) => {
    const x = i * 2.54;
    return x < 1 ? null : x < 3 ? step(x, 0.5) : Math.round(x);
  };
  const inch = (c: number) => (c / 2.54 >= 6 ? Math.round(c / 2.54) : Math.max(0.25, step(c / 2.54, 0.25)));
  const re = a.system === "metric" ? INCH : CM;
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const x = num(m[1]);
    const y = m[3] ? num(m[3]) : null;
    let say: string;
    if (a.system === "metric") {
      const one = cm(x);
      say = one === null ? `${Math.round(x * 25.4)} mm` : `${fmtNumber(one)}${y ? ` × ${fmtNumber(cm(y) ?? 1)}` : ""} cm`;
    } else say = `${fmtFraction(inch(x))}${y ? ` × ${fmtFraction(inch(y))}` : ""} inch`;
    out.push({ from: m.index, to: m.index + m[0].length, text: say });
  }
  return out;
}

/* ------------------------------------------------------------ the two doors */

/** Step or note text for this reader. Everything that isn't a temperature or
 *  a measure comes through letter for letter. */
export function convertText(text: string, a: Area | null, src: Source): string {
  if (!a || !text || !/\d|[½⅓⅔¼¾⅛⅜⅝⅞]/.test(text)) return text;
  const spans = temperatures(text, a, src);
  spans.push(...measures(text, a, src, spans));
  spans.push(...lengths(text, a).filter((x) => !spans.some((s) => s.from < x.to && x.from < s.to)));
  spans.sort((x, y) => x.from - y.from);
  let out = "";
  let at = 0;
  for (const s of spans) {
    out += text.slice(at, s.from) + s.text;
    at = s.to;
  }
  return out + text.slice(at);
}

type Line = Pick<Ingredient, "qty" | "qty_max" | "unit" | "item" | "note" | "optional"> & { text?: string };

/** The line exactly as the recipe had it, unless the ingredient has been
 *  changed since (then what's saved now is the truth). */
export function writtenLine(i: Line): string | null {
  const t = (i.text || "").trim();
  if (!t || !normalize(t).includes(normalize(i.item).split(" ")[0] ?? "")) return null;
  if (i.qty !== null) {
    const m = new RegExp(`${NUM}`).exec(t.replace("⁄", "/"));
    if (m && Math.abs(num(m[0]) - i.qty) > 0.02 && i.qty !== 1) return null;
  }
  return t;
}

const LEAD = new RegExp(`^(?:about |approx\\.? )?(${NUM})\\s*(${UNIT_WORDS})(?=$|\\s*,)\\s*,?\\s*`, "i");

/** One ingredient, scaled, in the reader's measures (``area`` null = as written). */
export function convertIngredient<T extends Line>(ing: T, factor: number, area: Area | null, src: Source): T {
  if (!area) return scaleIngredient(ing, factor, "keep");
  let note = ing.note;
  // "1½ cups (200 g) flour": the recipe gives the reader's measure itself.
  const alt = ing.qty !== null && UNITS[ing.unit] ? LEAD.exec(note) : null;
  if (alt && ing.qty) {
    const unit = unitOf(alt[2]);
    const q = num(alt[1]);
    const [dimA, fA] = UNITS[unit] ?? [];
    const [dimB, fB, , , sysB] = UNITS[ing.unit];
    const ratio = dimA ? (q * fA!) / (ing.qty * fB) : 0;
    if (dimA && (dimA === dimB ? ratio > 0.8 && ratio < 1.25 : ratio > 0.1 && ratio < 10)) {
      note = note.slice(alt[0].length);
      if (UNITS[unit][4] === area.system && sysB !== area.system) {
        const s = scaleIngredient({ ...ing, qty: q, qty_max: null, unit }, factor, "keep");
        return { ...s, note: convertText(note, area, src) };
      }
    }
  }
  const shown = { note: convertText(note, area, src) };
  if (ing.qty === null) return { ...ing, ...shown };
  const got = convertAmount(ing.qty * factor, ing.unit, ing.item, area, src);
  if (!got) return { ...scaleIngredient(ing, factor, "keep"), ...shown };
  const top = ing.qty_max !== null ? likeUnit(ing.qty_max * factor * got.perBase, got.unit, area) : null;
  return { ...ing, ...shown, qty: got.qty, unit: got.unit, qty_max: top !== null && top > got.qty ? top : null };
}

export { ingredientKey };
