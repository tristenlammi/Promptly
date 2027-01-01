import { apiClient } from "./client";
import type { AuthResponse } from "./types";

/** What another device is asked: is this you? */
export interface BackInAsk {
  id: string;
  device: string;
  /** Where it's asking from, when that says anything. */
  address: string;
  asked_at: string;
  until: string;
}

export type AskState = "waiting" | "yes" | "no" | "over";

export interface Asked {
  id: string;
  secret: string;
  code: string;
  seconds: number;
}

/** Back in after forgetting a password (``backend/app/back_in``). Secrets go
 *  in the body, never a URL. */
export const backInApi = {
  async ways(): Promise<{ email: boolean }> {
    return (await apiClient.get<{ email: boolean }>("/auth/back-in/ways")).data;
  },
  async ask(name: string): Promise<Asked> {
    return (await apiClient.post<Asked>("/auth/back-in/ask", { name })).data;
  },
  async state(a: Asked): Promise<AskState> {
    return (await apiClient.post<{ state: AskState }>("/auth/back-in/ask/state", { id: a.id, secret: a.secret })).data.state;
  },
  async finish(a: Asked, password: string): Promise<AuthResponse> {
    return (await apiClient.post<AuthResponse>("/auth/back-in/ask/finish", { id: a.id, secret: a.secret, password })).data;
  },
  /** On a device that's signed in. */
  async asks(): Promise<BackInAsk[]> {
    return (await apiClient.get<BackInAsk[]>("/auth/back-in/asks")).data;
  },
  /** Yes takes the number on the other screen; null is a no. */
  async answer(a: BackInAsk, code: string | null): Promise<void> {
    await apiClient.post(`/auth/back-in/asks/${a.id}`, code === null ? { yes: false } : { yes: true, code });
  },
  /** The link somebody who runs this Promptly made. */
  async look(token: string): Promise<{ username: string; avatar_url: string | null; color: string | null }> {
    return (await apiClient.post("/auth/back-in/link/look", { token })).data;
  },
  async use(token: string, password: string): Promise<AuthResponse> {
    return (await apiClient.post<AuthResponse>("/auth/back-in/link", { token, password })).data;
  },
};

export interface MyEmail {
  /** "" when there's none. */
  email: string;
  /** This Promptly can send mail, so a new address is confirmed first. */
  mail: boolean;
  /** Mailed, and not confirmed yet. */
  waiting: string | null;
}

export const myEmailApi = {
  async get(): Promise<MyEmail> {
    return (await apiClient.get<MyEmail>("/auth/me/email")).data;
  },
  async set(email: string, password: string): Promise<MyEmail> {
    return (await apiClient.put<MyEmail>("/auth/me/email", { email, password })).data;
  },
  async remove(password: string): Promise<MyEmail> {
    return (await apiClient.delete<MyEmail>("/auth/me/email", { data: { password } })).data;
  },
  async confirm(token: string): Promise<{ email: string }> {
    return (await apiClient.post<{ email: string }>("/auth/confirm-email", { token })).data;
  },
};
