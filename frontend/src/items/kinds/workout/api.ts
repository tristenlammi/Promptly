import { apiClient } from "@/api/client";

export interface Lately {
  file_id: string | null;
  workouts: { id: string; date: string; name: string; short: string }[];
}

/** What there is to ask the server beside the file (backend: workout/__init__.py). */
export const workoutApi = {
  /** Where else today's workout counts. */
  also: () => apiClient.get<{ habits: string[]; health: boolean }>("/items/k/workout/also").then((r) => r.data),
  /** What was trained in the last days, newest first, for Health. */
  lately: (days = 7) => apiClient.get<Lately>("/items/k/workout/lately", { params: { days } }).then((r) => r.data),
};
