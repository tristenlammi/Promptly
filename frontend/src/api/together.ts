import { apiClient } from "@/api/client";
import type { ThingKind, ThingRef } from "@/api/connections";

/*
 * Everything about a trip, event or person (``/api/together``). It comes in
 * two parts: ``first`` (what's next, links, and the small apps) and ``rest``
 * (emails, files, notes, photos), which are searched and may take longer.
 * Always the viewer's own view: nobody else's emails, files or photos.
 */

export type GroupKey = "calendar" | "trips" | "todo" | "money" | "places" | "linked" | "mail" | "files" | "notes" | "photos";

export interface TogetherItem extends ThingRef {
  title: string;
  /** Why it's here, in a few words ("Booked for 12–19 Mar"). */
  why: string;
  subtitle: string;
  href: string | null;
  /** An ISO day or moment. */
  when: string | null;
  thumb: string | null;
  emoji: string | null;
  /** Set when someone linked it by hand. */
  link_id: string | null;
}

export interface MightItem extends TogetherItem {
  group: GroupKey;
  /** Who else would see it here once it's added. */
  seen_by: string[];
}

export interface TogetherGroup {
  key: GroupKey;
  title: string;
  count: number;
  note: string;
  items: TogetherItem[];
}

export interface NextItem {
  kind: "booking" | "plan" | "event" | "task" | "trip" | "birthday";
  id: string;
  title: string;
  sub: string;
  day: string;
  time: string | null;
  at: string;
  days: number;
  href: string;
}

export interface TogetherPart {
  about: ThingRef & { type: "trip" | "event" | "person"; title: string; href: string; emoji: string | null };
  /** Everyone else who can open this page (names). */
  shared_with: string[];
  next: NextItem[];
  ready: { key: "bookings" | "packing" | "documents"; text: string }[];
  groups: TogetherGroup[];
  might: MightItem[];
  /** Apps that couldn't be read just now ("Emails"). */
  failed: string[];
}

export interface FoundPage {
  kind: ThingKind;
  id: string;
  title: string;
  detail: string;
  emoji: string | null;
  thumb: string | null;
  url: string;
}

export const togetherApi = {
  async get(about: ThingRef, part: "first" | "rest", on?: string): Promise<TogetherPart> {
    const { data } = await apiClient.get<TogetherPart>(`/together/${about.kind}/${encodeURIComponent(about.id)}`, { params: { part, on } });
    return data;
  },
  async add(about: ThingRef, thing: ThingRef): Promise<{ link_id: string; seen_by: string[] }> {
    const { data } = await apiClient.post<{ link_id: string; seen_by: string[] }>("/together/add", { about, thing });
    return data;
  },
  async no(about: ThingRef, thing: ThingRef): Promise<void> {
    await apiClient.post("/together/no", { about, thing });
  },
  async undoNo(about: ThingRef, thing: ThingRef): Promise<void> {
    await apiClient.post("/together/no/undo", { about, thing });
  },
  /** Trips and people by name, for Ctrl+K. */
  async find(q: string, signal?: AbortSignal): Promise<FoundPage[]> {
    const { data } = await apiClient.get<{ results: FoundPage[] }>("/together/find", { params: { q }, signal });
    return data.results;
  },
};
