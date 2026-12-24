/*
 * A recipe's method, laid out for cooking from: long source paragraphs
 * split into steps you can hold in your head, section names pulled out as
 * headings, and the ingredients each step uses. The saved steps are never
 * changed; this is only how they're shown.
 */
import { singular, normalize } from "./foods";
import type { Ingredient, Recipe } from "./types";

export interface CookStep {
  /** A section starts here ("For the sauce"). */
  heading: string;
  text: string;
  /** Ingredients this step clearly uses, and whether an earlier step used them too. */
  uses: { id: string; again: boolean; total: boolean }[];
}

const LONG = 260; // a step this short is left as its author wrote it
const FULL = 170; // a split step stops taking sentences here

// Sentences that only make sense with the one before.
const LEANS = /^(?:this|that|these|those|it|it's|they|don['’]t|do not|be careful|be sure|make sure|you(?:['’]ll| will| may| can| want| should)?|if|the (?:mixture|dough|batter|sauce|result|texture|top|edges)\b.*\b(?:should|will|is|are)|there|note|tip|otherwise|alternatively|again|repeat|watch|avoid|(?:about|around) \d|\(|["“])/i;
const ABBREV = /(?:\b(?:approx|min|mins|hr|hrs|sec|secs|tbsp|tbsps|tsp|tsps|oz|lb|lbs|fl|no|vs|etc|e\.g|i\.e|incl|temp|deg|pt|qt|in|cm|dr|mr|mrs|st))\.$/i;

/** Sentences, not fooled by "2 tbsp. oil", "1.5 cups" or "approx. 10 min." */
export function sentences(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  const re = /[.!?]+["”’)]*\s+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const end = m.index + m[0].length;
    const next = text.slice(end, end + 1);
    if (!next || !/[A-Z0-9“"(À-ÝŒÆ½¼¾]/.test(next)) continue;
    const said = text.slice(from, end).trim();
    if (ABBREV.test(said) && !/^[A-Z]/.test(next)) continue;
    if (/\b(?:e\.g|i\.e|approx|vs|no|fl|dr|mr|mrs|st)\.$/i.test(said)) continue;
    out.push(said);
    from = end;
  }
  const rest = text.slice(from).trim();
  if (rest) out.push(rest);
  return out;
}

/** One saved step → the steps shown. Every word stays, in order. */
export function splitStep(text: string): string[] {
  const t = text.trim();
  const lines = t.split(/\n+/).map((x) => x.trim()).filter(Boolean);
  if (lines.length > 1) return lines.flatMap(splitStep);
  if (t.length <= LONG) return t ? [t] : [];
  const said = sentences(t);
  if (said.length < 2) return [t];
  const out: string[] = [];
  let cur = "";
  for (const s of said) {
    const joined = cur ? `${cur} ${s}` : s;
    // A new step: this one is full (or adding would overfill it) and the
    // next sentence stands on its own.
    if (cur && !LEANS.test(s) && (cur.length >= FULL || (joined.length > LONG && cur.length >= 50))) {
      out.push(cur);
      cur = s;
    } else cur = joined;
  }
  if (cur) {
    if (cur.length < 40 && out.length) out[out.length - 1] += ` ${cur}`;
    else out.push(cur);
  }
  return out;
}

const NOT_HEADING = /^(?:step|tip|tips|note|notes|optional|warning|important|hint|serving|time|makes|serves|variation|then|next|first|finally|meanwhile)\b/i;

/** "For the sauce: Heat the oil…" → heading + step (how imported sections are kept). */
export function takeHeading(text: string): [string, string] {
  const m = /^([A-ZÀ-Ý][^.:!?\n]{2,59}):\s+(?=[A-ZÀ-Ý0-9“"])([\s\S]+)$/.exec(text.trim());
  if (!m || NOT_HEADING.test(m[1]) || m[1].split(/\s+/).length > 8 || /\d\s*$/.test(m[1])) return ["", text.trim()];
  return [m[1].trim(), m[2].trim()];
}

/* ------------------------------------------------ which ingredients, where */

const DESCRIBES = new Set(
  ("fresh dried dry ground large small medium ripe raw cooked boneless skinless skin on bone in lean extra virgin light dark plain all purpose self raising rising unsalted salted cold warm hot boiling melted softened soft frozen canned tinned chopped diced sliced minced grated " +
    "shredded crushed whole half good quality free range organic thick thin firm full low reduced fat unsweetened sweetened granulated caster brown white red green yellow black freshly finely roughly coarsely of the a an and or to taste optional baby mixed long grain short hard strong mild sweet hot smoked flaky sea table kosher fine coarse")
    .split(" "),
);
// Too general to point at one ingredient on their own.
const VAGUE = new Set("mixture sauce paste powder seed leaf juice zest piece slice clove can mix dressing topping filling water stick stock spray cube seasoning flake".split(" "));

const nameWords = (item: string) => normalize(item.replace(/\([^)]*\)/g, " ").split(",")[0]).split(" ").filter(Boolean).map(singular);
const has = (hay: string, phrase: string) => ` ${hay} `.includes(` ${phrase} `);

interface Named {
  id: string;
  group: string;
  full: string; // "olive oil"
  core: string; // describing words off: "oil" stays "olive oil", "large onion" → "onion"
  head: string; // last word
}

function nameOf(i: Pick<Ingredient, "id" | "item" | "group">): Named {
  const w = nameWords(i.item);
  const core = w.filter((x) => !DESCRIBES.has(x));
  return { id: i.id, group: normalize(i.group || ""), full: w.join(" "), core: (core.length ? core : w).join(" "), head: (core.length ? core : w).slice(-1)[0] ?? "" };
}

/** The ingredients ``text`` names. Only certain matches: the ingredient's own
 *  name, or its last word when no other ingredient could be meant by it. */
function mentioned(text: string, names: Named[], section: string): string[] {
  const hay = normalize(text).split(" ").map(singular).join(" ");
  const sec = normalize(section);
  const hits = names.filter((n) => {
    if (!n.head) return false;
    if (n.full.includes(" ") && has(hay, n.full)) return true;
    if (n.core.includes(" ") && has(hay, n.core)) return true;
    const same = names.filter((x) => x.head === n.head && x.core !== n.core);
    if (VAGUE.has(n.head)) return n.core === n.head && !same.length && has(hay, n.head);
    if (same.length) {
      // Two oils, two flours: the bare word doesn't say which.
      return !n.core.includes(" ") && has(hay, n.core) && !same.some((x) => has(hay, x.core));
    }
    // "garlic powder" in the text isn't the garlic on the list.
    const re = new RegExp(` ${n.head.replace(/[^a-z0-9']/g, "")} (?:powder|paste|sauce|stock|seed|oil|flake|salt|flour|cream|juice|vinegar|broth|bean)(?= )`);
    if (!has(hay, n.head)) return false;
    return !re.test(` ${hay} `) || has(` ${hay} `.replace(re, " "), n.head);
  });
  // The same thing on the list twice (butter for the base, butter for the
  // icing): the section settles it, or we don't guess.
  return hits
    .filter((n) => {
      const twins = hits.filter((x) => x.core === n.core);
      if (twins.length < 2) return true;
      const here = twins.filter((x) => x.group && sec && (sec.includes(x.group) || x.group.includes(sec)));
      return here.length === 1 && here[0].id === n.id;
    })
    .map((n) => n.id);
}

export function cookSteps(r: Pick<Recipe, "steps" | "ingredients">): CookStep[] {
  const names = r.ingredients.map(nameOf);
  const out: CookStep[] = [];
  let section = "";
  for (const saved of r.steps) {
    const [heading, body] = takeHeading(saved);
    if (heading) section = heading;
    splitStep(body).forEach((text, n) => {
      out.push({ heading: n === 0 ? heading : "", text, uses: mentioned(text, names, section).map((id) => ({ id, again: false, total: false })) });
    });
  }
  // "100 g butter" beside three steps would read as three lots.
  const seen = new Map<string, number>();
  for (const s of out) for (const u of s.uses) seen.set(u.id, (seen.get(u.id) ?? 0) + 1);
  const met = new Set<string>();
  for (const s of out)
    for (const u of s.uses) {
      u.again = met.has(u.id);
      u.total = (seen.get(u.id) ?? 0) > 1;
      met.add(u.id);
    }
  return out;
}
