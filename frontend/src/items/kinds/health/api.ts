import { keepPreviousData, useQuery } from "@tanstack/react-query";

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

/** A phase of a night and how many seconds it went on; "gap": nothing known. */
export type Stage = "deep" | "rem" | "light" | "awake";
export type Through = [Stage | "gap", number][];

/** One night, as nights.py has it. */
export interface NightDetail {
  day: string;
  id: string;
  start: string | null;
  end: string;
  h: number;
  phases: Record<Stage, number> | null;
  through: Through | null;
  /** The heart rate of each minute of it, 0 where there's none. */
  heart: { values: number[]; low: number; at: number; avg: number } | null;
  /** Their own, from the nights before: minutes of each phase, hours, and when they turn in (hours from midnight). */
  usual: (Partial<Record<Stage, number>> & { h: number; bed: { low: number; high: number } | null }) | null;
  beside: { metric: string; name: string; value: number; usual: { low: number; high: number } | null; where: "low" | "high" | "usual" | null }[];
  whole: boolean;
  level: "good" | "fair" | "poor" | null;
  say: string;
  more: string;
}

export interface HeartDay {
  low: number | null;
  high: number | null;
  resting: number | null;
  usual_resting: number | null;
  last: { at: number; v: number } | null;
  moves: { what: string; start: string; min: number }[];
  zones: { id: "resting" | "light" | "moderate" | "hard"; low: number | null; high: number | null; minutes: number }[] | null;
  low_at?: number;
  high_at?: number;
  say: string;
}

/** One day as it went. */
export interface DayDetail {
  day: string;
  /** Each minute's average, from midnight; 0 where there's none. */
  heart: number[] | null;
  /** Each hour's steps. */
  steps: number[] | null;
  /** Null when nothing recorded it: then nothing is said about it. */
  night: NightDetail | null;
  heart_day: HeartDay | null;
}

export const healthApi = {
  detail: async (day: string) => (await apiClient.get<DayDetail>("/items/k/health/detail", { params: { day } })).data,
  around: async () => (await apiClient.get<Around>("/items/k/health/around")).data,
  /** Take a watch out: what it sent goes too, and nothing more comes in. */
  stop: async (id: string) => (await apiClient.delete(`/items/k/health/sources/${id}`)).data,
  again: async (id: string) => (await apiClient.post(`/items/k/health/sources/${id}/on`)).data,
};

export const AROUND = ["health", "around"] as const;

export function useAround(own: boolean) {
  return useQuery({ queryKey: AROUND, queryFn: healthApi.around, enabled: own, staleTime: 60_000 }).data;
}

/**
 * What was measured through one day, for the person's own file. ``revision``
 * is the file's: a newer one may say something else about the same day. Until
 * it's here, and for who a file is shared with, the page shows what the file
 * itself has.
 */
export function useDetail(day: string | null, own: boolean, revision: number): DayDetail | undefined {
  const q = useQuery({
    queryKey: ["health", "detail", day, revision],
    queryFn: () => healthApi.detail(day as string),
    enabled: own && !!day,
    staleTime: 60_000,
    refetchInterval: 180_000,
    placeholderData: keepPreviousData,
  }).data;
  return q?.day === day ? q : undefined;
}
