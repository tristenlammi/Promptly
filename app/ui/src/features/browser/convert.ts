/**
 * What selected text would be here: a price in the person's own money, a size in the units
 * they use, a time on their clock. Nothing here asks anybody anything.
 */

export interface Rates {
  base: string;
  /** The day they are of, "2026-12-24". */
  date: string;
  rates: Record<string, number>;
}

export interface Here {
  /** Two letters, "AU". */
  country: string;
  currency: string;
  zone: string;
  rates: Rates | null;
  now: Date;
}

export interface Page {
  host: string;
  /** The language the page says it is in. */
  lang: string;
}

export interface Found {
  kind: "money" | "unit" | "time";
  /** As it was understood: "US$40". */
  from: string;
  to: string;
  note?: string;
}

/** Country, its currency and a zone it is known by. */
const COUNTRIES: Record<string, [currency: string, ...zones: string[]]> = {
  AU: ["AUD", "Australia/"], NZ: ["NZD", "Pacific/Auckland", "Pacific/Chatham"], GB: ["GBP", "Europe/London", "Europe/Belfast"], IE: ["EUR", "Europe/Dublin"],
  CA: ["CAD", "America/Toronto", "America/Vancouver", "America/Edmonton", "America/Winnipeg", "America/Halifax", "America/St_Johns", "America/Regina", "America/Montreal", "Canada/"],
  MX: ["MXN", "America/Mexico_City", "America/Monterrey", "America/Tijuana", "America/Cancun"], BR: ["BRL", "America/Sao_Paulo", "America/Bahia", "America/Fortaleza", "America/Manaus"],
  IN: ["INR", "Asia/Kolkata", "Asia/Calcutta"], SG: ["SGD", "Asia/Singapore"], MY: ["MYR", "Asia/Kuala_Lumpur"], PH: ["PHP", "Asia/Manila"], ID: ["IDR", "Asia/Jakarta"], HK: ["HKD", "Asia/Hong_Kong"],
  JP: ["JPY", "Asia/Tokyo"], KR: ["KRW", "Asia/Seoul"], CN: ["CNY", "Asia/Shanghai"], TH: ["THB", "Asia/Bangkok"], TR: ["TRY", "Europe/Istanbul"], IL: ["ILS", "Asia/Jerusalem"], ZA: ["ZAR", "Africa/Johannesburg"],
  DE: ["EUR", "Europe/Berlin"], FR: ["EUR", "Europe/Paris"], ES: ["EUR", "Europe/Madrid"], IT: ["EUR", "Europe/Rome"], NL: ["EUR", "Europe/Amsterdam"], BE: ["EUR", "Europe/Brussels"], AT: ["EUR", "Europe/Vienna"],
  PT: ["EUR", "Europe/Lisbon"], FI: ["EUR", "Europe/Helsinki"], GR: ["EUR", "Europe/Athens"], CH: ["CHF", "Europe/Zurich"], SE: ["SEK", "Europe/Stockholm"], NO: ["NOK", "Europe/Oslo"], DK: ["DKK", "Europe/Copenhagen"],
  PL: ["PLN", "Europe/Warsaw"], CZ: ["CZK", "Europe/Prague"], HU: ["HUF", "Europe/Budapest"], RO: ["RON", "Europe/Bucharest"], IS: ["ISK", "Atlantic/Reykjavik"],
  US: ["USD", "America/", "US/", "Pacific/Honolulu"],
};

/** The country a time zone is in, as far as money and units go. */
export function countryOf(zone: string): string {
  let best = ["", ""];
  for (const [c, [, ...zones]] of Object.entries(COUNTRIES)) for (const z of zones) if ((z.endsWith("/") ? zone.startsWith(z) : zone === z) && z.length > best[0]!.length) best = [z, c];
  return best[1] || (zone.startsWith("Europe/") ? "DE" : "US");
}
export const currencyOf = (country: string): string => COUNTRIES[country]?.[0] ?? "USD";
/** Those there are rates for, for the menu. */
export const CURRENCIES = ["AUD", "BRL", "CAD", "CHF", "CNY", "CZK", "DKK", "EUR", "GBP", "HKD", "HUF", "IDR", "ILS", "INR", "ISK", "JPY", "KRW", "MXN", "MYR", "NOK", "NZD", "PHP", "PLN", "RON", "SEK", "SGD", "THB", "TRY", "USD", "ZAR"];

/** The country a page is made for, by its address or its language; "" when it does not say. */
function pageCountry({ host, lang }: Page): string {
  const end = host.split(".").pop()!.toUpperCase();
  const own = end === "UK" ? "GB" : end;
  if (COUNTRIES[own] && end !== "IS") return own;
  const region = /^[a-z]{2,3}[-_]([a-z]{2})\b/i.exec(lang)?.[1]?.toUpperCase();
  return region && COUNTRIES[region] ? region : "";
}

const NUM = String.raw`\d{1,3}(?:[ \u202f.,'’]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d+)?`;

/** "1,234.50", "1.234,50", "1 234", "12,5". */
export function number(text: string): number {
  const s = text.replace(/[ \u202f'’]/g, "");
  const point = Math.max(s.lastIndexOf("."), s.lastIndexOf(","));
  if (point < 0) return Number(s);
  const after = s.length - point - 1;
  const signs = s.replace(/\d/g, "");
  const thousands = after === 3 && new Set(signs).size === 1 && !/^0[.,]/.test(s);
  if (thousands) return Number(s.replace(/[.,]/g, ""));
  return Number(`${s.slice(0, point).replace(/[.,]/g, "")}.${s.slice(point + 1)}`);
}

/** Three figures that count, without a tail of noughts. */
function neat(n: number, digits = 3): string {
  const a = Math.abs(n);
  const places = a === 0 ? 0 : Math.max(0, Math.min(3, digits - 1 - Math.floor(Math.log10(a))));
  return n.toLocaleString("en", { maximumFractionDigits: places });
}

// ---- money ------------------------------------------------------------------------------------------

const DOLLARS: Record<string, string> = { US: "USD", A: "AUD", AU: "AUD", NZ: "NZD", C: "CAD", CA: "CAD", CAD: "CAD", HK: "HKD", S: "SGD", SG: "SGD", MX: "MXN", R: "BRL", AUD: "AUD", USD: "USD", NZD: "NZD" };
const SIGNS: Record<string, string> = { "€": "EUR", "£": "GBP", "₹": "INR", "₩": "KRW", "₪": "ILS", "₱": "PHP", "฿": "THB", "₺": "TRY", "zł": "PLN", "Kč": "CZK", Ft: "HUF", lei: "RON", RM: "MYR", Rp: "IDR" };
const WORDS: [RegExp, string][] = [
  [/^euros?$/i, "EUR"], [/^(us |american )?dollars?$/i, "$"], [/^bucks$/i, "$"], [/^australian dollars?$/i, "AUD"], [/^canadian dollars?$/i, "CAD"], [/^(british pounds?|pounds sterling|quid)$/i, "GBP"], [/^yen$/i, "JPY"], [/^(rupees?|rs\.?)$/i, "INR"], [/^(yuan|rmb)$/i, "CNY"], [/^(swiss )?francs?$/i, "CHF"],
];
const CODES = CURRENCIES.join("|");
const MONEY_BEFORE = new RegExp(String.raw`(?<![\w])((?:US|AUD|AU|A|NZD|NZ|CAD|CA|C|HK|SG|S|MX|R|USD)?\s?\$|€|£|¥|₹|₩|₪|₱|฿|₺|RM|Rp\.?|Rs\.?|(?:${CODES})\b)\s?(${NUM})(?:\s?(k|m|mn|bn|b|million|billion|thousand)\b)?`, "g");
const MONEY_AFTER = new RegExp(String.raw`(?<![\w.,$€£¥])(${NUM})(?:\s?(k|m|bn|million|billion|thousand))?\s?(€|£|¥|zł|Kč|Ft\b|lei\b|kr\b\.?|(?:${CODES})\b|(?:us |american |australian |canadian )?dollars?\b|bucks\b|euros?\b|quid\b|british pounds?\b|pounds sterling\b|yen\b|yuan\b|rupees?\b|swiss francs?\b)`, "gi");
const TIMES: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 };

function currencyBy(sign: string, page: Page): string {
  const s = sign.replace(/\s|\.$/g, "");
  const at = pageCountry(page);
  const local = currencyOf(at);
  if (s.endsWith("$")) {
    const before = s.slice(0, -1);
    if (before) return DOLLARS[before] ?? "USD";
    return at && /^(AUD|NZD|CAD|HKD|SGD|MXN|USD)$/.test(local) ? local : "USD";
  }
  if (s === "¥") return at === "CN" || /^zh\b/i.test(page.lang) ? "CNY" : "JPY";
  if (/^kr$/i.test(s)) return { SE: "SEK", NO: "NOK", DK: "DKK", IS: "ISK" }[at] ?? { sv: "SEK", nb: "NOK", no: "NOK", nn: "NOK", da: "DKK", is: "ISK" }[page.lang.slice(0, 2).toLowerCase()] ?? "";
  if (/^rs$/i.test(s)) return "INR";
  if (SIGNS[s]) return SIGNS[s];
  if (CURRENCIES.includes(s.toUpperCase())) return s.toUpperCase();
  const word = WORDS.find(([re]) => re.test(sign.trim()))?.[1] ?? "";
  return word === "$" ? (/us|american/i.test(sign) ? "USD" : currencyBy("$", page)) : word;
}

const priced = (n: number, currency: string) => {
  const small = /^(JPY|KRW|IDR|HUF|ISK)$/.test(currency);
  const big = n >= 1e6;
  return new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay: "symbol", maximumFractionDigits: big ? 2 : small || n >= 10_000 ? 0 : 2, minimumFractionDigits: big || small || n >= 10_000 ? 0 : 2, notation: big ? "compact" : "standard" }).format(n);
};
/** With the country in front, so that one dollar is not taken for another. */
const plainly = (n: number, currency: string) => priced(n, currency).replace(/^\$/, "US$");

export function rate(rates: Rates, from: string, to: string): number | null {
  const of = (c: string) => (c === rates.base ? 1 : rates.rates[c]);
  const [a, b] = [of(from), of(to)];
  return a && b ? b / a : null;
}

function money(text: string, here: Here, page: Page): Found | null {
  const found: { n: number; c: string; at: number }[] = [];
  const add = (n: string, times: string | undefined, sign: string, at: number) => {
    const c = currencyBy(sign, page);
    const v = number(n) * (TIMES[times?.toLowerCase() ?? ""] ?? 1);
    if (c && Number.isFinite(v) && v > 0) found.push({ n: v, c, at });
  };
  for (const m of text.matchAll(MONEY_BEFORE)) add(m[2]!, m[3], m[1]!, m.index);
  if (!found.length) for (const m of text.matchAll(MONEY_AFTER)) add(m[1]!, m[2], m[3]!, m.index);
  if (!found.length || found.length > 3 || !here.rates) return null;
  // "$40–60": the second has no sign of its own.
  const range = found.length === 1 ? new RegExp(String.raw`[-–—]\s?(${NUM})\s*$`).exec(text.slice(found[0]!.at)) : null;
  if (range) found.push({ n: number(range[1]!), c: found[0]!.c, at: 0 });
  const all = found.map((f) => ({ ...f, r: f.c === here.currency ? null : rate(here.rates!, f.c, here.currency) }));
  if (all.some((f) => f.r === null)) return null;
  const join = range || /\d\s*(?:-|–|—|to)\s*\D{0,4}\d/.test(text) ? " – " : ", ";
  const day = new Date(`${here.rates.date}T12:00:00Z`).toLocaleDateString(`en-${here.country}`, { day: "numeric", month: "short", timeZone: "UTC" });
  return { kind: "money", from: all.map((f) => plainly(f.n, f.c)).join(join), to: all.map((f) => priced(f.n * f.r!, here.currency)).join(join), note: `Rate of ${day}` };
}

// ---- units ------------------------------------------------------------------------------------------

type Unit = { re: string; name: string; metric: boolean; to: (n: number, us: boolean) => string };
const long = (m: number) => (m >= 1000 ? `${neat(m / 1000)} km` : m >= 1 ? `${neat(m)} m` : m >= 0.01 ? `${neat(m * 100)} cm` : `${neat(m * 1000)} mm`);
const heavy = (g: number) => (g >= 1e6 ? `${neat(g / 1e6)} t` : g >= 1000 ? `${neat(g / 1000)} kg` : `${neat(g)} g`);
const wet = (ml: number) => (ml >= 1000 ? `${neat(ml / 1000)} L` : `${neat(ml, ml < 100 ? 2 : 3)} ml`);
const feet = (m: number) => {
  const inches = Math.round(m / 0.0254);
  return inches % 12 ? `${Math.floor(inches / 12)} ft ${inches % 12} in` : `${inches / 12} ft`;
};
const pounds = (g: number) => (g >= 453.6 ? `${neat(g / 453.592)} lb` : `${neat(g / 28.3495, g < 283 ? 2 : 3)} oz`);
const UNITS: Unit[] = [
  // The longer names first: "ft" of "sq ft" is not a length.
  { re: "sq\\.? ?(?:ft|feet)|square (?:feet|foot)|ft²|ft2", name: "sq ft", metric: false, to: (n) => `${neat(n * 0.092903)} m²` },
  { re: "sq\\.? ?mi(?:les)?|square miles?|mi²", name: "sq mi", metric: false, to: (n) => `${neat(n * 2.58999)} km²` },
  { re: "acres?", name: "acres", metric: false, to: (n) => `${neat(n * 0.404686)} ha` },
  { re: "sq\\.? ?m|square met(?:re|er)s?|m²|m2", name: "m²", metric: true, to: (n) => `${neat(n * 10.7639)} sq ft` },
  { re: "km²|square kilomet(?:re|er)s?", name: "km²", metric: true, to: (n) => `${neat(n / 2.58999)} sq mi` },
  { re: "ha|hectares?", name: "ha", metric: true, to: (n) => `${neat(n / 0.404686)} acres` },
  { re: "mph|miles (?:per|an) hour", name: "mph", metric: false, to: (n) => `${neat(n * 1.609344)} km/h` },
  { re: "km/?h|kph|kmph|kilomet(?:re|er)s? (?:per|an) hour", name: "km/h", metric: true, to: (n) => `${neat(n / 1.609344)} mph` },
  { re: "fl\\.? ?oz\\.?|fluid ounces?", name: "fl oz", metric: false, to: (n) => wet(n * 29.5735) },
  { re: "miles?|mi", name: "miles", metric: false, to: (n) => long(n * 1609.344) },
  { re: "yards?|yds?", name: "yd", metric: false, to: (n) => long(n * 0.9144) },
  { re: "feet|foot|ft|′", name: "ft", metric: false, to: (n) => long(n * 0.3048) },
  { re: "inch(?:es)?|″|”|\"|in(?=\\.?\\s*(?:$|[,;)×x]))", name: "in", metric: false, to: (n) => (n < 0.4 ? `${neat(n * 25.4)} mm` : n >= 40 ? long(n * 0.0254) : `${neat(n * 2.54)} cm`) },
  { re: "ounces?|oz", name: "oz", metric: false, to: (n) => heavy(n * 28.3495) },
  { re: "pounds?|lbs?", name: "lb", metric: false, to: (n) => heavy(n * 453.592) },
  { re: "stone", name: "stone", metric: false, to: (n) => heavy(n * 6350.29) },
  { re: "gallons?|gal", name: "gal", metric: false, to: (n, us) => wet(n * (us ? 3785.41 : 4546.09)) },
  { re: "quarts?|qt", name: "qt", metric: false, to: (n) => wet(n * 946.353) },
  { re: "pints?", name: "pints", metric: false, to: (n, us) => wet(n * (us ? 473.176 : 568.261)) },
  { re: "cups?", name: "cups", metric: false, to: (n) => wet(n * 236.588) },
  { re: "mpg|miles per gallon", name: "mpg", metric: false, to: (n, us) => `${neat((us ? 235.215 : 282.481) / n)} L/100 km` },
  { re: "km|kilomet(?:re|er)s?", name: "km", metric: true, to: (n) => `${neat(n / 1.609344)} miles` },
  { re: "cm|centimet(?:re|er)s?", name: "cm", metric: true, to: (n) => (n >= 100 ? feet(n / 100) : `${neat(n / 2.54)} in`) },
  { re: "mm|millimet(?:re|er)s?", name: "mm", metric: true, to: (n) => `${neat(n / 25.4)} in` },
  { re: "met(?:re|er)s?|m(?=\\.?\\s*(?:$|[,;)×x]))", name: "m", metric: true, to: (n) => (n < 3 ? feet(n) : `${neat(n / 0.3048)} ft`) },
  { re: "kg|kgs|kilos?|kilograms?", name: "kg", metric: true, to: (n) => pounds(n * 1000) },
  { re: "grams?|g", name: "g", metric: true, to: (n) => pounds(n) },
  { re: "ml|millilit(?:re|er)s?", name: "ml", metric: true, to: (n) => `${neat(n / 29.5735, n < 296 ? 2 : 3)} fl oz` },
  { re: "lit(?:re|er)s?|l", name: "L", metric: true, to: (n) => (n >= 3.8 ? `${neat(n / 3.78541)} gal` : `${neat(n * 33.814)} fl oz`) },
];
const ANY_UNIT = new RegExp(String.raw`(?<![\w$€£¥.,])((?:${NUM})(?:\s?[x×]\s?(?:${NUM})){0,2})[\s-]?(?:${UNITS.map((u) => `(${u.re})`).join("|")})(?![\w²³/])`, "gi");
const DEGREES = /(?<![\w.])([-−–]?\d{1,3}(?:\.\d)?)\s?(?:°\s?|º\s?|degrees?\s)?(C|F|celsius|centigrade|fahrenheit)\b/i;

function heat(text: string, imperial: boolean): Found | null {
  const m = DEGREES.exec(text);
  // "Vitamin 5 C" is no heat: without the sign, the letter has to touch the number.
  if (!m || (!/[°º]|degrees|celsius|centigrade|fahrenheit/i.test(m[0]) && /\s/.test(m[0]))) return null;
  const f = /^f/i.test(m[2]!);
  if (f === imperial) return null;
  const n = Number(m[1]!.replace(/[−–]/, "-"));
  const to = f ? ((n - 32) * 5) / 9 : (n * 9) / 5 + 32;
  return { kind: "unit", from: `${n} °${f ? "F" : "C"}`, to: `${Math.round(to)} °${f ? "C" : "F"}` };
}

function unit(text: string, here: Here, page: Page): Found | null {
  const imperial = here.country === "US";
  const hot = heat(text, imperial);
  if (hot) return hot;
  // Only the British gallon and pint are larger; other pages mean the American.
  const us = pageCountry(page) !== "GB";
  // 5'11", 5 ft 11 in, 6 lb 4 oz: one thing in two parts.
  const tall = /(?<![\w.])(\d{1,2})\s?(?:'|′|’|ft\.?|feet|foot)\s?(\d{1,2}(?:\.\d)?)\s?(?:"|″|”|''|in\b\.?|inch(?:es)?)?(?!\w)/i.exec(text);
  if (tall && !imperial && Number(tall[2]) < 12) return { kind: "unit", from: `${tall[1]} ft ${tall[2]} in`, to: long(Number(tall[1]) * 0.3048 + Number(tall[2]) * 0.0254).replace(/^([\d.]+) m$/, (_, n: string) => `${Number(n).toFixed(2)} m`) };
  const born = /(?<![\w.])(\d{1,3})\s?(?:lbs?|pounds?)\.?,?\s(\d{1,2}(?:\.\d)?)\s?(?:oz|ounces?)\b/i.exec(text);
  if (born && !imperial) return { kind: "unit", from: `${born[1]} lb ${born[2]} oz`, to: heavy(Number(born[1]) * 453.592 + Number(born[2]) * 28.3495) };

  const out: { from: string; to: string }[] = [];
  for (const m of text.matchAll(ANY_UNIT)) {
    const u = UNITS[m.slice(2).findIndex((x) => x !== undefined)]!;
    if (u.metric !== imperial) continue;
    // Roads and speeds are in miles in Britain too.
    if (here.country === "GB" && /^(miles|mph|pints|mpg|stone)$/.test(u.name)) continue;
    const parts = m[1]!.split(/[x×]/).map((n) => number(n.trim()));
    if (parts.some((n) => !Number.isFinite(n) || n <= 0)) continue;
    const to = parts.map((n) => u.to(n, us));
    const [, last] = /^\S+ (.+)$/.exec(to[to.length - 1]!) ?? [];
    const same = to.every((t) => t.endsWith(` ${last}`) && !/ft \d/.test(t));
    out.push({ from: `${parts.map((n) => neat(n, 6)).join(" × ")} ${u.name}`, to: same ? `${to.map((t) => t.slice(0, -last!.length - 1)).join(" × ")} ${last}` : to.join(" × ") });
  }
  if (!out.length || out.length > 3) return null;
  return { kind: "unit", from: out.map((o) => o.from).join(", "), to: out.map((o) => o.to).join(", ") };
}

// ---- times ------------------------------------------------------------------------------------------

/** Minutes from UTC, or the place whose clock is meant ("ET" is one thing in summer, another in winter). */
const ZONES: Record<string, number | string> = {
  UTC: 0, GMT: 0, Z: 0, ET: "America/New_York", EST: -300, EDT: -240, CT: "America/Chicago", CST: -360, CDT: -300, MT: "America/Denver", MST: -420, MDT: -360, PT: "America/Los_Angeles", PST: -480, PDT: -420,
  BST: 60, WET: 0, WEST: 60, CET: 60, CEST: 120, EET: 120, EEST: 180, MSK: 180, IST: 330, SGT: 480, HKT: 480, JST: 540, KST: 540, AWST: 480, ACST: 570, ACDT: 630, AEST: 600, AEDT: 660, NZST: 720, NZDT: 780, BRT: -180,
};
const NAMED: [RegExp, string][] = [
  [/\beastern( standard| daylight)?( time)?\b/i, "ET"], [/\bcentral( standard| daylight)? time\b/i, "CT"], [/\bmountain( standard| daylight)? time\b/i, "MT"], [/\bpacific( standard| daylight)?( time)?\b/i, "PT"],
];
const CLOCK = String.raw`(\d{1,2})(?:[:.](\d{2}))?\s?(am|pm|a\.m\.|p\.m\.)?|(noon|midnight)`;
const TIME = new RegExp(String.raw`(?<![\d:.$€£])(?:${CLOCK})(?:\s?(?:-|–|—|to|until)\s?(?:${CLOCK}))?\s?\(?(UTC|GMT)\s?([+\-−–]\d{1,2})(?::?(\d{2}))?|(?<![\d:.$€£])(?:${CLOCK})(?:\s?(?:-|–|—|to|until)\s?(?:${CLOCK}))?\s?\(?(${Object.keys(ZONES).filter((z) => z !== "Z").sort((a, b) => b.length - a.length).join("|")})\b`, "i");
const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
const DATE = new RegExp(String.raw`\b(${MONTHS})[a-z]*\.?\s(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s(\d{4}))?|\b(\d{1,2})(?:st|nd|rd|th)?\s(${MONTHS})[a-z]*\.?\b(?:,?\s(\d{4}))?`, "i");

/** How far this place's clock is from UTC at a moment, in minutes. */
export function offsetAt(zone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(at);
  const of = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Math.round((Date.UTC(of("year"), of("month") - 1, of("day"), of("hour"), of("minute")) - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
}
const dayIn = (zone: number | string, at: Date) => new Date(at.getTime() + (typeof zone === "number" ? zone : offsetAt(zone, at)) * 60_000);
/** When that clock says that. */
function moment(zone: number | string, y: number, m: number, d: number, minutes: number): Date {
  const local = Date.UTC(y, m, d, 0, minutes);
  if (typeof zone === "number") return new Date(local - zone * 60_000);
  const first = new Date(local - offsetAt(zone, new Date(local)) * 60_000);
  return new Date(local - offsetAt(zone, first) * 60_000);
}

function time(text: string, here: Here): Found | null {
  let said = text;
  for (const [re, short] of NAMED) said = said.replace(re, short);
  const m = TIME.exec(said);
  if (!m) return null;
  const g = m.slice(m[9] ? 1 : 12);
  const name = (m[9] ?? m[20])!.toUpperCase();
  // A word that is also something else ("the west", "est. 1990") has to be written as a zone is.
  if (!m[9] && !/^(UTC|GMT)$/.test(name) && !said.includes(name)) return null;
  let zone = ZONES[name]!;
  let label = name;
  if (m[9] && m[10]) {
    const hours = Number(m[10].replace(/[−–]/, "-"));
    zone = hours * 60 + (hours < 0 || /^[−–-]/.test(m[10]) ? -1 : 1) * Number(m[11] ?? 0);
    label = `${name}${m[10].replace(/[−–]/, "-")}${m[11] ? `:${m[11]}` : ""}`;
    if (Math.abs(zone) > 14 * 60) return null;
  }
  const read = (h?: string, min?: string, half?: string, word?: string, other?: string): number | null => {
    if (word) return /noon/i.test(word) ? 720 : 0;
    if (h === undefined) return null;
    const by = (half ?? other ?? "").toLowerCase().replace(/\./g, "");
    let hour = Number(h);
    if (hour > (by ? 12 : 24) || Number(min ?? 0) > 59 || (!by && min === undefined)) return NaN;
    if (by) hour = (hour % 12) + (by === "pm" ? 12 : 0);
    return hour * 60 + Number(min ?? 0);
  };
  const start = read(g[0], g[1], g[2], g[3], g[6]);
  const end = read(g[4], g[5], g[6], g[7]);
  if (start === null || Number.isNaN(start) || Number.isNaN(end)) return null;

  const today = dayIn(zone, here.now);
  let [y, mo, d] = [today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()];
  const on = DATE.exec(text);
  if (on) {
    mo = MONTHS.split("|").indexOf((on[1] ?? on[5])!.toLowerCase());
    d = Number(on[2] ?? on[4]);
    const year = on[3] ?? on[6];
    if (year) y = Number(year);
    // Without a year it is the nearest one.
    else if (Date.UTC(y, mo, d) < here.now.getTime() - 183 * 864e5) y++;
    else if (Date.UTC(y, mo, d) > here.now.getTime() + 183 * 864e5) y--;
  }
  const from = moment(zone, y, mo, d, start);
  if (offsetAt(here.zone, from) === (typeof zone === "number" ? zone : offsetAt(zone, from))) return null;
  const until = end === null ? null : moment(zone, y, mo, end < start ? d + 1 : d, end);
  const clock = (at: Date) => at.toLocaleTimeString("en", { timeZone: here.zone, hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ").toLowerCase();
  const day = (at: Date) => Math.floor((at.getTime() + offsetAt(here.zone, at) * 60_000) / 864e5);
  const away = day(from) - Math.floor(Date.UTC(y, mo, d) / 864e5);
  const date = from.toLocaleDateString(`en-${here.country}`, { timeZone: here.zone, weekday: "short", day: "numeric", month: "short" }).replace(",", "");
  // Without a date in the text, only the day beside it is worth saying.
  const when = on ? `, ${date}` : away === 1 ? ", the next day" : away === -1 ? ", the day before" : "";
  const tell = (n: number) => `${n % 720 < 60 ? 12 : Math.floor((n % 720) / 60)}${n % 60 ? `:${String(n % 60).padStart(2, "0")}` : ""} ${n % 1440 < 720 ? "am" : "pm"}`;
  return { kind: "time", from: `${tell(start)}${end === null ? "" : ` – ${tell(end)}`} ${label}`, to: `${clock(from)}${until ? ` – ${clock(until)}` : ""}${when}`, note: "Your time" };
}

/** What the text would be here, or null. Longer text is reading, not a figure. */
export function convert(text: string, here: Here, page: Page): Found | null {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t || t.length > 90 || !/\d|noon|midnight/i.test(t)) return null;
  return time(t, here) ?? money(t, here, page) ?? unit(t, here, page);
}

// ---- language ---------------------------------------------------------------------------------------

const SCRIPTS: [RegExp, string[]][] = [
  [/\p{Script=Hiragana}|\p{Script=Katakana}/gu, ["ja"]], [/\p{Script=Hangul}/gu, ["ko"]], [/\p{Script=Han}/gu, ["zh", "ja"]], [/\p{Script=Cyrillic}/gu, ["ru", "uk", "bg", "sr", "mk", "be", "kk"]], [/\p{Script=Arabic}/gu, ["ar", "fa", "ur"]],
  [/\p{Script=Hebrew}/gu, ["he", "yi"]], [/\p{Script=Greek}/gu, ["el"]], [/\p{Script=Thai}/gu, ["th"]], [/\p{Script=Devanagari}/gu, ["hi", "mr", "ne"]],
];

/** Is this in another language than the person's? By its letters, or else by what the page says. */
export function foreign(text: string, lang: string, own: string): boolean {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (letters < 2) return false;
  const mine = own.slice(0, 2).toLowerCase();
  for (const [re, langs] of SCRIPTS) if ((text.match(re)?.length ?? 0) > letters * 0.4) return !langs.includes(mine);
  // Latin letters, and a reader of another script.
  if (SCRIPTS.some(([, langs]) => langs.includes(mine))) return letters > 3;
  const said = lang.slice(0, 2).toLowerCase();
  return letters > 2 && /^[a-z]{2}$/.test(said) && said !== mine && !SCRIPTS.some(([, langs]) => langs.includes(said));
}
