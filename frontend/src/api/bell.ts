import { apiClient } from "@/api/client";

/** One line of the bell (``backend/app/bell``). */
export interface BellLine {
  id: string;
  /** Everything it stands for: several from the same place are one line. */
  keys: string[];
  /** The app it comes from. */
  app: string;
  kind: string;
  title: string;
  body: string;
  url: string | null;
  at: string;
  unread: boolean;
  count: number;
  /** What the others of the same line are called. */
  also: string[];
  actor: { id?: string; username: string; avatar_url?: string | null; avatar_color?: string | null } | null;
  buttons: { do: string; title: string }[];
  /** It needs you: the lower, the sooner. The board shows these. */
  rank: number | null;
  level: "danger" | "warn" | "info" | null;
  /** What the board's brief calls the same thing. */
  about: string | null;
  /** A tile of the board to go to, when you're there. */
  anchor: string | null;
  /** A call you missed: whom to call back. */
  call: { room_id: string; media: "audio" | "video" } | null;
  /** Its notifications on this device. */
  tags: string[];
  /** There until it's done, so never counted as new (a dose, a bill). */
  quiet: boolean;
}

export interface Bell {
  lines: BellLine[];
  unread: number;
}

export interface BellBack {
  key: string;
  upto: string | null;
}

export const bellApi = {
  async get(): Promise<Bell> {
    return (await apiClient.get<Bell>("/bell")).data;
  },
  /** No keys: all of it. ``undo`` puts it back. */
  async read(keys: string[] | null): Promise<Bell & { undo: BellBack[] }> {
    return (await apiClient.post<Bell & { undo: BellBack[] }>("/bell/read", { keys })).data;
  },
  async unread(back: BellBack[]): Promise<Bell> {
    return (await apiClient.post<Bell>("/bell/unread", { back })).data;
  },
  /** One of a line's buttons. */
  async do(key: string, action: string): Promise<Bell & { said: string }> {
    return (await apiClient.post<Bell & { said: string }>("/bell/do", { key, action })).data;
  },
};
