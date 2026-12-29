import { apiClient } from "@/api/client";
import type { HabitCircleState, HabitsToday } from "@/api/today";

/** What Habits asks the server for beside its file (backend: habits/routes.py). */

export interface Idea {
  habit: string;
  name: string;
  /** The offer in words, and what its button says. */
  say: string;
  button: string;
  /** ``edit_habit``'s own arguments. */
  change: Record<string, unknown>;
}

export interface Invite {
  id: string;
  name: string;
  from: { id: string; name: string; avatar_url?: string | null; color?: string | null } | null;
  with: number;
}

export interface Around {
  day: string;
  idea: (Idea & { week: string }) | null;
  circles: HabitCircleState[];
  invites: Invite[];
}

export interface CanFollow {
  app: string;
  kind: string;
  how: string;
  goal: number | null;
  unit: string;
}

const at = "/items/k/habits";

export const habitsApi = {
  around: () => apiClient.get<Around>(`${at}/around`).then((r) => r.data),
  /** Today's circles, for the row above the tasks. */
  row: () => apiClient.get<HabitsToday | null>(`${at}/row`).then((r) => r.data),
  follow: () => apiClient.get<{ rules: Record<string, CanFollow> }>(`${at}/follow`).then((r) => r.data.rules),
  fill: (fileId: string, habit: string) => apiClient.post<{ days: number }>(`${at}/${fileId}/fill`, { habit }).then((r) => r.data),
  invite: (fileId: string, habit: string, people: string[]) => apiClient.post(`${at}/${fileId}/together`, { habit, people }),
  join: (circle: string, habit?: string) => apiClient.post<{ habit: string }>(`${at}/together/${circle}/join`, { habit: habit ?? null }).then((r) => r.data),
  sayNo: (circle: string) => apiClient.post(`${at}/together/${circle}/no`),
  leave: (circle: string, who?: string) => apiClient.delete(`${at}/together/${circle}`, { params: who ? { who } : {} }),
  fromTask: (fileId: string, task: string) => apiClient.post<{ file_id: string; habit: string; name: string; days: number }>(`${at}/from-task`, { file_id: fileId, task }).then((r) => r.data),
  toTask: (fileId: string, habit: string) => apiClient.post<{ file_id: string; task: string; title: string }>(`${at}/${fileId}/to-task`, { habit }).then((r) => r.data),
};
