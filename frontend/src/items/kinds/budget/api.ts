import { apiClient } from "@/api/client";

import type { BudgetData } from "./types";

const K = "/items/k/budget";

/** One line of the sum, as the server made it. */
export interface SumLine {
  key: string;
  label: string;
  cents: number;
  count?: number;
  items?: { id: string; label: string; cents: number; day?: string | null; due?: string | null; paid?: boolean; note?: string; usual_cents?: number; seen?: boolean }[];
}

export interface Nudge {
  kind: "up" | "full" | "late" | "guess" | "leftover" | "sort" | "bill" | "after_cancel" | "stopped" | "price";
  text: string;
  id?: string;
  key?: string;
  cents?: number;
  count?: number;
  pay_id?: string;
  due?: string;
}

/** What's free to spend until payday, and how it was made (backend: money.py). */
export interface TheNumber {
  ok: boolean;
  needs: "pay" | "payday" | "next_pay" | null;
  say: string;
  currency: string;
  today: string;
  free_cents: number | null;
  free_text: string;
  over: boolean;
  per_day_cents: number;
  per_day_text: string;
  start: string;
  payday: string;
  payday_text: string;
  late: boolean;
  days: number;
  length: number;
  gone: number;
  lines: SumLine[];
  spent_cents: number;
  unsorted: number;
  unsorted_ids: string[];
  pot_cents: number;
  starts: string[];
  left_over_cents: number;
  help: { kind: "goal" | "bills" | "wait"; id: string | null; cents: number; text: string; button: string | null } | null;
  nudge: Nudge | null;
}

export interface WhereItWent {
  start: string;
  /** Not with this day. */
  end: string;
  total_cents: number;
  kinds: { id: string | null; name: string; cents: number; count: number }[];
  bills_cents: number;
  bill_ids: string[];
}

export interface BudgetPerson {
  id: string;
  name: string;
  avatar_url: string | null;
  color: string | null;
  owner: boolean;
  joined: boolean;
  you: boolean;
}

export interface Saving {
  /** Null: a saver at the bank that isn't a goal here. */
  id: string | null;
  name: string;
  have_cents: number;
  target_cents: number;
  each_pay_cents: number;
  there: string | null;
  account_id: string | null;
  holds?: "savings" | "bills";
}

export interface Now {
  revision: number;
  number: TheNumber;
  where: WhereItWent | null;
  bills: Record<string, { day: string; when: string }>;
  savings: Saving[];
  people: BudgetPerson[];
  mine: boolean;
  /** Earlier purchases of my own budget that can come along. */
  bring: number;
  tidy: boolean;
}

export interface Receipt {
  name: string;
  amount_cents: number | null;
  date: string;
  kind: string | null;
}

export const budgetApi = {
  now: async (fileId: string): Promise<Now> => (await apiClient.get(`${K}/${fileId}/now`)).data,
  where: async (fileId: string, start: string, end: string): Promise<WhereItWent> => (await apiClient.get(`${K}/${fileId}/where`, { params: { start, end } })).data,
  ask: async (fileId: string, text: string): Promise<{ answer: string | null; more: string }> => (await apiClient.post(`${K}/${fileId}/ask`, { text })).data,
  kind: async (fileId: string, name: string): Promise<{ kind: string | null }> => (await apiClient.post(`${K}/${fileId}/kind`, { name })).data,
  tidy: async (fileId: string): Promise<{ moves: { id: string; name: string; to: string; count: number }[]; kinds: { id: string; name: string }[] }> => (await apiClient.get(`${K}/${fileId}/tidy`)).data,
  statement: async (fileId: string, account: string, rows: unknown[]): Promise<{ new: number; here: number }> => (await apiClient.post(`${K}/${fileId}/statement`, { account_id: account, rows })).data,
  async receipt(fileId: string, photo: Blob): Promise<Receipt> {
    const form = new FormData();
    form.append("photo", photo, "receipt.jpg");
    return (await apiClient.post(`${K}/${fileId}/receipt`, form, { headers: { "Content-Type": "multipart/form-data" }, timeout: 90_000 })).data;
  },
  invites: async (): Promise<{ invites: { file_id: string; from: { id: string; name: string; avatar_url: string | null; color: string | null } | null }[] }> => (await apiClient.get(`${K}/house`)).data,
  invite: async (fileId: string, people: string[]) => (await apiClient.post(`${K}/${fileId}/house`, { people })).data,
  join: async (fileId: string) => (await apiClient.post(`${K}/house/${fileId}/join`)).data,
  sayNo: async (fileId: string) => (await apiClient.post(`${K}/house/${fileId}/no`)).data,
  leave: async (fileId: string, who?: string) => (await apiClient.delete(`${K}/${fileId}/house`, { params: who ? { who } : {} })).data,
  bring: async (fileId: string): Promise<{ added: number }> => (await apiClient.post(`${K}/${fileId}/bring`)).data,
};

/** The Up Bank connection (backend: app/items/kinds/budget/routes.py). The
 *  token goes up once and never comes back down. */

export interface UpStatus {
  connected: boolean;
  status: "off" | "ok" | "error" | "disconnected" | "full";
  /** From server state — a quiet sync doesn't touch the file. */
  last_sync_at: string | null;
  last_attempt_at?: string | null;
  /** The file can't take more transactions: archive older ones. */
  full?: boolean;
  /** Only the file's owner can connect, sync or disconnect. */
  is_owner?: boolean;
  last_error: string;
  webhook: boolean;
  can_webhook: boolean;
  added_last_sync: number;
  up_categories: { id: string; name: string; parent: string | null }[];
}

export interface UpSyncResult extends UpStatus {
  sync?: { ok: boolean; full?: boolean; changed?: boolean; error?: string; added?: number; settled?: number; updated?: number; removed?: number; subscriptions?: { new: number; found: number } };
  revision: number;
  data: BudgetData;
}

const base = (fileId: string) => `/items/k/budget/${fileId}/up`;

export const upApi = {
  async status(fileId: string): Promise<UpStatus> {
    const { data } = await apiClient.get(`${base(fileId)}/status`);
    return data;
  },
  async connect(fileId: string, token: string): Promise<UpSyncResult> {
    const { data } = await apiClient.post(`${base(fileId)}/connect`, { token }, { timeout: 180_000 });
    return data;
  },
  async sync(fileId: string): Promise<UpSyncResult> {
    const { data } = await apiClient.post(`${base(fileId)}/sync`, {}, { timeout: 180_000 });
    return data;
  },
  async disconnect(fileId: string): Promise<UpSyncResult> {
    const { data } = await apiClient.delete(base(fileId));
    return data;
  },
};

export function errorText(e: unknown, fallback = "Something went wrong."): string {
  const d = (e as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  return typeof d === "string" ? d : fallback;
}
