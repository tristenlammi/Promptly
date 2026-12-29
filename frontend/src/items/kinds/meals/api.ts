import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import { apiClient } from "@/api/client";

import type { Answer } from "@/items/months";

import type { BoxAnswer, BoxLine, Food, FoundFood, MealsData, PhotoAsk, Suggestion, TrendsResponse } from "./types";

/* The kind's own endpoints (backend: app/items/kinds/meals/off.py), at
 * /api/items/k/meals/… — Open Food Facts is always queried server-side. */

const BASE = "/items/k/meals";

export function useBuiltins() {
  return useQuery({
    queryKey: ["items", "meals", "builtin"],
    queryFn: async () => {
      const { data } = await apiClient.get<{ foods: Food[]; categories: string[] }>(`${BASE}/builtin/foods`);
      return data;
    },
    staleTime: Infinity,
    gcTime: Infinity,
  });
}

export async function lookupBarcode(code: string): Promise<FoundFood | null> {
  try {
    const { data } = await apiClient.get<{ food: FoundFood }>(`${BASE}/off/barcode/${encodeURIComponent(code)}`, { timeout: 20_000 });
    return data.food;
  } catch (e) {
    if ((e as { response?: { status?: number } })?.response?.status === 404) return null;
    throw e;
  }
}

export async function searchOnline(q: string): Promise<FoundFood[]> {
  const { data } = await apiClient.get<{ foods: FoundFood[] }>(`${BASE}/off/search`, { params: { q }, timeout: 25_000 });
  return data.foods;
}

export function useTrends(fileId: string, revision: number, days: number) {
  return useQuery({
    queryKey: ["items", "meals", "trends", fileId, days, revision],
    queryFn: async () => {
      const { data } = await apiClient.get<TrendsResponse>(`${BASE}/trends/${fileId}`, { params: { days } });
      return data;
    },
    staleTime: 60_000,
    placeholderData: (prev) => prev,
  });
}

/** What to pencil into today. Asked again when the day or the diary changes. */
export function useSuggestions(fileId: string, revision: number, on: boolean) {
  return useQuery({
    queryKey: ["items", "meals", "today", fileId, revision],
    queryFn: async () => (await apiClient.get<{ today: string; suggestions: Suggestion[] }>(`${BASE}/today/${fileId}`)).data,
    enabled: on,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
    placeholderData: (prev) => prev,
  });
}

export interface Did extends Answer<MealsData> {
  says: string;
  undo: { kind: "item"; file: string; version: string } | null;
  logged: string | null;
}

export const macrosApi = {
  /** What the words in the box mean. Nothing is written down. */
  box: async (fileId: string, text: string, just: string | null, day: string, signal?: AbortSignal) =>
    (await apiClient.post<BoxAnswer>(`${BASE}/box/${fileId}`, { text, just, day }, { signal, timeout: 15_000 })).data,
  /** Do what the box plainly said: water, "same as yesterday", "only one egg". */
  do: async (fileId: string, text: string, just: string | null, pick: string | undefined, day: string) => (await apiClient.post<Did>(`${BASE}/do/${fileId}`, { text, just, pick, day }, { params: { recent: 1 }, timeout: 20_000 })).data,
  undo: async (undo: NonNullable<Did["undo"]>) => (await apiClient.post<Answer<MealsData>>(`/items/${undo.file}/undo/${undo.version}`, undefined, { params: { recent: 1 } })).data,
  guess: async (fileId: string, foods: string[], signal?: AbortSignal) =>
    (await apiClient.post<{ lines: (BoxLine | null)[] }>(`${BASE}/guess/${fileId}`, { foods }, { signal, timeout: 90_000 })).data.lines,
  photo: async (fileId: string, photo: Blob, said: string) => {
    const form = new FormData();
    form.append("photo", photo, "meal.jpg");
    form.append("said", said);
    return (await apiClient.post<{ lines: BoxLine[]; ask: PhotoAsk | null }>(`${BASE}/photo/${fileId}`, form, { timeout: 120_000 })).data;
  },
};

/** Recipes this person can open, as foods. Read fresh each time Macros is
 *  opened or come back to, so an edited recipe is never stale here. */
export function useRecipeFoods() {
  return useQuery({
    queryKey: ["items", "meals", "recipes"],
    queryFn: async () => (await apiClient.get<{ foods: Food[] }>(`${BASE}/recipes`)).data.foods,
    staleTime: 15_000,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
}

/** Library + recipes + built-ins, one resolver for ``food_ref``s. */
export function useFoodPool(data: MealsData) {
  const { data: builtin } = useBuiltins();
  const builtins = builtin?.foods;
  const { data: recipes } = useRecipeFoods();
  const byId = useMemo(() => {
    const m = new Map<string, Food>();
    for (const f of builtins ?? []) m.set(f.id, f);
    for (const f of recipes ?? []) m.set(f.id, f);
    for (const f of data.foods) m.set(f.id, f);
    return m;
  }, [builtins, data.foods, recipes]);
  const pool = useMemo(() => [...data.foods, ...(recipes ?? []), ...(builtins ?? [])], [data.foods, builtins, recipes]);
  const resolve = useCallback((ref: string | null | undefined) => (ref ? byId.get(ref) ?? null : null), [byId]);
  const favs = useMemo(() => new Set(data.favourites), [data.favourites]);
  return { pool, resolve, favs, recipes: recipes ?? [], builtins: builtins ?? [], categories: builtin?.categories ?? [], loading: !builtin };
}
