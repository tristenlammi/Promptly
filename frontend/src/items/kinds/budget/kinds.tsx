import { ArrowDownLeft, ArrowLeftRight, Baby, CarFront, CircleHelp, Droplets, Dumbbell, Ellipsis, Flame, Gift, HeartPulse, House, ReceiptText, ShieldCheck, ShoppingBag, ShoppingCart, Smartphone, Ticket, Tv, Utensils, Wifi, Zap, type LucideIcon } from "lucide-react";

import { kindOf } from "./say";
import type { BudgetData, Category, Txn } from "./types";

const PICTURES: Record<string, LucideIcon> = {
  groceries: ShoppingCart,
  eating_out: Utensils,
  getting_around: CarFront,
  home: House,
  kids: Baby,
  health: HeartPulse,
  shopping: ShoppingBag,
  fun: Ticket,
  gifts: Gift,
  misc: Ellipsis,
};
/** Where the kinds of older budgets belong. */
const LIKE: Record<string, string> = {
  rent: "home", utilities: "home", internet: "home", mobile: "home", insurance: "home", rates: "home", homewares: "home", home_maintenance: "home",
  takeaway: "eating_out", drinks: "eating_out", fuel: "getting_around", public_transport: "getting_around", rideshare: "getting_around", parking_tolls: "getting_around", car: "getting_around",
  personal_care: "health", fitness: "health", subscriptions: "fun", entertainment: "fun", hobbies: "fun", travel: "fun", books_news: "fun", technology: "shopping", education: "kids",
};

/** A line picture for a kind: its own, or that of what it's most like. */
export function pictureOf(c?: Pick<Category, "id" | "name" | "kind"> | null): LucideIcon {
  if (!c) return CircleHelp;
  if (c.kind === "income") return ArrowDownLeft;
  return PICTURES[c.id] ?? PICTURES[LIKE[c.id] ?? kindOf(c.name) ?? ""] ?? Ellipsis;
}

const BILLS: [RegExp, LucideIcon][] = [
  [/insurance|cover\b/i, ShieldCheck],
  [/electric|power|energy|solar/i, Zap],
  [/internet|nbn|broadband|wi-?fi/i, Wifi],
  [/phone|mobile|telstra|optus|vodafone/i, Smartphone],
  [/water/i, Droplets],
  [/\bgas\b/i, Flame],
  [/netflix|spotify|disney|stan\b|binge|youtube|prime|tv\b/i, Tv],
  [/gym|fitness/i, Dumbbell],
  [/rent|mortgage|rates|strata/i, House],
];
/** A bill's picture: by its name, else its kind's. */
export function BillIcon({ name, cat, className = "h-5 w-5" }: { name: string; cat?: Category | null; className?: string }) {
  const by = BILLS.find(([re]) => re.test(name))?.[1] ?? (cat ? pictureOf(cat) : pictureOf({ id: "", name, kind: "expense" }));
  const Icon = by === Ellipsis ? ReceiptText : by;
  return <Icon aria-hidden className={className} />;
}

export function KindIcon({ cat, transfer, moneyIn, className = "h-5 w-5" }: { cat?: Category | null; transfer?: boolean; moneyIn?: boolean; className?: string }) {
  const Icon = transfer ? ArrowLeftRight : !cat && moneyIn ? ArrowDownLeft : pictureOf(cat);
  return <Icon aria-hidden className={className} />;
}

export const kindsFor = (data: BudgetData, moneyIn = false) => data.categories.filter((c) => !c.hidden && c.kind === (moneyIn ? "income" : "expense"));

/** The kinds a purchase could most likely be: what its words say, then what
 *  this budget uses most. */
export function likely(data: BudgetData, t: Pick<Txn, "payee" | "description" | "amount_cents">, n = 4): Category[] {
  const all = kindsFor(data, t.amount_cents > 0);
  const known = new Set(all.map((c) => c.id));
  const used = new Map<string, number>();
  for (const x of data.transactions.slice(0, 800)) if (x.category_id && known.has(x.category_id)) used.set(x.category_id, (used.get(x.category_id) ?? 0) + 1);
  const said = kindOf(`${t.payee} ${t.description}`, known);
  return [...all].sort((a, b) => Number(b.id === said) - Number(a.id === said) || (used.get(b.id) ?? 0) - (used.get(a.id) ?? 0)).slice(0, all.length <= n + 1 ? n + 1 : n);
}

export const needsKind = (t: Txn) => !t.category_id && !t.splits.length && !t.transfer;
