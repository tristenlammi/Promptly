import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/api/client";
import { useAuthStore } from "@/store/authStore";

import { blankContact, fold, phoneKey } from "./model";
import type { Address, Contact, Labeled } from "./types";

/*
 * House: people everybody at home shares (the plumber, the doctor). A card
 * holds a name, numbers and addresses, and nothing anyone wrote: that stays
 * in each person's own contact, which carries the card's id (``house_id``).
 * What is on screen is put together here the way ``app/people/house.py``
 * does it for everything on the server. Guests don't live here: for them
 * there is no House.
 */

const SCALARS = ["prefix", "first", "middle", "last", "suffix", "company", "title", "birthday", "photo", "promptly_user_id", "promptly_username"] as const;
const LISTS = ["phones", "emails", "addresses", "websites"] as const;
const NAMES: readonly string[] = ["prefix", "first", "middle", "last", "suffix"];
export const SHARED_FIELDS: readonly (keyof Contact)[] = [...SCALARS, ...LISTS];

export type CardData = Pick<Contact, (typeof SCALARS)[number] | (typeof LISTS)[number]>;

export interface HouseCard {
  id: string;
  rev: number;
  card: CardData;
  /** Numbers and addresses it had once: they don't come back from an older copy. */
  former: string[];
  gone_at: string | null;
}

export const HOUSE_KEY = ["house", "people"] as const;

export const houseApi = {
  list: async (): Promise<{ people: HouseCard[]; gone: HouseCard[] }> => {
    try {
      return (await apiClient.get("/people/house")).data;
    } catch (e) {
      // Just stopped living here: nothing of it stays on the screen.
      if ((e as { response?: { status?: number } }).response?.status === 403) return { people: [], gone: [] };
      throw e;
    }
  },
  add: async (card: CardData) => (await apiClient.post<HouseCard & { joined: boolean }>("/people/house", { card })).data,
  change: async (id: string, card: CardData, rev?: number) => (await apiClient.put<HouseCard>(`/people/house/${id}`, { card, rev })).data,
  remove: async (id: string) => (await apiClient.delete<HouseCard>(`/people/house/${id}`)).data,
  back: async (id: string) => (await apiClient.post<HouseCard>(`/people/house/${id}/back`)).data,
};

export function useHouse() {
  const home = useAuthStore((s) => s.user?.lives_here !== false);
  const { data } = useQuery({ queryKey: HOUSE_KEY, queryFn: houseApi.list, enabled: home, staleTime: 30_000, refetchOnWindowFocus: true, retry: 1 });
  return { home, data: home ? data : undefined };
}

/** The address of somebody in House you have no contact of your own for. */
export const houseContactId = (cardId: string) => `house-${cardId.replace(/-/g, "").toLowerCase()}`;
export const isHouseOnly = (id: string) => id.startsWith("house-");

/** What may be shared of a contact. */
export function sharedOf(c: Contact): CardData {
  return structuredClone(Object.fromEntries(SHARED_FIELDS.map((k) => [k, c[k]]))) as CardData;
}

type Entry = Labeled | Address;

export function entryKey(kind: (typeof LISTS)[number], x: Entry): string {
  if (kind === "addresses") return fold(`${(x as Address).street} ${(x as Address).city}`);
  const v = (x as Labeled).value;
  return kind === "phones" ? phoneKey(v) || v : v.toLowerCase().replace(/\/+$/, "");
}

/** Your contact with the card's details over it. Your own name for them
 *  stays, and so does a number only you have. */
export function overlay(mine: Contact, { card, former }: Pick<HouseCard, "card" | "former">): Contact {
  const out = { ...mine } as Contact & Record<string, unknown>;
  const named = !!(mine.first || mine.last);
  for (const k of SCALARS) {
    if (!card[k] || (named && NAMES.includes(k))) continue;
    if ((k === "promptly_user_id" || k === "promptly_username") && (mine.promptly_user_id || mine.not_user_ids.includes(card.promptly_user_id))) continue;
    (out as Record<string, unknown>)[k] = card[k];
  }
  const gone = new Set(former);
  for (const kind of LISTS) {
    const shared = card[kind] as Entry[];
    const have = new Set(shared.map((x) => entryKey(kind, x)));
    const own = (mine[kind] as Entry[]).filter((x) => !have.has(entryKey(kind, x)) && !gone.has(entryKey(kind, x)));
    (out as Record<string, unknown>)[kind] = [...shared, ...own];
  }
  return out;
}

export function fromCard(h: Pick<HouseCard, "id" | "card">): Contact {
  return { ...blankContact(), created_at: "", updated_at: "", ...structuredClone(h.card), id: houseContactId(h.id), house_id: h.id };
}

/** Your contacts with House over them, and the House people you have none for. */
export function joinHouse(contacts: Contact[], cards: HouseCard[]): Contact[] {
  if (!cards.length) return contacts;
  const by = new Map(cards.map((h) => [h.id, h]));
  const used = new Set(contacts.map((c) => c.house_id));
  return [...contacts.map((c) => (by.has(c.house_id) ? overlay(c, by.get(c.house_id)!) : c)), ...cards.filter((h) => !used.has(h.id)).map(fromCard)];
}

/** The card after someone changed ``keys`` of a contact on their screen:
 *  a number only they have stays off it. */
export function cardAfter(h: HouseCard, mine: Contact | undefined, next: Contact, keys: readonly string[]): CardData {
  const out = structuredClone(h.card) as unknown as Record<string, unknown>;
  for (const k of SCALARS) if (keys.includes(k)) out[k] = structuredClone(next[k]);
  for (const kind of LISTS) {
    if (!keys.includes(kind)) continue;
    const onCard = new Set((h.card[kind] as Entry[]).map((x) => entryKey(kind, x)));
    const onlyMine = new Set(((mine?.[kind] ?? []) as Entry[]).map((x) => entryKey(kind, x)).filter((k) => !onCard.has(k)));
    out[kind] = structuredClone((next[kind] as Entry[]).filter((x) => !onlyMine.has(entryKey(kind, x))));
  }
  return out as unknown as CardData;
}
