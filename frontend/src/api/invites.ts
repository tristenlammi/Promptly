import { apiClient } from "./client";
import type { AuthResponse } from "./types";

export type InviteKind = "adult" | "child" | "guest";
export type StepKey = "app" | "notifications" | "hi";
/** What Today offers once the first days are over, one at a time. */
export type OfferKey = "photos" | "passwords" | "notifications";
export type StepState = "todo" | "done" | "skipped";

export interface SetupStep {
  key: StepKey;
  state: StepState;
}

export interface Invite {
  id: string;
  name: string;
  kind: InviteKind;
  admin: boolean;
  state: "waiting" | "expired" | "joined";
  created_at: string;
  expires_at: string;
  joined_at: string | null;
  user: { id: string; username: string; avatar_url: string | null; color: string } | null;
  steps: SetupStep[];
  finished: boolean;
}

/** The link is only ever in this one answer: the server keeps its hash. */
export interface FreshInvite extends Invite {
  url: string;
  qr: string;
}

export interface InviteStart {
  family: string;
  days: number;
  /** A default model is set, so a child or guest gets only that one. */
  one_model: boolean;
  calendars: { id: string; name: string; color: string; suggested: boolean }[];
  /** The groups in Rooms this admin may add people to. */
  groups: { id: string; name: string; emoji: string | null; color: string | null; people: number; suggested: boolean }[];
}

/** Settings, This Promptly, People: inviting someone. */
export const invitesApi = {
  async list(): Promise<Invite[]> {
    return (await apiClient.get<Invite[]>("/admin/invites")).data;
  },
  async start(): Promise<InviteStart> {
    return (await apiClient.get<InviteStart>("/admin/invites/new")).data;
  },
  async make(body: {
    name: string;
    kind: InviteKind;
    family?: string;
    calendar_ids: string[];
    groups: { id: string; history: boolean }[];
    admin: boolean;
    confirm_admin: boolean;
  }): Promise<FreshInvite> {
    return (await apiClient.post<FreshInvite>("/admin/invites", { ...body, origin: location.origin })).data;
  },
  async renew(id: string): Promise<FreshInvite> {
    return (await apiClient.post<FreshInvite>(`/admin/invites/${id}/renew`, { origin: location.origin })).data;
  },
  async takeBack(id: string): Promise<void> {
    await apiClient.delete(`/admin/invites/${id}`);
  },
};

export interface Welcome {
  name: string;
  family: string;
  kind: InviteKind;
  /** A free name to sign in with, or "" when we couldn't make one of theirs. */
  username: string;
  invited_by: { username: string | null; avatar_url: string | null; color: string | null };
}

export interface MySetup {
  steps: SetupStep[];
  offers: Partial<Record<OfferKey, "waiting" | "done" | "no">>;
  invited_by: { id: string; username: string; avatar_url: string | null; color: string } | null;
  finished: boolean;
  joining: "first" | null;
}

/** Joining, and getting a phone ready. Secrets go in the body, never a URL. */
export const joinApi = {
  async look(token: string): Promise<Welcome> {
    return (await apiClient.post<Welcome>("/join/look", { token })).data;
  },
  async join(body: { token: string; username: string; password: string }): Promise<AuthResponse> {
    let timezone: string | undefined;
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      /* an old browser: they can set it later */
    }
    return (await apiClient.post<AuthResponse>("/join", { ...body, timezone, language: navigator.language })).data;
  },
  async phone(code: string): Promise<AuthResponse> {
    return (await apiClient.post<AuthResponse>("/join/phone", { code })).data;
  },
  async phoneStart(): Promise<{ code: string; qr: string; seconds: number }> {
    return (await apiClient.post("/join/phone/start", { origin: location.origin })).data;
  },
  async phoneStatus(code: string): Promise<{ state: "waiting" | "used" | "expired" }> {
    return (await apiClient.post("/join/phone/status", { code })).data;
  },
  async setup(): Promise<MySetup | null> {
    return (await apiClient.get<MySetup | null>("/join/setup")).data;
  },
  async step(key: StepKey, state: "done" | "skipped"): Promise<MySetup> {
    return (await apiClient.post<MySetup>("/join/setup", { key, state })).data;
  },
  async finish(): Promise<MySetup> {
    return (await apiClient.post<MySetup>("/join/setup/finish")).data;
  },
  /** "no" is for good; "later" comes round again after the others. */
  async offer(key: OfferKey, said: "done" | "no" | "later"): Promise<MySetup> {
    return (await apiClient.post<MySetup>("/join/setup/offer", { key, said })).data;
  },
};

export const JOIN_SETUP_KEY = ["join-setup"] as const;
