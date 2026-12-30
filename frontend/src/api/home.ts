import { apiClient } from "@/api/client";
import type { TimeData } from "@/components/shared/overTime";

/**
 * Promptly Home: the devices in your home, through your own Home Assistant
 * (backend ``app/home``). Everything is under ``/api/home`` and is a 404
 * until an admin turns Home on. A home's devices are only ever its members'.
 *
 * A "box" is a home's one connection to a Home Assistant.
 */

/** The owner; a co-owner the owner picked (sets the home up too); a member (uses it). */
export type HomeRole = "owner" | "coowner" | "member";

export interface HomeEntity {
  id: string;
  box_id: string;
  domain: string;
  name: string;
  state: string;
  /** Area id (see ``areas``). */
  area?: string;
  unit?: string;
  /** Home Assistant's device class: temperature, motion, door… */
  cls?: string;
  /** Brightness, 0–100, for a light that's on. */
  bri?: number;
  /** Home Assistant is connected right now. */
  online: boolean;
  can_switch: boolean;
  /** A lock, or a garage door or gate: ask "are you sure?" before letting someone in. */
  careful: boolean;
  /** A garage door, a gate, or something somebody said is a door. */
  door?: boolean;
  /** "This is a door" can be said of it, or taken back. */
  markable?: boolean;
  /** A scene: the locks and doors it sets (entity ids). */
  doors?: string[];
  /** A light its room's lamp and slider leave alone. */
  apart?: boolean;
  /** A battery or another quiet reading: for warnings, the device's own panel and picking by hand. */
  aux?: boolean;
  /** A TV or speaker that can't be reached: it's off, and only its own button or remote switches it on. */
  asleep?: boolean;
  /** A meter that only counts up: its graph is how much there was in each hour or day. */
  tot?: boolean;
  /** When it last changed (or stopped answering), in seconds by the server's clock (``now``). Missing: nobody knows. */
  at?: number;
  /** Its device: a device can have several parts (a plug and its power reading). */
  dev?: string;
  /** Several speakers that play as one. */
  grp?: boolean;
  /** What its controls need beyond on and off. */
  x?: {
    /** Light: colour modes it supports; climate: its modes. */
    modes?: string[];
    /** Light warmth in kelvin, and its range. */
    k?: number;
    kmin?: number;
    kmax?: number;
    rgb?: [number, number, number];
    /** Fan speed, 0–100. */
    pct?: number;
    /** Cover position, 0 (closed) – 100 (open). */
    pos?: number;
    /** Climate: target and current temperature, range and step. */
    target?: number;
    cur?: number;
    min?: number;
    max?: number;
    step?: number;
    /** Air con: its fan speeds and the one it's on; what it's doing now (heating, cooling, idle); humidity. */
    fans?: string[];
    fan?: string;
    act?: string;
    hum?: number;
    /** Air con: the mode it was last on in ("On" brings that back). */
    last?: string;
    /** Ducted air con: the unit's entity id, on the unit and on each of its zones. */
    sys?: string;
    /** Ducted air con: this is one zone of ``sys``. */
    zone?: boolean;
    /** Media: volume 0–100, what's playing. */
    vol?: number;
    title?: string;
    artist?: string;
    muted?: boolean;
    /** Media: where it's playing from, and where it can. */
    src?: string;
    srcs?: string[];
    /** Media: the speakers playing together with this one (itself included). */
    members?: string[];
    /** Media: there's a picture of what's playing. Changes when the picture does. */
    art?: string;
    /** Fan: turning its head. */
    osc?: boolean;
    /** Scene: it sets a lock, a garage door or a gate (or could), so it asks first. */
    opens?: boolean;
    /** Vacuum: battery, 0–100. */
    bat?: number;
    /**
     * What it says it can do: "play", "pause", "next", "prev", "stop", "vol",
     * "mute", "src", "on", "off", "group" (media); "temp", "fan" (air con);
     * "open", "close", "pos", "stop" (cover); "speed", "osc" (fan);
     * "start", "pause", "stop", "dock", "locate" (vacuum). Missing = not told.
     */
    can?: string[];
  };
}

export type HomeAction =
  | "turn_on" | "turn_off" | "toggle" | "set" | "speed" | "open" | "close" | "stop" | "position"
  | "temperature" | "mode" | "play" | "pause" | "volume" | "lock" | "unlock"
  | "fan" | "next" | "prev" | "mute" | "source" | "join" | "unjoin" | "oscillate" | "start" | "dock" | "locate" | "run";

export interface HomeBox {
  id: string;
  name: string;
  online: boolean;
  last_seen_at: string | null;
  added_at: string | null;
  /** Why it isn't connected, in words. ``null`` while it's on its way (or connected). */
  trouble: string | null;
  /** It isn't trying any more: only a new token puts this right. */
  waits?: boolean;
}

/** What a room's card can take its numbers and marks from: one device each. */
export type RoomPick = "temp" | "hum" | "speaker" | "air";
/** Where the page's numbers come from: a device's id, or ``null`` for nothing. The same for everyone in the home. */
export interface RoomShows extends Record<RoomPick, string | null> {
  /** Lights its lamp and slider leave alone. */
  lights_out: string[];
  /** The ones somebody picked. */
  chosen: string[];
  /** The ones that show nothing because it could be several. */
  several: string[];
}
export interface HomeShows {
  temp: string | null;
  /** Not in the count of lights that are on. */
  lights_out: string[];
  /** Not in the facts' "Locked". */
  doors_out: string[];
  /** What the headline doesn't warn about. */
  quiet: string[];
  chosen: string[];
  several: string[];
}
export interface Shows {
  rooms: Record<string, RoomShows>;
  home: HomeShows;
}

export interface HomeDevices {
  rev: number;
  boxes: HomeBox[];
  areas: { id: string; name: string }[];
  entities: HomeEntity[];
  shows: Shows;
  /** The home asks for its PIN before anything is unlocked or opened. */
  pin?: boolean;
  /** The server's clock, in seconds, when it said this. */
  now?: number;
}

/** What a device said before now. */
export type Span = "day" | "week" | "month";
export interface Past extends TimeData {
  range: Span;
  /** When what Home Assistant has begins; ``null`` when it has nothing. */
  from: number | null;
  /** All the bars together. */
  sum?: number;
  /** How often it went on or was opened, and for how many seconds in all. */
  times?: number;
  for?: number;
}

/** What to send to put lights back as they were; missing when there's nothing to. */
export type Undoable = { undo?: string | null };

export interface Home extends HomeDevices {
  id: string;
  name: string;
  role: HomeRole;
  /** Owner or co-owner: looks after the home. Members use it. */
  can_manage: boolean;
  members: { id: string; name: string; username: string; role: HomeRole }[];
}

/** One card of a home: on its page, or on Today (``home/board/layout.ts`` says what each kind is). */
export type WidgetType = "device" | "room" | "scenes" | "group" | "music" | "lights" | "doors" | "batteries" | "automations" | "rest";
/** How large it starts; where it is put and how large it is made is in ``at``. */
export type WidgetSize = "s" | "m" | "l";
export interface HomeWidget {
  id: string;
  type: WidgetType;
  size: WidgetSize;
  title?: string;
  key?: string;
  area?: string;
  items?: string[];
  /** Where it was put, for each kind of screen: column, row, width and height in cells. */
  at?: Partial<Record<"wide" | "narrow" | "phone", [number, number, number, number]>>;
}
/** One of them on Today. */
export interface TodayHome {
  id: string;
  home: string;
  widget: HomeWidget;
}

export type HomeState = ({ changed: true } & HomeDevices) | { changed: false; rev: number };

export const homeApi = {
  available: () => apiClient.get<{ available: boolean }>("/home/available").then((r) => r.data.available === true).catch(() => false),
  homes: () => apiClient.get<{ homes: Home[] }>("/home").then((r) => r.data.homes),
  /** Whether this person may connect an address on the server's own network. */
  near: () => apiClient.get<{ near: boolean }>("/home").then((r) => r.data.near === true).catch(() => true),
  state: (homeId: string, after: number) => apiClient.get<HomeState>(`/home/${homeId}/state`, { params: { after } }).then((r) => r.data),
  // ---- a home's one Home Assistant. The token goes in and never comes back. ----
  /** Tried first; kept only if it works. Without a home, one is made. */
  connect: (body: { address: string; token: string; home_id?: string }) => apiClient.post<{ home_id: string; box_id: string }>("/home/connect", body, { timeout: 60_000 }).then((r) => r.data),
  connection: (h: string, b: string) => apiClient.get<{ address: string; trouble: string | null }>(`/home/${h}/boxes/${b}/connection`).then((r) => r.data),
  changeConnection: (h: string, b: string, body: { address: string; token: string }) => apiClient.put(`/home/${h}/boxes/${b}/connection`, body, { timeout: 60_000 }).then(() => undefined),
  disconnect: (h: string, b: string) => apiClient.delete(`/home/${h}/boxes/${b}`).then(() => undefined),
  act: (homeId: string, body: { box_id: string; entity_id: string; action: HomeAction; value?: unknown; /** "Yes, I'm sure", and the home's PIN if it has one: for unlocking and opening. */ confirm?: boolean; pin?: string }) =>
    apiClient.post<Undoable>(`/home/${homeId}/act`, body).then((r) => r.data),
  rename: (homeId: string, name: string) => apiClient.patch(`/home/${homeId}`, { name }).then(() => undefined),
  addMember: (homeId: string, username: string) => apiClient.post(`/home/${homeId}/members`, { username }).then(() => undefined),
  removeMember: (homeId: string, userId: string) => apiClient.delete(`/home/${homeId}/members/${userId}`).then(() => undefined),
  /** The owner makes someone a co-owner, or takes that back. */
  setRole: (homeId: string, userId: string, role: "coowner" | "member") => apiClient.patch(`/home/${homeId}/members/${userId}`, { role }).then(() => undefined),
  /** The owner hands the home to someone in it, and stays on as a co-owner or leaves. */
  passOn: (homeId: string, userId: string, leave: boolean) => apiClient.put(`/home/${homeId}/owner`, { user_id: userId, leave }).then(() => undefined),
  /** The owner deletes the home. Home Assistant keeps everything. */
  deleteHome: (homeId: string) => apiClient.delete(`/home/${homeId}`).then(() => undefined),

  // ---- what Promptly keeps about the devices itself; nothing is written into Home Assistant ----
  orderRooms: (h: string, b: string, order: string[]) => apiClient.put(`/home/${h}/boxes/${b}/rooms/order`, { order }).then(() => undefined),
  /** What one value on the page comes from. ``area`` "" is the whole home. ``value``: an id, "" for nothing, ``null`` for as it comes; or the ids left out. */
  choose: (h: string, b: string, body: { area: string; what: string; value: string | null | string[] }) => apiClient.put(`/home/${h}/boxes/${b}/shows`, body).then(() => undefined),
  /** "This is a door", for one that's wired as a plain switch. Taking it back takes the home's PIN, if it has one. */
  markDoor: (h: string, b: string, body: { entity_id: string; on: boolean; pin?: string }) => apiClient.put(`/home/${h}/boxes/${b}/door`, body).then(() => undefined),
  /** All of a room's lights, on or off. */
  roomLights: (h: string, b: string, area: string, to: { on: boolean } | { bri: number }) => apiClient.post<Undoable>(`/home/${h}/boxes/${b}/rooms/${area}/lights`, to).then((r) => r.data),
  /** Every light in the home, off. */
  lightsOff: (h: string) => apiClient.post<Undoable & { failed: number }>(`/home/${h}/lights/off`).then((r) => r.data),
  /** Lights as they were before a scene, a room or the whole home was switched. Never unlocks or opens. */
  undo: (h: string, token: string) => apiClient.post(`/home/${h}/undo`, { token }).then(() => undefined),
  // ---- the PIN asked for before anything is unlocked or opened ----
  /** ``forgot``: what this person can use instead of a forgotten PIN. */
  pin: (h: string) => apiClient.get<{ set: boolean; forgot: "code" | "password" | null }>(`/home/${h}/pin`).then((r) => r.data),
  setPin: (h: string, body: { pin: string; current?: string; proof?: string }) => apiClient.put(`/home/${h}/pin`, body).then(() => undefined),
  pinOff: (h: string, body: { current?: string; proof?: string }) => apiClient.post(`/home/${h}/pin/off`, body).then(() => undefined),
  // ---- your own layout of a home's page (yours alone; ``null`` until you customise it) ----
  layout: (h: string) => apiClient.get<{ widgets: unknown[] | null }>(`/home/${h}/layout`).then((r) => r.data.widgets),
  saveLayout: (h: string, widgets: unknown[]) => apiClient.put<{ widgets: unknown[] }>(`/home/${h}/layout`, { widgets }).then((r) => r.data.widgets),
  resetLayout: (h: string) => apiClient.delete(`/home/${h}/layout`).then(() => undefined),
  /** What one device said over the last day, week or month, out of Home Assistant's own memory. */
  past: (h: string, b: string, entity: string, range: Span) => apiClient.get<Past>(`/home/${h}/boxes/${b}/history/${entity}`, { params: { range }, timeout: 40_000 }).then((r) => r.data),
  /** The picture of what a speaker is playing (Home Assistant fetches it). */
  art: (h: string, b: string, entity: string) => apiClient.get<Blob>(`/home/${h}/boxes/${b}/art/${entity}`, { responseType: "blob" }).then((r) => r.data),
};

// ---- Settings, This Promptly, Home ----

export const homeAdminApi = {
  settings: () => apiClient.get<{ enabled: boolean }>("/admin/home/settings").then((r) => r.data),
  setEnabled: (enabled: boolean) => apiClient.patch<{ enabled: boolean }>("/admin/home/settings", { enabled }).then((r) => r.data),
};
