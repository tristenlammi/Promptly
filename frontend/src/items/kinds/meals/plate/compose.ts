import { BASES, DRINKS, FOODS, drinkArt, place, plainFood } from "./art";
import { drawn } from "./names";

/*
 * A plate from what's on it. Things keep the places people give them: what is
 * spread goes on the toast, fruit on the yoghurt, a drink stands beside the
 * plate, and a shake is a glass with what went into it around it.
 */

export interface PlateFood {
  name: string;
  /** How many of it, where that can be seen: two eggs. */
  count?: number;
  /** For something nobody drew: what it's made of. */
  n?: { kcal: number; protein: number; carbs: number; fat: number };
}

const COUNTED = new Set(["egg", "toast", "browntoast", "burger", "hotdog", "pizza", "wrap", "burrito", "banana", "apple", "greenapple", "pear", "peach", "orange", "cookie", "biscuit", "doughnut", "muffin", "bagel", "croissant", "roll", "taco", "brownie", "avocado", "frenchtoast"]);
const SPREAD = new Set(["butter", "jam", "peanutbutter", "choccream", "honey", "guacamole", "cream", "bakedbeans", "hummus"]);
const UNDER = ["toast", "browntoast", "bagel", "frenchtoast", "roll", "croissant", "ricecake", "crackers", "scone"];
const SMALL = new Set(["butter", "jam", "peanutbutter", "choccream", "honey", "cream", "mayo", "ketchup", "mustard", "guacamole", "sauce", "redsauce", "greensauce", "soy", "oil", "sugar", "seeds", "parmesan", "lemon", "lime", "raisins", "darkchoc", "powder"]);
const BIG = new Set(["pizza", "steak", "salmon", "whitefish", "crumbed", "burger", "lasagne", "omelette", "wrap", "burrito", "pancakes", "sandwich", "hotdog", "friedrice", "paella", "shepherd"]);
const BLENDS = new Set(["powder", "banana", "berries", "strawberries", "blueberries", "raspberries", "mango", "spinach", "leaves", "peanutbutter", "seeds", "dates", "honey", "darkchoc", "choccream", "avocado", "kiwi", "peach", "pineapple", "orange", "apple", "b:oats", "b:yoghurt", "almonds", "sugar", "icecream", "cherries", "choc", "cream"]);
const POURS = new Set(["d:milk", "d:water", "d:juice", "d:applejuice"]);

/** x, y and size for each number of things. The largest come first. */
const SPOTS: [number, number, number][][] = [
  [],
  [[0, 0, 1.62]],
  [[-14.5, -5, 1.2], [15, 6, 1.18]],
  [[-14.5, -11, 1.06], [15.5, -8, 1.02], [-0.5, 15.5, 1.04]],
  [[-14.5, -14, 0.93], [15, -13, 0.91], [-14, 14.5, 0.91], [15, 14, 0.91]],
  [[-15, -11, 0.76], [6, -17.5, 0.72], [18.5, 2, 0.72], [4, 16.5, 0.74], [-15.500, 11.500, 0.72]],
  [[0, 0, 0.7], [-14, -15, 0.66], [12.500, -17, 0.66], [20.500, 4, 0.62], [4, 19.500, 0.66], [-17.500, 9, 0.66]],
];

interface Thing {
  art: string;
  inner: string;
  count: number;
}

const hash = (s: string) => {
  let h = 7;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
};

function toneOf(n: PlateFood["n"]): Parameters<typeof plainFood>[1] {
  if (!n || n.kcal < 45) return n ? "light" : "carbs";
  if (n.protein * 4 > n.kcal * 0.4) return "protein";
  return n.fat * 9 > n.kcal * 0.55 ? "fat" : "carbs";
}

const several = (t: Thing) => {
  if (t.count < 1.5 || !COUNTED.has(t.art)) return t.inner;
  if (t.count < 2.5) return place(-6.5, -5, t.inner, -8, 0.82) + place(6.5, 5, t.inner, 10, 0.82);
  return place(-7, -6, t.inner, -10, 0.7) + place(8, -4, t.inner, 14, 0.7) + place(-0.5, 8, t.inner, 3, 0.7);
};

/** What a shake looks like, from what went in. */
function shakeOf(arts: string[]): string {
  const has = (...x: string[]) => x.some((a) => arts.includes(a));
  if (has("berries", "strawberries", "blueberries", "raspberries", "cherries")) return "berryshake";
  if (has("spinach", "leaves", "avocado", "kiwi")) return "greenshake";
  if (has("darkchoc", "choccream", "choc")) return "chocshake";
  if (has("banana", "mango", "pineapple", "peach", "orange")) return "bananashake";
  return "shake";
}

const plateOf = '<circle cx="50" cy="51.5" r="46" fill="#000" opacity=".05"/><circle cx="50" cy="50" r="46" class="mc-pl"/><circle cx="50" cy="50" r="36" class="mc-pi"/>';

/** The drawing's inside, on a field of 100 by 100. ``most``: how many foods. */
export function compose(foods: PlateFood[], most = 6): string {
  const things: Thing[] = [];
  const add = (art: string, inner: string, count: number) => {
    const same = things.find((t) => t.art === art);
    if (same) same.count += count;
    else things.push({ art, inner, count });
  };
  for (const f of foods) {
    const arts = drawn(f.name);
    if (!arts.length) {
      const seed = hash(f.name.toLowerCase());
      add(`?${seed}`, plainFood(seed, toneOf(f.n)), 1);
    }
    for (const a of arts) if (a !== "-") add(a, FOODS[a] ?? "", f.count ?? 1);
  }
  if (!things.length) return plateOf;

  const drinks = things.filter((t) => t.art.startsWith("d:"));
  const rest = things.filter((t) => !t.art.startsWith("d:"));
  const drink = (t: Thing) => drinkArt(DRINKS[t.art.slice(2)]);

  const pours = drinks.every((d) => POURS.has(d.art));
  if (rest.length && drinks.length && pours && rest.every((t) => BLENDS.has(t.art)) && rest.some((t) => t.art === "powder" || (rest.length > 1 && !t.art.startsWith("b:") && !UNDER.includes(t.art)))) {
    const around = rest.filter((t) => t.art !== "powder" && !t.art.startsWith("b:")).slice(0, 3);
    const spots: [number, number, number, number][] = around.length === 1 ? [[77, 70, 1.05, -12]] : [[80, 70, 0.92, -12], [77, 24, 0.8, 16], [17, 82, 0.74, 0]];
    return place(around.length ? 42 : 50, 48, drinkArt(DRINKS[shakeOf(rest.map((t) => t.art))]), 0, around.length ? 2.1 : 2.4) + around.map((t, i) => place(spots[i][0], spots[i][1], t.inner, spots[i][3], spots[i][2])).join("");
  }
  if (!rest.length) {
    if (drinks.length === 1) return DRINKS[drinks[0].art.slice(2)].mug ? place(56, 50, drink(drinks[0]), 0, 2.05) : place(50, 50, drink(drinks[0]), 0, 2.4);
    return place(34, 36, drink(drinks[0]), 0, 1.5) + place(69, 68, drink(drinks[1]), 0, 1.5);
  }

  const bases = rest.filter((t) => t.art.startsWith("b:"));
  const base = bases[0];
  let solid = rest.filter((t) => !t.art.startsWith("b:")).map((t) => (base && t.art === "banana" ? { ...t, art: "bananaslices", inner: FOODS.bananaslices } : t));
  let on = "";
  const under = solid.find((t) => UNDER.includes(t.art));
  const spread = under && solid.find((t) => SPREAD.has(t.art));
  if (under && spread && solid.length > 1) {
    solid = solid.filter((t) => t !== spread);
    on = spread.inner;
  }
  // The oil it was fried in isn't seen when there's something else.
  if (solid.length > 1 || base) solid = solid.filter((t) => t.art !== "oil" && t.art !== "sugar");
  const weight = (t: Thing) => (SMALL.has(t.art) ? 0 : BIG.has(t.art) ? 2 : 1);
  solid = solid
    .map((t, i) => ({ t, i }))
    .sort((a, b) => weight(b.t) - weight(a.t) || a.i - b.i)
    .map((x) => x.t)
    .slice(0, Math.min(most, SPOTS.length - 1));

  let out = plateOf;
  if (base) {
    const b = BASES[base.art.slice(2)];
    out += `<circle cx="50" cy="50" r="35" fill="${b.fill}"/><g transform="translate(50 50)">${b.art}</g>`;
  }
  const spots = SPOTS[solid.length];
  // Beside a drink everything moves over a little; one thing with a bowl of
  // something lies at its edge, so that both can be seen.
  const shift = drinks.length && !base ? 3.5 : 0;
  const alone = !!base && solid.length === 1;
  solid.forEach((t, i) => {
    const [sx, sy, k] = spots[i];
    const [x, y] = alone ? [11, 11] : [sx + shift, sy + shift];
    const inner = t === under && on ? several({ ...t, inner: t.inner + place(0, 1, on, 0, 0.72) }) : several(t);
    out += place(50 + x, 50 + y, inner, 0, k * (alone ? 0.74 : base ? 0.86 : shift ? 0.95 : 1) * (SMALL.has(t.art) && solid.length > 1 ? 0.78 : BIG.has(t.art) ? 1.06 : 1));
  });
  if (drinks[0]) out += `<circle cx="17" cy="17" r="17.5" class="mc-cut"/>` + place(18, 17, drink(drinks[0]), 0, 0.82);
  return out;
}
