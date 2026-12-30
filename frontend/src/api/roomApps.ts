/**
 * Other chat apps in Rooms (``/api/rooms/apps``): your accounts there, how
 * much you hear of each, who is the same person, and signing in and out.
 * Which app it is, is only ever an id and a name from the server.
 */
import { apiClient } from "@/api/client";
import type { Message, Room, RoomUser } from "@/api/rooms";

/** How much you hear of an app or a chat. */
export type ChatMode = "show" | "quiet" | "hide";

export interface AppAccount {
  /** What you're called over there. */
  name: string;
  /** ``waiting``: it comes back by itself. ``asks``: sign in again.
   *  ``off``: you disconnected it and kept the chats. */
  state: "on" | "waiting" | "asks" | "off";
  /** Connected, but this part of it isn't coming in. */
  partly?: string | null;
  mode: ChatMode;
  /** People there hear when you've opened their message. */
  read_marks: boolean;
  connected_at: string | null;
}

export interface ChatApp {
  id: string;
  name: string;
  /** What of it doesn't come here, in a sentence. */
  leaves?: string;
  /** Null: not connected. */
  account: AppAccount | null;
}

export interface AppsOverview {
  apps: ChatApp[];
  /** The mode of Rooms' own chats. */
  rooms_mode: ChatMode;
  grouped: boolean;
  /** Room id to a key: those with the same key are one person. */
  joins: Record<string, string>;
}

export interface FileRight {
  types: string[];
  /** In bytes; 0: not known. */
  max: number;
  words: boolean;
}

/** What the app over there takes in this chat. */
export interface OutsideCan {
  text_max: number;
  reply: boolean;
  react: boolean;
  react_count: number;
  edit: boolean;
  /** Seconds after sending; 0: always. */
  edit_for: number;
  unsend: boolean;
  unsend_for: number;
  typing: boolean;
  photo: FileRight | null;
  video: FileRight | null;
  voice: FileRight | null;
  audio: FileRight | null;
  file: FileRight | null;
}

/** What a chat of another app has besides what every room has. */
export interface OutsideFields {
  app?: string;
  group?: boolean;
  /** As it works out now, and your own choice for this chat (null: as its app). */
  mode?: ChatMode;
  own_mode?: ChatMode | null;
  /** Muted in that app, and nothing else said here: in the list, no alerts. */
  muted?: boolean;
  avatar_url?: string | null;
  person_id?: string | null;
  people?: Record<string, RoomUser>;
  can?: OutsideCan;
  /** There is nothing further back to ask for. */
  no_older?: boolean;
}

/** How far a message of yours got (``meta.out``). ``unsure``: it may have
 *  arrived, so it never goes again by itself. */
export interface OutState {
  state: "sending" | "sent" | "failed" | "unsure";
  why?: string;
  note?: string;
}

export function outOf(m: Pick<Message, "meta">): OutState | null {
  const o = m.meta?.out as Partial<OutState> | undefined;
  if (!o || typeof o !== "object" || !["sending", "sent", "failed", "unsure"].includes(o.state ?? "")) return null;
  return { state: o.state!, why: typeof o.why === "string" ? o.why : undefined, note: typeof o.note === "string" ? o.note : undefined };
}

export interface LoginField {
  id: string;
  kind: "username" | "password" | "code" | "tel" | "email" | "select" | "text";
  name: string;
  hint: string;
  optional: boolean;
  options: { value: string; label: string }[];
  /** The choice it starts at. */
  first: string;
}

/** One step of signing in, as the bridge asks for it. */
export interface LoginStep {
  type: "user_input" | "display_and_wait" | "complete";
  words: string;
  /** What was typed didn't go anywhere: this is wrong with it. */
  wrong?: string;
  /** There is another way of proving who you are. */
  back?: boolean;
  fields?: LoginField[];
  pictures?: string[];
  show?: { kind: string; data: string; picture: string | null };
}

export interface LoginWays {
  ways: { id: string; name: string }[];
  warnings: string[];
  program: { name: string; licence: string; source: string };
}

export interface SamePerson {
  rooms: [string, string];
  why: "number" | "email" | "link" | "name";
  name: string;
}

export interface ContactCard {
  person_id: string;
  app: string;
  name: string;
  picture_url: string | null;
  link: string | null;
  phones: string[];
  emails: string[];
  /** Who they may be in Contacts already, the surest first. */
  already: { id: string; name: string; why: SamePerson["why"]; photo: boolean }[];
  file_id: string;
}

/** How to call whoever a chat is with. */
export interface Reach {
  name: string;
  phones: { label: string; value: string }[];
  country: string;
  /** Their account here. */
  account: string | null;
  /** Somebody in your contacts by the same name: only a question. */
  maybe: { id: string; name: string } | null;
}

const at = (app: string) => `/rooms/apps/${encodeURIComponent(app)}`;

export const roomAppsApi = {
  overview: async () => (await apiClient.get<AppsOverview>("/rooms/apps")).data,
  setModes: async (modes: Record<string, ChatMode>) => (await apiClient.put<AppsOverview>("/rooms/apps/modes", { modes })).data,
  setGrouped: async (grouped: boolean) => (await apiClient.patch<AppsOverview>("/rooms/apps/prefs", { grouped })).data,
  setReadMarks: async (app: string, read_marks: boolean) => (await apiClient.patch<AppsOverview>(at(app), { read_marks })).data,

  ways: async (app: string) => (await apiClient.get<LoginWays>(`${at(app)}/ways`)).data,
  login: async (app: string, way: string) => (await apiClient.post<LoginStep>(`${at(app)}/login`, { way })).data,
  /** The answers go straight on to the app's bridge. Waits as long as that does. */
  loginStep: async (app: string, answers: Record<string, string>) => (await apiClient.post<LoginStep>(`${at(app)}/login/step`, answers, { timeout: 0 })).data,
  /** Until they have said yes somewhere else. Can be asked again. */
  loginWait: async (app: string, signal: AbortSignal) => (await apiClient.post<LoginStep>(`${at(app)}/login/wait`, null, { timeout: 0, signal })).data,
  loginBack: async (app: string) => (await apiClient.post<LoginStep>(`${at(app)}/login/back`)).data,
  loginStop: async (app: string) => void (await apiClient.delete(`${at(app)}/login`)),
  disconnect: async (app: string, forget: boolean) => (await apiClient.post<AppsOverview>(`${at(app)}/disconnect`, { forget }, { timeout: 90_000 })).data,

  setChatMode: async (roomId: string, mode: ChatMode | null) => (await apiClient.put<Room>(`/rooms/rooms/${roomId}/mode`, { mode })).data,
  /** One more piece of the past, from the other app. */
  older: async (roomId: string) => (await apiClient.post<{ came: boolean; no_older: boolean }>(`/rooms/rooms/${roomId}/older`, null, { timeout: 45_000 })).data,
  again: async (messageId: string) => (await apiClient.post<Message>(`/rooms/messages/${messageId}/again`)).data,
  /** Read here; nobody over there is told. */
  readAll: async (room_ids: string[]) => void (await apiClient.post("/rooms/apps/read", { room_ids })),

  suggestions: async () => (await apiClient.get<SamePerson[]>("/rooms/apps/suggestions")).data,
  join: async (room_ids: string[]) => (await apiClient.post<AppsOverview>("/rooms/apps/joins", { room_ids })).data,
  split: async (roomId: string) => (await apiClient.delete<AppsOverview>(`/rooms/apps/joins/${roomId}`)).data,
  notSame: async (rooms: [string, string]) => void (await apiClient.post("/rooms/apps/not-same", { rooms })),

  contactCard: async (roomId: string, personId?: string | null) => (await apiClient.get<ContactCard>(`/rooms/rooms/${roomId}/contact-card`, { params: personId ? { person_id: personId } : undefined })).data,
  reach: async (roomId: string) => (await apiClient.get<Reach>(`/rooms/rooms/${roomId}/reach`)).data,
  saveContact: async (roomId: string, body: { person_id?: string; name: string; phones: string[]; link: boolean; picture: boolean; into?: string }) =>
    (await apiClient.post<{ contact_id: string; file_id: string; name: string; added_to: boolean }>(`/rooms/rooms/${roomId}/contact`, body)).data,
};
