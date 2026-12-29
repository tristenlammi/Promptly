// What one entry has to show and to copy, in one place: the list, the opened entry, the wallet
// and the keyboard all go by this.
import { daysBetween, expiryOf, localToday } from "./alerts";
import { hostOf } from "./match";
import type { Item, ItemBody } from "./model";
import { worthOf, type Uses } from "./uses";

export type Line = {
  id: string;
  label: string;
  value: string;
  /** Dots until asked for, cleared from the clipboard after a while. */
  secret?: boolean;
  /** `code`: worked out from the clock. `long`: several lines of it. */
  as?: "code" | "long";
  /** Nothing anyone would paste somewhere. */
  still?: boolean;
};

const lines: [id: keyof ItemBody & string, label: string, extra?: Partial<Line>][] = [
  ["username", "Username"],
  ["password", "Password", { secret: true }],
  ["cardNumber", "Number", { secret: true }],
  ["cardCvv", "Security code", { secret: true }],
  ["cardholder", "Name on card"],
  ["cardBrand", "Brand", { still: true }],
  ["documentNumber", "Number", { secret: true }],
  ["documentType", "Type", { still: true }],
  ["email", "Email"],
  ["phone", "Phone"],
  ["company", "Company"],
  ["ssid", "Network"],
  ["wifiPassword", "Password", { secret: true }],
  ["bankName", "Bank"],
  ["accountName", "Account name"],
  ["accountNumber", "Account number", { secret: true }],
  ["routingNumber", "BSB or routing number"],
  ["iban", "IBAN", { secret: true }],
  ["swift", "SWIFT"],
  ["apiKey", "Key", { secret: true }],
  ["apiSecret", "Secret", { secret: true }],
  ["sshPublic", "Public key", { as: "long" }],
  ["sshPrivate", "Private key", { secret: true, as: "long" }],
  ["sshFingerprint", "Fingerprint"],
];

const words = (...parts: (string | undefined)[]) => parts.map((p) => p?.trim()).filter(Boolean).join(" ");

/** Everything filled in, in the order it's wanted. `fillOnly`: a vault that lets this person fill
 *  but not see, so nothing secret is among it. */
export function linesOf(item: Item, fillOnly = false): Line[] {
  const b = item.body;
  const out: Line[] = [];
  const name = words(b.firstName, b.middleName, b.lastName);
  if (name) out.push({ id: "name", label: "Name", value: name });
  for (const [id, label, extra] of lines) {
    const value = b[id];
    if (typeof value === "string" && value) out.push({ id, label, value, ...extra });
    if (id === "password" && b.totp?.secret) out.push({ id: "code", label: "One-time code", value: "", secret: true, as: "code" });
    if (id === "cardNumber" && (b.cardExpMonth || b.cardExpYear)) out.push({ id: "expires", label: "Expires", value: `${(b.cardExpMonth ?? "").padStart(2, "0")}/${(b.cardExpYear ?? "").slice(-2)}` });
    if (id === "documentNumber" && b.expiresOn) out.push({ id: "expires", label: "Runs out", value: b.expiresOn });
  }
  const address = [b.address1, b.address2, words(b.city, b.state, b.postcode), b.country].map((x) => x?.trim()).filter(Boolean).join("\n");
  if (address) out.push({ id: "address", label: "Address", value: address, as: "long" });
  (b.fields ?? []).forEach((f, n) => {
    if (f.value) out.push({ id: `field${n}`, label: f.name || "Field", value: f.type === "boolean" ? (f.value === "true" ? "Yes" : f.value === "false" ? "No" : f.value) : f.value, secret: f.type === "hidden" });
  });
  if (b.kind === "note" && b.notes) out.push({ id: "notes", label: "Note", value: b.notes, as: "long" });
  return fillOnly ? out.filter((l) => !l.secret) : out;
}

const MAIN = ["password", "wifiPassword", "cardNumber", "documentNumber", "accountNumber", "iban", "apiKey", "sshPrivate", "code", "notes"];

/** What the copy button and Enter copy. */
export function mainLine(item: Item, fillOnly = false): Line | null {
  const all = linesOf(item, fillOnly);
  for (const id of MAIN) {
    const hit = all.find((l) => l.id === id);
    if (hit) return hit;
  }
  return all.find((l) => !l.still) ?? null;
}

const NEXT: Record<string, string[]> = {
  username: ["password", "code"],
  password: ["code"],
  ssid: ["wifiPassword"],
  cardNumber: ["cardCvv", "expires"],
  expires: ["cardCvv"],
  accountName: ["accountNumber"],
  accountNumber: ["routingNumber"],
  routingNumber: ["accountNumber"],
  apiKey: ["apiSecret"],
};

/** Which one is wanted after that one: the code after the password. */
export function nextLine(item: Item, after: string, fillOnly = false): Line | null {
  const all = linesOf(item, fillOnly);
  for (const id of NEXT[after] ?? []) {
    const hit = all.find((l) => l.id === id);
    if (hit) return hit;
  }
  return null;
}

/** A hue (0 to 5) that stays the same for the same name. */
export function hueOf(name: string): number {
  let h = 2166136261;
  for (const c of name.toLowerCase()) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return (h >>> 7) % 6;
}

export const letterOf = (name: string): string => [...name.trim()][0] ?? "?";

export const last4 = (n: string | undefined): string => (n ?? "").replace(/\s/g, "").slice(-4);

const fullDate = (day: string) => new Date(`${day}T12:00`).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

/** "Runs out in 7 weeks", when that's soon. */
export function runsOut(b: ItemBody): string | null {
  const on = expiryOf(b);
  if (!on) return null;
  const days = daysBetween(localToday(), on);
  if (days > 62) return null;
  if (days < 0) return `Ran out ${days === -1 ? "yesterday" : `on ${fullDate(on)}`}`;
  if (days === 0) return "Runs out today";
  if (days < 14) return `Runs out in ${days} ${days === 1 ? "day" : "days"}`;
  return `Runs out in ${Math.round(days / 7)} weeks`;
}

/** The quiet second line. */
export function secondLine(item: Item, kind: string): string {
  const b = item.body;
  const soon = runsOut(b);
  if (soon) return soon;
  if (b.kind === "card" && b.cardNumber) return `Ends in ${last4(b.cardNumber)}`;
  if (b.kind === "document" && b.expiresOn) return `Until ${fullDate(b.expiresOn)}`;
  if (b.kind === "document") return b.documentType && b.documentType !== b.title ? b.documentType : kind;
  if (b.username) return b.username;
  if (b.kind === "wifi" && b.ssid) return b.ssid;
  if (b.kind === "bank" && b.bankName) return b.bankName;
  if (b.email) return b.email;
  return siteOf(item) ?? kind;
}

export function siteOf(item: Item): string | null {
  const url = item.body.urls?.find((u) => u.url)?.url;
  return url ? hostOf(url)?.replace(/^www\./, "") ?? null : null;
}

export type Chip = "all" | "codes" | "cards" | "other";
const CARDS = new Set(["card", "document", "identity", "bank"]);

export function fits(item: Item, chip: Chip): boolean {
  switch (chip) {
    case "all":
      return true;
    case "codes":
      return !!item.body.totp?.secret;
    case "cards":
      return CARDS.has(item.body.kind);
    case "other":
      return !CARDS.has(item.body.kind) && item.body.kind !== "login" && item.body.kind !== "totp";
  }
}

/** Best first: what the name starts with, then a word in it, then anywhere in it, then the rest;
 *  within those what's used most. `found` comes in the order of the names, which stays. */
export function ranked(found: Item[], query: string, uses: Uses, now = Date.now()): Item[] {
  const q = query.trim().toLowerCase();
  if (!q) return found;
  const rank = (i: Item) => {
    const t = i.body.title.toLowerCase();
    if (t.startsWith(q)) return 0;
    if (t.includes(` ${q}`)) return 1;
    if (t.includes(q)) return 2;
    return 3;
  };
  return found
    .map((item) => ({ item, r: rank(item), w: worthOf(uses, item.id, now) }))
    .sort((a, b) => a.r - b.r || b.w - a.w)
    .map((x) => x.item);
}

/** `4111111111111111` as it stands on a card. */
export function inFours(n: string): string {
  const plain = n.replace(/[\s-]/g, "");
  return /^\d{12,19}$/.test(plain) ? plain.replace(/(.{4})(?=.)/g, "$1 ") : n;
}

export const andList = (names: string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
