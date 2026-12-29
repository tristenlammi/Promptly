import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/api/client";

/** What Health asks the server for beside its file (backend: health/routes.py). */
export interface Around {
  /** One quiet line each from Workout and Macros. */
  lines: { kind: string; text: string; url: string }[];
  /** Today's water, kept in Macros. */
  water: { ml: number; goal: number | null } | null;
  /** When each watch or phone last sent something. */
  heard: Record<string, string>;
  /** Do they have Macros? Then water is written down there. */
  macros: boolean;
}

export const healthApi = {
  around: async () => (await apiClient.get<Around>("/items/k/health/around")).data,
  /** Take a watch out: what it sent goes too, and nothing more comes in. */
  stop: async (id: string) => (await apiClient.delete(`/items/k/health/sources/${id}`)).data,
  again: async (id: string) => (await apiClient.post(`/items/k/health/sources/${id}/on`)).data,
};

export const AROUND = ["health", "around"] as const;

export function useAround(own: boolean) {
  return useQuery({ queryKey: AROUND, queryFn: healthApi.around, enabled: own, staleTime: 60_000 }).data;
}
