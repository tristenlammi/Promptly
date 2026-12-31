import { API_BASE_URL, apiClient } from "@/api/client";
import type { CallServerEvent, DmCall } from "@/api/dmCalls";
import type { AppsOverview, OutsideFields } from "@/api/roomApps";
import type { VoiceChannelSettings, VoiceMember, VoiceServerEvent, VoiceWhere } from "@/api/voiceChannels";

/**
 * Rooms — spaces of text rooms + direct messages (docs/rooms-plan.md).
 * Everything lives under ``/api/rooms``. The live feed is a separate
 * fetch-based SSE stream (``useRoomsEvents``).
 */

export type NotifyLevel = "all" | "mentions" | "none";
export type SpaceRole = "owner" | "admin" | "member";
/** ``bridge``: a chat of another app, yours alone (``api/roomApps.ts``). */
export type RoomKind = "text" | "dm" | "group" | "voice" | "bridge";
export type MessageKind = "user" | "promptly" | "system";

export interface RoomUser {
  id: string;
  username: string;
  /** What *you* call them (your Contacts), when that's something of your own.
   *  For you only: never put it in anything that's sent. */
  name?: string;
  /** The short one: "Dad", "Ann". */
  short?: string;
  avatar_url: string | null;
  color: string | null;
  /** Somebody at another app (which one), not a person of this server. */
  outside?: string;
}

/** What a message is besides its words. */
export interface MessageWhat {
  type: "photo" | "video" | "media" | "file" | "voice" | "poll" | "plan" | "place" | "live" | "gif" | "share" | "call";
  count: number;
  thumb_url?: string | null;
}

export interface RoomPreview {
  seq?: number;
  author_id: string | null;
  body: string;
  kind: MessageKind;
  deleted?: boolean;
  what?: MessageWhat | null;
  meta?: Record<string, unknown> | null;
  created_at?: string | null;
}

export interface Room extends OutsideFields {
  id: string;
  space_id: string | null;
  kind: RoomKind;
  name: string;
  topic: string | null;
  position: number;
  last_seq: number;
  last_message_at: string | null;
  last_read_seq: number;
  unread: number;
  mentions: number;
  /** Your override for this room (null = inherit the space / "all"). */
  notify: NotifyLevel | null;
  /** Quiet until then, whatever the level ("mute for a while"). */
  muted_until?: string | null;
  /** Out of your list until somebody writes. */
  hidden?: boolean;
  /** Kept at the top of your list. */
  pinned_at?: string | null;
  /** Everything up to here was said before you came. */
  from_seq?: number;
  /** How far each other person has got (Delivered / Seen). Absent in very
   *  big groups, and when the server has receipts off. */
  receipts?: Record<string, { read: number; delivered: number }>;
  /** DMs: the member ids (you included). */
  members?: string[];
  preview?: RoomPreview | null;
  /** 1:1 conversations: you blocked the other person. */
  blocked?: boolean;
  /** 1:1 conversations: false when a block (either way) closed it. */
  can_send?: boolean;
  /** Voice channels (kind "voice"): their settings (Calls). */
  voice?: VoiceChannelSettings;
}

/** A group. (The server's older word for it is a space.) */
export interface Space {
  id: string;
  name: string;
  emoji: string | null;
  color: string | null;
  picture_url?: string | null;
  /** The chat itself; its other rooms are topics. */
  main_room_id?: string | null;
  role: SpaceRole;
  notify: NotifyLevel;
  /** The whole space is quiet until then. */
  muted_until?: string | null;
  member_ids: string[];
  rooms: Room[];
  /** Optional: per-member roles, if the server sends them. */
  member_roles?: Record<string, SpaceRole>;
  /** The space's own emoji, written ``:name:`` in messages and reactions. */
  emojis?: SpaceEmoji[];
}

export interface SpaceEmoji {
  id: string;
  name: string;
  url: string;
  animated: boolean;
  created_by: string | null;
}

export type GifProvider = "giphy" | "klipy";

/** A GIF from the GIF library, as a message carries it (``meta.gif``). A
 *  reference: the picture is loaded from the library, never copied here. */
export interface LibraryGif {
  provider: GifProvider;
  id: string;
  url: string;
  preview_url?: string | null;
  page_url?: string | null;
  width?: number | null;
  height?: number | null;
  title?: string | null;
}

/** What the page needs to search the GIF library (null: search is off). */
export interface GifSearchConfig {
  provider: GifProvider;
  key: string;
  rating: "family" | "teen" | "all";
}

/** One of your saved GIFs: your own file, or a library GIF. */
export type SavedGif =
  | { id: string; source: "own"; url: string; filename: string; mime: string; size: number; width: number | null; height: number | null }
  | { id: string; source: "provider"; gif: LibraryGif; width: number | null; height: number | null };

/** A link's preview card (``meta.preview``). */
export interface LinkPreview {
  url: string;
  title: string;
  description: string;
  site: string;
  image: boolean;
  image_url?: string;
  w?: number;
  h?: number;
}

const GIF_HOSTS: Record<GifProvider, string> = { giphy: "giphy.com", klipy: "klipy.com" };

/** True when ``url`` is an https address on that library's own hosts. The
 *  server checks the same before a message is stored. */
export function isLibraryUrl(provider: string, url: unknown): url is string {
  const base = GIF_HOSTS[provider as GifProvider];
  if (!base || typeof url !== "string") return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === base || u.hostname.endsWith(`.${base}`));
  } catch {
    return false;
  }
}

/** A message's library GIF, if it carries a well-formed one. */
export function gifOf(m: { meta: Record<string, unknown> | null }): (LibraryGif & { has_note: boolean }) | null {
  const g = m.meta?.gif as Record<string, unknown> | undefined;
  if (!g || typeof g !== "object" || typeof g.provider !== "string" || !isLibraryUrl(g.provider, g.url)) return null;
  const num = (v: unknown) => (typeof v === "number" && v > 0 ? v : null);
  return {
    provider: g.provider as GifProvider,
    id: typeof g.id === "string" ? g.id : "",
    url: g.url,
    preview_url: isLibraryUrl(g.provider, g.preview_url) ? g.preview_url : null,
    page_url: isLibraryUrl(g.provider, g.page_url) ? g.page_url : null,
    width: num(g.width),
    height: num(g.height),
    title: typeof g.title === "string" ? g.title : "",
    has_note: g.has_note === true,
  };
}

/** A message's link preview, if it has one to show. */
export function previewOf(m: { meta: Record<string, unknown> | null }): LinkPreview | null {
  const p = m.meta?.preview as Record<string, unknown> | undefined;
  if (!p || typeof p !== "object" || p.removed === true || typeof p.url !== "string" || typeof p.title !== "string" || !p.title) return null;
  if (!/^https?:/i.test(p.url)) return null;
  return {
    url: p.url,
    title: p.title,
    description: typeof p.description === "string" ? p.description : "",
    site: typeof p.site === "string" ? p.site : "",
    image: p.image === true && typeof p.image_url === "string",
    image_url: typeof p.image_url === "string" ? p.image_url : undefined,
    w: typeof p.w === "number" ? p.w : undefined,
    h: typeof p.h === "number" ? p.h : undefined,
  };
}

export interface Bootstrap {
  me: RoomUser;
  spaces: Space[];
  dms: Room[];
  users: Record<string, RoomUser>;
  /** Calls: voice is on for you. Absent on servers without Calls. */
  voice_available?: boolean;
  /** Calls: who's in each voice channel now (empty channels left out). */
  voice?: Record<string, VoiceMember[]>;
  /** Calls: where you are in voice, if anywhere. */
  voice_me?: VoiceWhere | null;
  /** Calls: the server's caps (null when voice is off for you). */
  voice_limits?: { max_participants: number; max_stream: "720p30" | "1080p30" | "1080p60" } | null;
  /** Calls: live DM calls in your conversations. */
  calls?: DmCall[];
  /** Calls: missed calls you haven't seen (the Calls tab's badge). */
  calls_missed?: number;
  /** GIF search (null: off) and whether links get preview cards. */
  media?: { gif_search: GifSearchConfig | null; link_previews: boolean };
  /** What the admin has on for everyone (absent on an older server: all on). */
  features?: RoomFeatures;
  /** Your other chat apps. Null or absent: there is no such thing here. */
  apps?: AppsOverview | null;
}

export interface RoomFeatures {
  voice_messages: boolean;
  /** How long one voice message may be. */
  voice_max_seconds: number;
  polls: boolean;
}

export interface Attachment {
  id: string;
  filename: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  url: string;
  thumb_url: string | null;
  /** A GIF or animated WebP: played in the chat. */
  animated?: boolean;
}

/** A file its sender has since removed (Files → Rooms uploads): a name to
 *  show as "File removed", nothing to open. */
export interface RemovedAttachment {
  id: string;
  filename: string;
  mime: string;
}

/** How big a file can be in Rooms, and where the big ones go. */
export interface RoomUploadPolicy {
  max_bytes: number;
  /** Up to this, one request; over it, in pieces that can resume. */
  direct_max_bytes: number;
  tus_endpoint: string | null;
}

/** One of your own Rooms uploads, as Files → Rooms uploads lists it. */
export interface MyRoomUpload extends Attachment {
  room_id: string;
  /** "Family · general", or who the conversation is with. */
  room: string;
  message_id: string | null;
  /** False: attached but not sent yet (it goes after a day). */
  sent: boolean;
  voice: boolean;
  created_at: string | null;
}

export interface MyRoomUploads {
  items: MyRoomUpload[];
  next_before: string | null;
  count: number;
  bytes: number;
}

export interface Reaction {
  emoji: string;
  user_ids: string[];
}

export interface ReplySnippet {
  id: string;
  /** Optional: lets "tap the quote" jump straight there. */
  seq?: number;
  author_id: string | null;
  kind?: MessageKind;
  body: string;
  deleted: boolean;
  what?: MessageWhat | null;
}

export interface Message {
  id: string;
  room_id: string;
  seq: number;
  author_id: string | null;
  kind: MessageKind;
  body: string;
  reply_to: ReplySnippet | null;
  mentions: string[];
  reactions: Reaction[];
  attachments: Attachment[];
  /** Files the sender has since removed. */
  removed_attachments?: RemovedAttachment[];
  pinned: boolean;
  edited_at: string | null;
  deleted: boolean;
  created_at: string;
  meta: Record<string, unknown> | null;
  /** Echo of the sender's ``client_id`` (top level or ``meta.client_id``). */
  client_id?: string | null;
  /** A poll's live count (the poll itself is ``meta.poll``). */
  poll?: PollState;
}

/** A voice message (``meta.voice``): its recording is the one attachment. */
export interface VoiceMeta {
  att: string;
  duration_ms: number;
  /** The waveform: levels 0–1. */
  peaks: number[];
  /** There's a copy every browser can play (``url + "&play=1"``). */
  play: boolean;
  /** Its words: on their way, here, not made on this server, or failed. */
  state: "pending" | "done" | "off" | "failed";
  transcript?: string;
}

export function voiceOf(m: { meta: Record<string, unknown> | null }): VoiceMeta | null {
  const v = m.meta?.voice as Partial<VoiceMeta> | undefined;
  if (!v || typeof v !== "object" || typeof v.att !== "string") return null;
  return {
    att: v.att,
    duration_ms: typeof v.duration_ms === "number" && Number.isFinite(v.duration_ms) ? v.duration_ms : 0,
    peaks: Array.isArray(v.peaks) ? v.peaks.filter((x): x is number => typeof x === "number" && Number.isFinite(x)) : [],
    play: v.play === true,
    state: v.state === "done" || v.state === "off" || v.state === "failed" ? v.state : "pending",
    transcript: typeof v.transcript === "string" ? v.transcript : undefined,
  };
}

/** What's sent with a voice message: the uploaded recording and what the
 *  page measured (the server reads the audio itself and corrects both). */
export interface VoiceSend {
  attachment_id: string;
  duration_ms: number;
  peaks: number[];
}

/** A poll (``meta.poll``). */
export interface PollMeta {
  question: string;
  options: { id: string; text: string }[];
  multiple: boolean;
  anonymous: boolean;
  closes_at: string | null;
  closed_at: string | null;
  /** It became this plan. */
  planned?: { event_id: string; start: string; all_day: boolean } | null;
}

export interface PollState {
  counts: Record<string, number>;
  /** How many people have voted. */
  voters_total: number;
  closed: boolean;
  /** Who picked each answer (never sent for an anonymous poll). */
  voters?: Record<string, string[]>;
  /** Your own answers, when the server was answering you. */
  mine?: string[];
}

export function pollOf(m: { meta: Record<string, unknown> | null }): PollMeta | null {
  const p = m.meta?.poll as Partial<PollMeta> | undefined;
  if (!p || typeof p !== "object" || typeof p.question !== "string" || !Array.isArray(p.options)) return null;
  const options = p.options.filter((o): o is { id: string; text: string } => !!o && typeof o.id === "string" && typeof o.text === "string");
  if (options.length < 2) return null;
  return {
    question: p.question,
    options,
    multiple: p.multiple === true,
    anonymous: p.anonymous === true,
    closes_at: typeof p.closes_at === "string" ? p.closes_at : null,
    closed_at: typeof p.closed_at === "string" ? p.closed_at : null,
    planned: p.planned && typeof p.planned === "object" && typeof p.planned.event_id === "string" && typeof p.planned.start === "string" ? p.planned : null,
  };
}

/** Somebody shares where they are with the chat (``meta.live``). */
export interface LiveMeta {
  until: string;
  /** Where they're going, when it's until they arrive. */
  to: string | null;
  ended_at?: string | null;
  arrived?: boolean;
}

export function liveOf(m: { meta: Record<string, unknown> | null }): LiveMeta | null {
  const l = m.meta?.live as Partial<LiveMeta> | undefined;
  if (!l || typeof l !== "object" || typeof l.until !== "string") return null;
  return { until: l.until, to: typeof l.to === "string" ? l.to : null, ended_at: typeof l.ended_at === "string" ? l.ended_at : null, arrived: l.arrived === true };
}

/** A line about the group itself (``meta.who``), to write with your names. */
export interface GroupLine {
  act: "started" | "added" | "left" | "removed" | "renamed" | "picture" | "topic" | "voice";
  by: string;
  people: string[];
  text: string;
}

export function groupLineOf(m: { meta?: Record<string, unknown> | null }): GroupLine | null {
  const w = m.meta?.who as Partial<GroupLine> | undefined;
  if (!w || typeof w !== "object" || typeof w.act !== "string" || typeof w.by !== "string") return null;
  return { act: w.act, by: w.by, people: Array.isArray(w.people) ? w.people.filter((x): x is string => typeof x === "string") : [], text: typeof w.text === "string" ? w.text : "" };
}

export interface LiveWhere {
  live: boolean;
  until: string;
  at: { lat: number; lon: number; age_s: number | null; state: string } | null;
  to_go_m?: number;
}

export interface MyLive {
  message_id: string;
  room_id: string;
  until: string;
  to: string | null;
}

/** A photo, video or file of a chat, with the message it came in. */
export interface MediaItem extends Attachment {
  message_id: string;
  room_id: string;
  seq: number;
  author_id: string | null;
  body: string;
  created_at: string | null;
}

/** The line under a chat kept at the top. */
export interface ComingUp {
  plan?: { id: string; event_id: string; title: string; start: string; end: string | null; all_day: boolean; my_status: string | null };
  poll?: { message_id: string; room_id: string; seq: number; question: string };
}

export interface Found {
  messages: SearchHit[];
  photos: MediaItem[];
  files: MediaItem[];
}

/** A group you already have with exactly the people you picked. */
export interface SameGroup {
  id: string;
  room_id: string;
  name: string;
}

export interface PollDraft {
  question: string;
  options: string[];
  multiple: boolean;
  anonymous: boolean;
  closes_at: string | null;
}

/** A place sent from P Maps (a message's ``meta.place``): drawn as a card. */
export interface SharedPlace {
  name: string;
  address?: string | null;
  lat: number;
  lon: number;
}

/** A message's place, if it carries a well-formed one. */
export function placeOf(m: { meta: Record<string, unknown> | null }): (SharedPlace & { has_note: boolean }) | null {
  const p = m.meta?.place as Record<string, unknown> | undefined;
  if (!p || typeof p !== "object" || typeof p.name !== "string" || typeof p.lat !== "number" || typeof p.lon !== "number") return null;
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon) || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) return null;
  return { name: p.name, address: typeof p.address === "string" && p.address ? p.address : null, lat: p.lat, lon: p.lon, has_note: p.has_note === true };
}

export interface MessagePage {
  messages: Message[];
  has_more_before: boolean;
  has_more_after: boolean;
}

export interface SearchHit {
  message: Message;
  room_id: string;
}

export interface SpaceMemberRow {
  user_id: string;
  role: SpaceRole;
}

export type RoomEvent =
  | { type: "message"; message: Message }
  | { type: "message_edit"; message: Message }
  | { type: "message_delete"; room_id: string; id: string }
  | { type: "reaction"; room_id: string; message_id: string; reactions: Reaction[] }
  /** An answer to a plan, or it moved. */
  | { type: "plan"; event_id: string }
  | { type: "poll"; room_id: string; message_id: string; poll: PollState }
  | { type: "read"; room_id: string; seq: number }
  /** Someone else in a conversation got / read further. */
  | { type: "receipt"; room_id: string; user_id: string; read: number; delivered: number }
  | { type: "typing"; room_id: string; user_id: string }
  | { type: "promptly_thinking"; room_id: string; on: boolean }
  /** ``users``: the names in it, when a call opened it for you (Calls). */
  | { type: "room"; room: Room; users?: Record<string, RoomUser> }
  | { type: "room_delete"; room_id: string }
  | { type: "space"; space_id: string }
  | { type: "space_delete"; space_id: string }
  /** Something came to the bell, was read elsewhere or dealt with. */
  | { type: "bell" }
  /** Something about your other chat apps: connected, hidden, joined… */
  | { type: "apps" }
  | { type: "outside_person"; person: RoomUser }
  | { type: "outside_gone"; room_ids: string[] }
  // Calls: voice channels' live state (handled by rtc/voice).
  | VoiceServerEvent
  // Calls: DM calls ringing, live and ended (handled by rtc/call).
  | CallServerEvent;

export const ROOMS_EVENTS_PATH = "/rooms/events";

/** A big file goes up in pieces this size: small enough that a phone's
 *  dropped connection loses little, big enough not to crawl. */
const ROOM_CHUNK = 16 * 1024 * 1024;

/** What to say when a file is over the limit for Rooms. */
export function tooBigForRooms(name: string, maxBytes: number): string {
  const gb = maxBytes >= 1024 ** 3;
  const limit = gb ? `${Math.round(maxBytes / 1024 ** 3)} GB` : `${Math.round(maxBytes / 1024 ** 2)} MB`;
  return `${name} is over ${limit}, the most a file can be in Rooms. Put it in your files, then use Send to… to share it here.`;
}

/** When a "Remind me" on a message is due. */
export type RemindWhen = "hour" | "evening" | "tomorrow" | "none";
export const REMIND_CHOICES: { when: RemindWhen; label: string }[] = [
  { when: "hour", label: "In an hour" },
  { when: "evening", label: "This evening" },
  { when: "tomorrow", label: "Tomorrow morning" },
  { when: "none", label: "Just add to Tasks" },
];

export const roomsApi = {
  async bootstrap(): Promise<Bootstrap> {
    const { data } = await apiClient.get<Bootstrap>("/rooms/bootstrap");
    return data;
  },

  // ---- spaces ----
  /** Start a group. With people you already have a group with, the answer is
   *  that group (``same``) unless ``again``. */
  async createSpace(body: { name: string; emoji?: string | null; color?: string | null; user_ids?: string[]; again?: boolean }): Promise<Space | { same: SameGroup[] }> {
    const { data } = await apiClient.post<Space | { same: SameGroup[] }>("/rooms/spaces", body);
    return data;
  },
  /** Undo deleting a group (for a minute). */
  async restoreSpace(id: string): Promise<void> {
    await apiClient.post(`/rooms/spaces/${id}/restore`);
  },
  async setSpacePicture(id: string, file: Blob): Promise<void> {
    const form = new FormData();
    form.append("file", file, "group.jpg");
    await apiClient.put(`/rooms/spaces/${id}/picture`, form, { headers: { "Content-Type": "multipart/form-data" } });
  },
  async removeSpacePicture(id: string): Promise<void> {
    await apiClient.delete(`/rooms/spaces/${id}/picture`);
  },
  async updateSpace(id: string, body: { name?: string; emoji?: string | null; color?: string | null }): Promise<void> {
    await apiClient.patch(`/rooms/spaces/${id}`, body);
  },
  async deleteSpace(id: string): Promise<void> {
    await apiClient.delete(`/rooms/spaces/${id}`);
  },
  async addSpaceMembers(id: string, user_ids: string[], history = false): Promise<{ added: string[]; skipped: string[] }> {
    const { data } = await apiClient.post<{ added: string[]; skipped: string[] }>(`/rooms/spaces/${id}/members`, { user_ids, history });
    return data;
  },
  async setSpaceMemberRole(id: string, userId: string, role: SpaceRole): Promise<void> {
    await apiClient.patch(`/rooms/spaces/${id}/members/${userId}`, { role });
  },
  /** Take somebody out, or leave. ``next``: who looks after the group then. */
  async removeSpaceMember(id: string, userId: string, next?: string | null): Promise<void> {
    await apiClient.delete(`/rooms/spaces/${id}/members/${userId}`, { params: next ? { next } : undefined });
  },
  async setSpaceNotify(id: string, notify: NotifyLevel): Promise<void> {
    await apiClient.patch(`/rooms/spaces/${id}/me`, { notify });
  },
  /** Mute the whole space until then (null: unmute). */
  async setSpaceMute(id: string, muted_until: string | null): Promise<void> {
    await apiClient.patch(`/rooms/spaces/${id}/me`, { muted_until });
  },

  // ---- rooms ----
  async createRoom(spaceId: string, body: { name: string; topic?: string | null; kind?: "text" | "voice" }): Promise<Room> {
    const { data } = await apiClient.post<Room>(`/rooms/spaces/${spaceId}/rooms`, body);
    return data;
  },
  async updateRoom(
    id: string,
    body: { name?: string; topic?: string | null; position?: number },
  ): Promise<Room | null> {
    const { data } = await apiClient.patch<Room | null>(`/rooms/rooms/${id}`, body);
    return data ?? null;
  },
  async deleteRoom(id: string): Promise<void> {
    await apiClient.delete(`/rooms/rooms/${id}`);
  },
  async restoreRoom(id: string): Promise<void> {
    await apiClient.post(`/rooms/rooms/${id}/restore`);
  },
  /** Where an old address leads now. */
  async where(id: string): Promise<string> {
    const { data } = await apiClient.get<{ room_id: string }>(`/rooms/rooms/${id}/where`);
    return data.room_id;
  },
  /** A chat's photos and videos, or its other files, newest first. */
  async media(id: string, kind: "photos" | "files", before?: string | null, limit = 60): Promise<{ items: MediaItem[]; next: string | null }> {
    const { data } = await apiClient.get<{ items: MediaItem[]; next: string | null }>(`/rooms/rooms/${id}/media`, { params: { kind, limit, ...(before ? { before } : {}) } });
    return data;
  },
  /** The next plan and the poll to answer, for each chat kept at the top. */
  async comingUp(): Promise<Record<string, ComingUp>> {
    const { data } = await apiClient.get<Record<string, ComingUp>>("/rooms/next");
    return data;
  },
  async find(q: string, roomId?: string | null): Promise<Found> {
    const { data } = await apiClient.get<Found>("/rooms/find", { params: roomId ? { q, room_id: roomId } : { q } });
    return data;
  },
  async updateMyRoom(
    id: string,
    body: { notify?: NotifyLevel | null; muted_until?: string | null; hidden?: boolean; pinned?: boolean },
  ): Promise<Room | null> {
    const { data } = await apiClient.patch<Room | null>(`/rooms/rooms/${id}/me`, body);
    return data ?? null;
  },

  // ---- DMs ----
  async openDm(user_ids: string[]): Promise<Room> {
    const { data } = await apiClient.post<Room>("/rooms/dms", { user_ids });
    return data;
  },

  // ---- messages ----
  async messages(
    roomId: string,
    params: { before?: number; after?: number; around?: number; near?: string; limit?: number } = {},
  ): Promise<MessagePage> {
    const { data } = await apiClient.get<MessagePage>(`/rooms/rooms/${roomId}/messages`, {
      params: { limit: 50, ...params },
    });
    return data;
  },
  async send(
    roomId: string,
    body: {
      body: string;
      reply_to_id?: string | null;
      attachment_ids?: string[];
      client_id?: string;
      place?: SharedPlace | null;
      gif?: LibraryGif | null;
      voice?: VoiceSend | null;
      poll?: PollDraft | null;
    },
  ): Promise<Message> {
    const { data } = await apiClient.post<Message>(`/rooms/rooms/${roomId}/messages`, body);
    return data;
  },
  async editMessage(id: string, body: { body?: string; pinned?: boolean }): Promise<Message | null> {
    const { data } = await apiClient.patch<Message | null>(`/rooms/messages/${id}`, body);
    return data ?? null;
  },
  async deleteMessage(id: string): Promise<void> {
    await apiClient.delete(`/rooms/messages/${id}`);
  },
  /** Undo a delete, for a minute after it: the message comes back as it was. */
  async restoreMessage(id: string): Promise<Message> {
    const { data } = await apiClient.post<Message>(`/rooms/messages/${id}/restore`);
    return data;
  },
  /** Send it on to other chats, as your own. */
  async forward(id: string, room_ids: string[]): Promise<Message[]> {
    const { data } = await apiClient.post<{ messages: Message[] }>(`/rooms/messages/${id}/forward`, { room_ids });
    return data.messages;
  },
  /** @promptly couldn't answer: once more. */
  async askAgain(id: string): Promise<void> {
    await apiClient.post(`/rooms/messages/${id}/ask-again`);
  },
  /** Your own copy of a photo or video, in your Photos. */
  async savePhoto(attachmentId: string): Promise<string> {
    const { data } = await apiClient.post<{ file_id: string }>(`/rooms/attachments/${attachmentId}/save`);
    return data.file_id;
  },
  // ---- where you are ----
  async startLive(roomId: string, body: { minutes?: number; to?: { name: string; lat: number; lon: number }; lat?: number; lon?: number; client_id?: string }): Promise<Message> {
    const { data } = await apiClient.post<Message>(`/rooms/rooms/${roomId}/live`, body);
    return data;
  },
  async liveWhere(messageId: string): Promise<LiveWhere> {
    const { data } = await apiClient.get<LiveWhere>(`/rooms/messages/${messageId}/live`);
    return data;
  },
  /** Where you're sharing where you are, right now. */
  async myLive(): Promise<MyLive[]> {
    const { data } = await apiClient.get<MyLive[]>("/rooms/live");
    return data;
  },
  async stopLive(messageId: string): Promise<Message> {
    const { data } = await apiClient.post<Message>(`/rooms/messages/${messageId}/live/stop`);
    return data;
  },
  async addReaction(id: string, emoji: string): Promise<void> {
    await apiClient.put(`/rooms/messages/${id}/reactions`, { emoji });
  },
  async removeReaction(id: string, emoji: string): Promise<void> {
    await apiClient.delete(`/rooms/messages/${id}/reactions`, { params: { emoji } });
  },
  /** "Remind me": a task in your own Tasks that links back to the message. */
  async remind(messageId: string, when: RemindWhen): Promise<{ title: string; due: string | null; time: string | null; href: string }> {
    const { data } = await apiClient.post(`/rooms/messages/${messageId}/remind`, { when });
    return data;
  },
  /** Vote, change your vote, or (with none) take it back. */
  async votePoll(messageId: string, options: string[]): Promise<PollState> {
    const { data } = await apiClient.put<{ poll: PollState }>(`/rooms/messages/${messageId}/poll/vote`, { options });
    return data.poll;
  },
  async closePoll(messageId: string): Promise<Message> {
    const { data } = await apiClient.post<Message>(`/rooms/messages/${messageId}/poll/close`);
    return data;
  },
  /** This poll became that plan. */
  async pollPlanned(messageId: string, event_id: string): Promise<Message> {
    const { data } = await apiClient.put<Message>(`/rooms/messages/${messageId}/poll/planned`, { event_id });
    return data;
  },
  async pins(roomId: string): Promise<Message[]> {
    const { data } = await apiClient.get<Message[]>(`/rooms/rooms/${roomId}/pins`);
    return data;
  },

  // ---- read state / typing / presence ----
  /** ``opened``: it is open in front of you. Only then is somebody at
   *  another app told that you've read it. */
  async markRead(roomId: string, seq: number, opened = false): Promise<void> {
    await apiClient.post(`/rooms/rooms/${roomId}/read`, { seq, opened });
  },
  /** This device has the conversation's messages up to `seq` ("Delivered"). */
  async markDelivered(roomId: string, seq: number): Promise<void> {
    await apiClient.post(`/rooms/rooms/${roomId}/delivered`, { seq });
  },
  async typing(roomId: string): Promise<void> {
    await apiClient.post(`/rooms/rooms/${roomId}/typing`);
  },
  async presence(roomId: string | null, device: string): Promise<void> {
    await apiClient.post("/rooms/presence", { room_id: roomId, device });
  },
  /** "Not looking any more", in a way that still goes out as the page is
   *  hidden or closed (a phone locking): a plain request can be dropped. */
  presenceGone(device: string, token: string | null): void {
    try {
      void fetch(`${API_BASE_URL}/rooms/presence`, {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ room_id: null, device }),
      }).catch(() => undefined);
    } catch {
      /* it lapses by itself in a few seconds */
    }
  },

  /** A ticket for the Android app's camera: photos and videos to this one
   *  conversation, and nothing else (``rooms/camera.py``). */
  async cameraTicket(roomId: string, replyToId: string | null): Promise<{ ticket: string; expires_at: number; max_bytes: number; big_max_bytes: number; tus_endpoint: string | null; title: string }> {
    const { data } = await apiClient.post(`/rooms/rooms/${roomId}/camera-ticket`, { reply_to_id: replyToId });
    return data;
  },

  // ---- attachments ----
  async uploadPolicy(): Promise<RoomUploadPolicy> {
    const { data } = await apiClient.get<RoomUploadPolicy>("/rooms/uploads/policy");
    return data;
  },
  /** Attach a file. A big one (over the policy's one-request size) goes in
   *  pieces that carry on after a dropped connection. */
  async upload(
    roomId: string,
    file: File,
    onProgress?: (fraction: number) => void,
    signal?: AbortSignal,
    policy?: RoomUploadPolicy | null,
  ): Promise<Attachment> {
    if (policy?.tus_endpoint && file.size > policy.direct_max_bytes) {
      const { tusUpload } = await import("@/lib/tusUpload");
      const id = await tusUpload({
        file,
        metadata: { filename: file.name, filetype: file.type || "application/octet-stream", room_id: roomId },
        signal: signal ?? new AbortController().signal,
        onProgress: (sent, total) => onProgress?.(total ? sent / total : 0),
        chunkSize: ROOM_CHUNK,
      });
      const { data } = await apiClient.get<Attachment>(`/rooms/uploads/${id}`);
      return data;
    }
    const form = new FormData();
    form.append("file", file, file.name);
    const { data } = await apiClient.post<Attachment>(`/rooms/rooms/${roomId}/attachments`, form, {
      headers: { "Content-Type": "multipart/form-data" },
      timeout: 0,
      signal,
      onUploadProgress: (e) => {
        if (onProgress && e.total) onProgress(e.loaded / e.total);
      },
    });
    return data;
  },

  // ---- your own Rooms uploads (Files → Rooms uploads) ----
  async myUploads(before?: string | null): Promise<MyRoomUploads> {
    const { data } = await apiClient.get<MyRoomUploads>("/rooms/uploads", { params: before ? { before } : undefined });
    return data;
  },
  /** Remove one of your own files from Rooms: its message says "File removed". */
  async removeUpload(id: string): Promise<void> {
    await apiClient.delete(`/rooms/uploads/${id}`);
  },

  // ---- GIFs ----
  async savedGifs(): Promise<SavedGif[]> {
    const { data } = await apiClient.get<SavedGif[]>("/rooms/saved-gifs");
    return data;
  },
  /** Save a GIF someone sent (your own copy), or one from the library. */
  async saveGif(body: { attachment_id: string } | { gif: LibraryGif }): Promise<SavedGif> {
    const { data } = await apiClient.post<SavedGif>("/rooms/saved-gifs", body);
    return data;
  },
  async unsaveGif(id: string): Promise<void> {
    await apiClient.delete(`/rooms/saved-gifs/${id}`);
  },
  /** A copy of one of your own Photos, as it looks there, ready to send. */
  async attachPhoto(roomId: string, fileId: string): Promise<Attachment> {
    const { data } = await apiClient.post<Attachment>(`/rooms/rooms/${roomId}/attachments/photo/${fileId}`);
    return data;
  },
  /** One of your saved GIFs as an attachment in this room, ready to send. */
  async attachSaved(roomId: string, savedId: string): Promise<Attachment> {
    const { data } = await apiClient.post<Attachment>(`/rooms/rooms/${roomId}/attachments/saved/${savedId}`);
    return data;
  },

  // ---- a space's own emoji ----
  async addEmoji(spaceId: string, name: string, file: File): Promise<SpaceEmoji> {
    const form = new FormData();
    form.append("name", name);
    form.append("file", file, file.name);
    const { data } = await apiClient.post<SpaceEmoji>(`/rooms/spaces/${spaceId}/emojis`, form, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return data;
  },
  async renameEmoji(id: string, name: string): Promise<SpaceEmoji> {
    const { data } = await apiClient.patch<SpaceEmoji>(`/rooms/emojis/${id}`, { name });
    return data;
  },
  async deleteEmoji(id: string): Promise<void> {
    await apiClient.delete(`/rooms/emojis/${id}`);
  },

  // ---- link previews ----
  /** Take the preview card off your own message (it stays off). */
  async removePreview(messageId: string): Promise<Message> {
    const { data } = await apiClient.delete<Message>(`/rooms/messages/${messageId}/preview`);
    return data;
  },

  // ---- search / people ----
  async search(q: string, roomId?: string | null): Promise<SearchHit[]> {
    const { data } = await apiClient.get<SearchHit[]>("/rooms/search", {
      params: roomId ? { q, room_id: roomId } : { q },
    });
    return data;
  },
  async people(q = ""): Promise<RoomUser[]> {
    const { data } = await apiClient.get<RoomUser[]>("/rooms/people", { params: { q } });
    return data;
  },
};
