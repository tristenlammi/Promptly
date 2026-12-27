import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { ProviderInfo, RateLimits } from "@/protocol";
import type { LoadStatus } from "./types";

/** The agent on another of the person's computers. It only answers in the chat beside the browser's pages. */
export const OTHER_COMPUTER = "computer";

export interface ProvidersStore {
  /** The agents on this computer. */
  providers: ProviderInfo[];
  /** What is on the person's other computers, for the browser's chat alone. */
  elsewhere: ProviderInfo[];
  status: LoadStatus;
  error: string | null;
  refreshing: boolean;
  /** The agent being brought up to date, by id. */
  updating: string | null;
  /** The latest `providers.limits` per provider id. */
  limits: Record<string, RateLimits>;
  /** Turns each agent ran in the last 24 hours, counted by the app (from `providers.usage`). */
  turnsLastDay: Record<string, number>;
  /** Whether `providers.usage` has been asked for yet. */
  usageStatus: LoadStatus;
}

export const useProvidersStore = create<ProvidersStore>(() => ({
  providers: [],
  elsewhere: [],
  status: "idle",
  error: null,
  refreshing: false,
  updating: null,
  limits: {},
  turnsLastDay: {},
  usageStatus: "idle",
}));

// The stores are emptied between tests (and could be on sign-out): what was known of usage goes too.
useProvidersStore.subscribe((s, prev) => {
  if (s.status === "idle" && prev.status !== "idle" && (s.usageStatus !== "idle" || Object.keys(s.turnsLastDay).length > 0)) {
    useProvidersStore.setState({ usageStatus: "idle", turnsLastDay: {} });
  }
});

/**
 * The providers as the app shows them. The engine's scripted agent (`fake`, with `--fake` or
 * `PP_FAKE_PROVIDER=1`) calls itself "Fake agent"; people trying the app see it as the demo.
 */
export function forDisplay(all: ProviderInfo[]): Pick<ProvidersStore, "providers" | "elsewhere"> {
  return {
    providers: all.filter((p) => p.id !== OTHER_COMPUTER).map((p) => (p.id === "fake" ? { ...p, name: "Demo agent" } : p)),
    elsewhere: all.filter((p) => p.id === OTHER_COMPUTER && p.installed),
  };
}

export async function loadProviders(): Promise<void> {
  if (useProvidersStore.getState().status === "idle") useProvidersStore.setState({ status: "loading" });
  try {
    const { providers } = await call("providers.list", {});
    useProvidersStore.setState({ ...forDisplay(providers), status: "ready", error: null });
  } catch (e) {
    useProvidersStore.setState({ status: "error", error: errorMessage(e) });
  }
  // After a reconnect the limits said meanwhile were missed: ask again, if they were ever asked for.
  if (useProvidersStore.getState().usageStatus === "ready") void loadUsage();
}

let usageRequest: Promise<void> | null = null;

/**
 * Asks what the app knows of each subscription: the limits each agent last reported, and the
 * turns counted in the last day. Later `providers.limits` events keep the limits current.
 */
export function loadUsage(): Promise<void> {
  if (usageRequest) return usageRequest;
  if (useProvidersStore.getState().usageStatus === "idle") useProvidersStore.setState({ usageStatus: "loading" });
  usageRequest = (async () => {
    try {
      const usage = await call("providers.usage", {});
      useProvidersStore.setState((s) => {
        const limits = { ...s.limits };
        for (const known of usage.limits) limits[known.limits.provider_id] = known.limits;
        const turnsLastDay: Record<string, number> = {};
        for (const t of usage.turns_last_day) turnsLastDay[t.provider_id] = t.turns;
        return { limits, turnsLastDay, usageStatus: "ready" };
      });
    } catch {
      // Not worth a message: the meters say "not reported" and the next look asks again.
      useProvidersStore.setState((s) => ({ usageStatus: s.usageStatus === "ready" ? "ready" : "error" }));
    } finally {
      usageRequest = null;
    }
  })();
  return usageRequest;
}

/** How much of each subscription is used (loads it the first time). */
export function useUsage(): { limits: Record<string, RateLimits>; turnsLastDay: Record<string, number>; status: LoadStatus } {
  const status = useProvidersStore((s) => s.usageStatus);
  useEffect(() => {
    if (status === "idle") void loadUsage();
  }, [status]);
  const limits = useProvidersStore((s) => s.limits);
  const turnsLastDay = useProvidersStore((s) => s.turnsLastDay);
  return { limits, turnsLastDay, status };
}

/** Looks again for installed agents and sign-ins. */
export async function refreshProviders(): Promise<void> {
  useProvidersStore.setState({ refreshing: true });
  try {
    const { providers } = await call("providers.refresh", {}, { timeoutMs: 60_000 });
    useProvidersStore.setState({ ...forDisplay(providers), status: "ready", error: null });
  } finally {
    useProvidersStore.setState({ refreshing: false });
  }
}

/** Brings an installed agent up to date with its own update command. It can take minutes. */
export async function updateProvider(id: string): Promise<void> {
  if (useProvidersStore.getState().updating) return;
  useProvidersStore.setState({ updating: id });
  try {
    const { providers } = await call("providers.update", { provider_id: id }, { timeoutMs: 11 * 60_000 });
    useProvidersStore.setState({ ...forDisplay(providers), status: "ready", error: null });
  } finally {
    useProvidersStore.setState({ updating: null });
  }
}

/** Every provider (loads them the first time). */
export function useProviders(): ProviderInfo[] {
  const status = useProvidersStore((s) => s.status);
  useEffect(() => {
    if (status === "idle") void loadProviders();
  }, [status]);
  return useProvidersStore((s) => s.providers);
}

export function useProvider(id: string | null | undefined): ProviderInfo | undefined {
  return useProvidersStore((s) => (id ? (s.providers.find((p) => p.id === id) ?? s.elsewhere.find((p) => p.id === id)) : undefined));
}

/** Every agent the browser's chat can be answered by: also those on the person's other computers. */
export function useChatProviders(): ProviderInfo[] {
  const here = useProviders();
  const elsewhere = useProvidersStore((s) => s.elsewhere);
  return useMemo(() => (elsewhere.length ? [...here, ...elsewhere] : here), [here, elsewhere]);
}

/** True when a turn could start with this provider now. */
export function isProviderReady(p: ProviderInfo | undefined): boolean {
  return !!p && p.installed && p.auth.status !== "signed_out" && !p.problem;
}

export function useRateLimits(providerId: string | null | undefined): RateLimits | undefined {
  return useProvidersStore((s) => (providerId ? s.limits[providerId] : undefined));
}
