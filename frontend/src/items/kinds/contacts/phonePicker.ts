import type { ImportContact } from "./importing";
import { splitName } from "./readPerson";

/*
 * The phone's own contact picker: you tick people there, and only those
 * reach Promptly. No permission to read the rest is ever asked for. Chrome
 * on Android has it, and so has Promptly's Android app.
 */

interface Picked {
  name?: string[];
  tel?: string[];
  email?: string[];
  address?: { addressLine?: string[]; city?: string; region?: string; postalCode?: string; country?: string }[];
}
interface Picker {
  getProperties?: () => Promise<string[]>;
  select: (what: string[], how: { multiple: boolean }) => Promise<Picked[]>;
}

export function phonePicker(): Picker | null {
  const p = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { contacts?: Picker }).contacts;
  return p && typeof p.select === "function" ? p : null;
}

const clean = (l: string[] | undefined) => [...new Set((l ?? []).map((v) => v.trim()).filter(Boolean))];

export function pickedToContact(p: Picked): ImportContact | null {
  const phones = clean(p.tel);
  const seen = new Set<string>();
  const out: ImportContact = {
    ...splitName(clean(p.name)[0] ?? ""),
    // A phone often has the same number twice, once with spaces.
    phones: phones.filter((v) => {
      const k = v.replace(/[^\d+]/g, "");
      return !seen.has(k) && !!seen.add(k);
    }).map((value) => ({ label: "", value })),
    emails: clean(p.email).map((value) => ({ label: "", value })),
    addresses: (p.address ?? []).map((a) => ({ label: "home", street: (a.addressLine ?? []).join(", "), city: a.city ?? "", region: a.region ?? "", postcode: a.postalCode ?? "", country: a.country ?? "" })).filter((a) => a.street || a.city),
  };
  return out.first || out.last || out.phones?.length || out.emails?.length ? out : null;
}

export async function fromPhone(): Promise<ImportContact[]> {
  const picker = phonePicker();
  if (!picker) return [];
  const can = (await picker.getProperties?.()) ?? ["name", "tel", "email"];
  const people = await picker.select(["name", "tel", "email", "address"].filter((x) => can.includes(x)), { multiple: true });
  return people.map(pickedToContact).filter((x): x is ImportContact => !!x);
}
