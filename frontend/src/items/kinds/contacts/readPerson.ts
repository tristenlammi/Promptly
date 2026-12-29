import type { ImportContact } from "./importing";
import { parseDateInput } from "./model";
import { parseVCards } from "./vcard";

/*
 * "Nina Park, 0412 555 777, met at swimming" into a person: no form, no AI,
 * nothing sent anywhere. What isn't a number, an address or a date is kept
 * as something you wrote about them, so nothing typed is lost.
 */

export interface ReadPerson extends ImportContact {
  relation?: string;
  remember?: string[];
}

const EMAIL = /[^\s,;:<>()"']+@[^\s,;<>()"']+\.[\p{L}\d-]{2,}/giu;
const PHONE = /(?:\+|\(?\d)[\d ()./-]{5,}\d/g;
const SITE = /\b(?:https?:\/\/|www\.)[^\s,;<>]+/gi;
const STREET = /^(?:(?:unit|apt|flat|level|lot)\s+)?\d+[a-z]?(?:[/-]\d+[a-z]?)?\s+.*\b(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|court|ct|place|pl|parade|pde|terrace|tce|crescent|cres|way|close|highway|hwy|boulevard|blvd|grove|square|sq|esplanade|circuit)\b\.?/i;
const BORN = /^(?:(?:birthday|born|bday|dob)(?:\s+(?:on|is))?[:\s]+)(.+)$/i;
const LABEL = /^(?:name|tel|telephone|phone|mobile|mob|cell|home|work|office|email|e-mail|mail|address|addr|web|website|fax|m|t|p|e|w|a)\s*[:.]?\s*$/i;
const PREFIX = /^(?:name|address|addr|web|website)\s*:\s*/i;

const RELATIONS = new Set(
  (
    "mum mom mother dad father nan nana gran grandma granny grandmother grandpa pop grandad granddad grandfather brother sister son daughter husband wife partner girlfriend boyfriend " +
    "aunt aunty auntie uncle cousin niece nephew stepmum stepdad godmother godfather neighbour neighbor friend babysitter nanny teacher coach tutor " +
    "plumber electrician builder carpenter painter gardener cleaner handyman mechanic landlord accountant lawyer solicitor doctor gp dentist vet physio physiotherapist optometrist hairdresser barber " +
    "boss colleague workmate agent"
  ).split(" "),
);

const cap = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);

export function readPerson(input: string): ReadPerson {
  const text = input.trim();
  if (!text) return {};
  if (/BEGIN:VCARD/i.test(text)) return parseVCards(text)[0] ?? {};
  const out: ReadPerson = {};
  let rest = text;
  const take = (re: RegExp, keep: (hit: string) => string | null): string[] => {
    const got: string[] = [];
    rest = rest.replace(re, (hit) => {
      const v = keep(hit.trim());
      if (v === null) return hit;
      got.push(v);
      return "\n";
    });
    return got;
  };
  const emails = take(EMAIL, (h) => h.replace(/^mailto:/i, "").replace(/[.]+$/, ""));
  const sites = take(SITE, (h) => (/^www\./i.test(h) ? `https://${h}` : h).replace(/[.)]+$/, ""));
  // A date has separators too: "04/01/1961" and "1961-01-04" are no phone numbers.
  const phones = take(PHONE, (h) => {
    const digits = h.replace(/\D/g, "").length;
    return digits < 6 || digits > 15 || /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(h) || /^\d{4}-\d{2}-\d{2}$/.test(h) ? null : h;
  });
  if (emails.length) out.emails = emails.map((value) => ({ label: "", value }));
  if (phones.length) out.phones = phones.map((value) => ({ label: /^(?:\+614|04)/.test(value.replace(/[^\d+]/g, "")) ? "mobile" : "", value }));
  if (sites.length) out.websites = sites.map((value) => ({ label: "website", value }));

  const parts = rest
    .split(/[\n,;|]+/)
    .map((p) => p.replace(/^[\s:.–-]+|[\s:–-]+$/g, "").replace(/\s+/g, " ").replace(PREFIX, ""))
    .filter((p) => p && !LABEL.test(p));
  const notes: string[] = [];
  let named = false;
  for (let i = 0; i < parts.length; i++) {
    let p = parts[i];
    const born = BORN.exec(p);
    const day = born && parseDateInput(born[1]);
    if (day) {
      out.birthday = day;
      continue;
    }
    if (STREET.test(p)) {
      // "14 Wattle Street, Unley 5061": the next bit is the town.
      const next = parts[i + 1];
      const town = next && /^[\p{L} .'-]{2,40}(?: [A-Z]{2,3})?(?: \d{4,5})?$/u.test(next) && !RELATIONS.has(next.toLowerCase()) && named ? next : "";
      if (town) i++;
      const post = /\b(\d{4,5})$/.exec(town)?.[1] ?? "";
      out.addresses = [...(out.addresses ?? []), { label: "home", street: p, city: town.replace(/\s*\d{4,5}$/, ""), region: "", postcode: post, country: "" }];
      continue;
    }
    if (!named) {
      named = true;
      const inside = /\(([^)]+)\)/.exec(p);
      if (inside) {
        p = p.replace(inside[0], " ").replace(/\s+/g, " ").trim();
        if (RELATIONS.has(inside[1].toLowerCase())) out.relation = cap(inside[1]);
        else notes.push(cap(inside[1]));
      }
      // "Nina from swimming", "Tom the plumber": the name, then the rest.
      const said = /^(.+?)\s+(from|the|my|who|at|met|is)\s+(.+)$/i.exec(p);
      if (said) {
        const job = /^(?:the|my|is|is my|is the)$/i.test(said[2]) && said[3].replace(/^(?:my|the)\s+/i, "");
        if (job && RELATIONS.has(job.toLowerCase())) out.relation = cap(job);
        else notes.push(cap(`${said[2]} ${said[3]}`));
        p = said[1];
      }
      const words = p.split(" ");
      if (words.length > 5) {
        // A sentence, not a name: the first words are the best guess.
        notes.push(p);
        out.full_name = words.slice(0, 2).join(" ");
      } else out.full_name = p;
      continue;
    }
    if (!out.relation && RELATIONS.has(p.toLowerCase().replace(/^(?:my|our|the)\s+/, ""))) out.relation = cap(p.replace(/^(?:my|our|the)\s+/i, ""));
    else notes.push(cap(p));
  }
  if (notes.length) out.remember = notes;
  return out;
}

/** The name in parts, the way the server splits it. */
export function splitName(full: string): { prefix: string; first: string; middle: string; last: string } {
  const words = full.trim().split(/\s+/).filter(Boolean);
  const prefix = words.length > 1 && /^(?:dr|mr|mrs|ms|miss|mx|prof|professor|sir|rev)\.?$/i.test(words[0]) ? words.shift()! : "";
  if (words.length < 2) return { prefix, first: words[0] ?? "", middle: "", last: "" };
  return { prefix, first: words[0], middle: words.slice(1, -1).join(" "), last: words[words.length - 1] };
}
