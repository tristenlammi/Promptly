/**
 * Settings, This Promptly, Rooms' server-wide settings (``/api/admin/rooms/settings``).
 * Used by the admin panel and by the setup wizard's GIF step.
 */
import { apiClient } from "./client";

export type RoomsValue = boolean | number | string;

export interface RoomsKind {
  kind: "bool" | "int" | "choice";
  default: RoomsValue;
  min?: number;
  max?: number;
  choices?: string[];
}

export interface RoomsAdmin {
  settings: Record<string, RoomsValue>;
  kinds: Record<string, RoomsKind>;
  gif_key_set: boolean;
  facts: { attachment_max_mb: number; attachments_per_message: number; saved_gifs_per_person: number; emoji_max_edge: number };
}

export const ROOMS_ADMIN_KEY = ["admin", "rooms-settings"];

export const roomsAdminApi = {
  async get(): Promise<RoomsAdmin> {
    return (await apiClient.get<RoomsAdmin>("/admin/rooms/settings")).data;
  },
  /** ``gif_key``: omit to leave it, "" to clear it. */
  async patch(body: { settings?: Record<string, RoomsValue>; gif_key?: string }): Promise<RoomsAdmin> {
    return (await apiClient.patch<RoomsAdmin>("/admin/rooms/settings", body)).data;
  },
};
