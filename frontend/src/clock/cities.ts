/**
 * The world clock without its page: places to choose from, and an hour that
 * suits everyone (``Cities.kt`` on the phone).
 */
export interface Place {
  name: string;
  zone: string;
}

/** Cities people look for that share their time with the one the zone is named after. */
const MORE: Record<string, string> = {
  "America/Los_Angeles": "San Francisco,Seattle,San Diego,Las Vegas",
  "America/New_York": "Washington,Boston,Miami,Atlanta,Philadelphia",
  "America/Chicago": "Dallas,Houston,Austin",
  "America/Toronto": "Montreal,Ottawa",
  "America/Edmonton": "Calgary",
  "America/Sao_Paulo": "Rio de Janeiro",
  "Europe/London": "Manchester,Edinburgh,Cardiff,Birmingham",
  "Europe/Berlin": "Munich,Hamburg,Frankfurt,Cologne",
  "Europe/Madrid": "Barcelona,Valencia",
  "Europe/Rome": "Milan,Venice,Florence",
  "Europe/Zurich": "Geneva",
  "Europe/Paris": "Lyon,Nice",
  "Europe/Amsterdam": "Rotterdam",
  "Europe/Warsaw": "Krakow",
  "Europe/Stockholm": "Gothenburg",
  "Europe/Helsinki": "Tampere",
  "Europe/Lisbon": "Porto",
  "Asia/Shanghai": "Beijing,Shenzhen",
  "Asia/Kolkata": "Delhi,Mumbai,Bangalore,Chennai,Kolkata",
  "Asia/Tokyo": "Osaka,Kyoto",
  "Asia/Ho_Chi_Minh": "Hanoi,Ho Chi Minh City,Saigon",
  "Asia/Kathmandu": "Kathmandu",
  "Asia/Yangon": "Yangon",
  "Asia/Makassar": "Bali",
  "Asia/Dubai": "Abu Dhabi",
  "Asia/Jerusalem": "Tel Aviv",
  "Asia/Manila": "Cebu",
  "Asia/Karachi": "Islamabad",
  "Europe/Kyiv": "Kyiv",
  "Africa/Johannesburg": "Cape Town,Durban",
  "Australia/Sydney": "Canberra,Newcastle,Wollongong",
  "Australia/Brisbane": "Gold Coast,Sunshine Coast,Cairns,Townsville,Toowoomba",
  "Australia/Melbourne": "Geelong",
  "Australia/Darwin": "Alice Springs",
  "Australia/Perth": "Fremantle",
  "Australia/Hobart": "Launceston",
  "Pacific/Auckland": "Wellington,Christchurch,Queenstown",
};

const works = (zone: string) => {
  try {
    return !!new Intl.DateTimeFormat("en", { timeZone: zone });
  } catch {
    return false;
  }
};

let every: Place[] | null = null;
export function places(): Place[] {
  if (every) return every;
  const f = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  const zones = (f ? f.call(Intl, "timeZone") : Object.keys(MORE)).filter((z) => /^(Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\//.test(z));
  const named = zones.map((zone) => ({ zone, name: zone.slice(zone.lastIndexOf("/") + 1).replace(/_/g, " ") }));
  const more = Object.entries(MORE).filter(([z]) => works(z)).flatMap(([zone, names]) => names.split(",").map((name) => ({ zone, name })));
  // Ours first: a browser may still call Kolkata's zone Asia/Calcutta.
  const seen = new Set<string>();
  every = [...more, ...named].filter((p) => !seen.has(p.name) && seen.add(p.name)).sort((a, b) => a.name.localeCompare(b.name));
  return every;
}

const plain = (s: string) => s.trim().toLowerCase().normalize("NFD").replace(/\p{M}+/gu, "").replace(/-/g, " ");

/** By city, the start of a name first; then by the country, as the zone's long name has it ("Japan"). */
export function find(q: string): Place[] {
  const s = plain(q);
  if (!s) return [];
  return places()
    .map((p) => {
      const n = plain(p.name);
      return { p, rank: n.startsWith(s) ? 0 : ` ${n}`.includes(` ${s}`) ? 1 : s.length > 2 && plain(zoneName(p.zone)).startsWith(s) ? 2 : 3 };
    })
    .filter((x) => x.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .map((x) => x.p)
    .slice(0, 8);
}

/** "Japan Time", "Eastern Time". */
export function zoneName(zone: string): string {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone, timeZoneName: "longGeneric" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "";
  } catch {
    return "";
  }
}

const formats = new Map<string, Intl.DateTimeFormat>();
/** The date and time there, as if it were here: read it with the local getters. */
export function there(zone: string | null, at: number): Date {
  if (!zone) return new Date(at);
  let f = formats.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
    formats.set(zone, f);
  }
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, +x.value]));
  return new Date(p.year, p.month - 1, p.day, p.hour, p.minute);
}

/** The hour of the day there, with its minutes: 13.5. Never by way of a local
 *  date: 2:30 there may be a time that was skipped here. */
export function hourIn(zone: string | null, at: number): number {
  if (!zone) {
    const d = new Date(at);
    return d.getHours() + d.getMinutes() / 60;
  }
  there(zone, at); // (makes the format)
  const p = Object.fromEntries(formats.get(zone)!.formatToParts(at).map((x) => [x.type, +x.value]));
  return p.hour + p.minute / 60;
}

/** How many days ahead of here it is there: 1, 0 or -1. */
export function dayShift(zone: string | null, at: number): number {
  const [a, b] = [there(zone, at), new Date(at)];
  return Math.round((Date.UTC(a.getFullYear(), a.getMonth(), a.getDate()) - Date.UTC(b.getFullYear(), b.getMonth(), b.getDate())) / 86_400_000);
}

/** How much somebody minds being rung at this hour: 0 is fine, 1 will do, more isn't. */
function minds(h: number): number {
  if (h >= 9 && h < 20.5) return 0;
  if (h >= 8 && h < 21.5) return 1;
  if (h >= 7 && h < 22.5) return 3;
  if (h >= 6 && h < 23.5) return 5;
  return 9;
}

export const QUARTER = 15 * 60_000;

/** The first time in the next day that suits everybody, or the one that is
 *  least bad for whoever has it worst. */
export function suits(zones: (string | null)[], now: number): { at: number; everyone: boolean } | null {
  if (!zones.length) return null;
  const from = Math.ceil(now / QUARTER) * QUARTER;
  let best = { at: from, cost: Infinity };
  for (let i = 0; i < 96; i++) {
    const at = from + i * QUARTER;
    const all = zones.map((z) => minds(hourIn(z, at)));
    const cost = Math.max(...all) * 100 + all.reduce((a, b) => a + b, 0);
    if (cost < best.cost) best = { at, cost };
  }
  return { at: best.at, everyone: best.cost < 200 };
}

/** What kind of hour it is there. */
export const mood = (h: number) => (h < 6 || h >= 22.5 ? "Probably asleep" : h < 8 ? "Early" : h < 17.5 ? "Daytime" : "Evening");

/** How light it is, 0 to 1, for the strips. */
export function light(hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  const soft = (x: number) => {
    const c = Math.min(1, Math.max(0, x));
    return c * c * (3 - 2 * c);
  };
  return soft((h - 5) / 3) * (1 - soft((h - 17.5) / 3.5));
}
