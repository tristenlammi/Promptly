import { apiClient } from "./client";
import type { PhotoItem } from "./photos";
import type { RoomUser } from "./rooms";

/**
 * One person, everywhere: a Contacts entry, a Photos person and a Promptly
 * account, put together for you (``/api/people``). The person page and the
 * shared people picker both read from here.
 */

/** How to reach one person's page — any of the three works. */
export type PersonRef =
  | { kind: "u"; userId: string }
  | { kind: "c"; fileId: string; contactId: string }
  | { kind: "p"; personId: string };

export interface PersonLabeled {
  label: string;
  value: string;
}

export interface PersonContactCard {
  file_id: string;
  contact_id: string;
  name: string | null;
  nickname: string;
  company: string;
  title: string;
  phones: PersonLabeled[];
  emails: PersonLabeled[];
  addresses: { label: string; street: string; city: string; region: string; postcode: string; country: string }[];
  websites: PersonLabeled[];
  /** ``YYYY-MM-DD`` or ``--MM-DD``. */
  birthday: string | null;
  dates: { label: string; date: string; kind: "anniversary" | "other" }[];
  /** A small data URL, when the contact has its own picture. */
  photo: string | null;
  can_edit: boolean;
  /** Their card in House, when everyone at home shares them. */
  house_id?: string | null;
}

export interface PersonEvent {
  id: string;
  event_id: string;
  title: string;
  start: string;
  end: string;
  all_day: boolean;
  location: string | null;
  color: string | null;
  my_status: string | null;
}

export interface PersonFile {
  id: string;
  type: "file" | "folder";
  name: string;
  mime: string | null;
  source_kind: string | null;
  /** "mine": you shared it with them; "theirs": they shared it with you. */
  direction: "mine" | "theirs";
}

export interface PersonPage {
  name: string;
  is_me: boolean;
  /** What they are to you ("Wife") — from Photos. */
  label: string | null;
  /** How their account was found from the contact. */
  match: "linked" | "email" | "me" | null;
  /** Somebody here with the same name: asked about once ("Is this the same Chris?"), never assumed. */
  maybe?: RoomUser | null;
  user: RoomUser | null;
  /** A signed link to their face in your Photos. */
  face: string | null;
  contact: PersonContactCard | null;
  photo_person_id: string | null;
  photos: { person_id: string; count: number; items: PhotoItem[] } | null;
  events: PersonEvent[];
  dm_room_id: string | null;
  /** Rooms you're both in — names only. */
  rooms: { room_id: string; name: string; space: string | null; kind: string }[];
  files: PersonFile[];
  /** Whether you blocked them (never whether they blocked you). */
  blocked?: boolean;
  /** Calls: you can call them (calls on for both, no block either way). */
  can_call?: boolean;
  /** Other apps' sections ("On Porch", "Notes"), each as you're allowed to see it. */
  sections?: PersonSection[];
}

/** A section another app adds to the person page (``app/people/sections.py``). */
export interface PersonSection {
  key: string;
  title: string;
  /** ``grid``: pictures (or a line of words); ``list``: rows. */
  kind: "grid" | "list";
  items: PersonSectionItem[];
  more_url: string | null;
  more_label: string | null;
  /** A line under the items ("Groups you're both in: Family"). */
  note: string | null;
}

export interface PersonSectionItem {
  id: string;
  title: string;
  subtitle?: string;
  image?: string | null;
  href?: string | null;
  /** Notes: a palette key ("mint"): the card is that note's colour. */
  color?: string | null;
  /** Notes: "list" shows a checklist mark. */
  kind?: string;
}

/** Someone you've blocked (Settings, You, Blocked people). */
export interface BlockedPerson extends RoomUser {
  blocked_at: string;
}

/** One row of the people picker. ``user`` null: not on Promptly (can't be picked). */
export interface PickerPerson {
  key: string;
  user: RoomUser | null;
  name: string;
  label: string | null;
  face: string | null;
  /** With ``details`` (item apps' person fields): the first phone / email /
   *  address on your own contact card ("" when it has none). */
  contact: { file_id: string; contact_id: string; phone?: string; email?: string; address?: string; company?: string } | null;
  photo_person_id: string | null;
}

function refPath(ref: PersonRef): string {
  if (ref.kind === "u") return `u/${ref.userId}`;
  if (ref.kind === "c") return `c/${ref.fileId}/${encodeURIComponent(ref.contactId)}`;
  return `p/${ref.personId}`;
}

/** The person page's address inside Promptly. */
export function personPath(ref: PersonRef): string {
  return `/people/${refPath(ref)}`;
}

export const personUserPath = (userId: string) => personPath({ kind: "u", userId });

export const peopleHubApi = {
  async get(ref: PersonRef): Promise<PersonPage> {
    return (await apiClient.get<PersonPage>(`/people/${refPath(ref)}`)).data;
  },
  async search(q: string, opts: { details?: boolean; home?: boolean; signal?: AbortSignal } = {}): Promise<PickerPerson[]> {
    const { data } = await apiClient.get<{ people: PickerPerson[] }>("/people/search", { params: { q, details: opts.details || undefined, home: opts.home || undefined }, signal: opts.signal });
    return data.people;
  },
  /** The people you've blocked, newest first. */
  async listBlocked(): Promise<BlockedPerson[]> {
    return (await apiClient.get<BlockedPerson[]>("/people/blocks")).data;
  },
  /** Block someone. They aren't told. */
  async block(userId: string): Promise<void> {
    await apiClient.put(`/people/blocks/${userId}`);
  },
  async unblock(userId: string): Promise<void> {
    await apiClient.delete(`/people/blocks/${userId}`);
  },
};

export const BLOCKED_KEY = ["people", "blocked"];
