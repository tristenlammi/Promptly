/** The shape of a ``.habits`` file (backend: app/items/kinds/habits/models.py). */

export type HabitType = "yes_no" | "count" | "duration" | "avoid";
export type ScheduleKind = "daily" | "weekdays" | "per_week" | "per_month" | "every_n_days";
export type TimeOfDay = "morning" | "afternoon" | "evening" | "anytime";

export interface Schedule {
  kind: ScheduleKind;
  /** weekdays: 0 = Monday … 6 = Sunday */
  days: number[];
  times: number;
  every: number;
}

export interface HabitLog {
  day: string;
  value: number;
  note: string;
  skipped: boolean;
  reason: string;
  at: string;
  /** Who logged it: "" = the person, a rule's name = the app it follows,
   *  "off" = the person said no to that app's tick. */
  src?: string;
}

export type RuleName = "workout" | "protein" | "water" | "entry" | "lesson" | "steps" | "sleep" | "weigh_in";

/** The habit ticks itself from another app (backend: follow.py). */
export interface Source {
  rule: RuleName;
  app?: string;
  target?: number | null;
}

/** How a habit was set up before ``until`` (exclusive) — see engine eras. */
export interface Era {
  until: string;
  type: HabitType;
  target: number;
  limit: number;
  schedule: Schedule;
  anchor_date: string | null;
  day_targets?: Record<string, number>;
}

/** A running duration timer, stored in the file so it survives closing. */
export interface ActiveTimer {
  started_at: string;
  day: string;
}

export interface Habit {
  id: string;
  name: string;
  emoji: string;
  /** The line picture in its circle (pictures.tsx); empty = matched from the emoji or the name. */
  icon?: string;
  color: string;
  area: string;
  type: HabitType;
  target: number;
  unit: string;
  limit: number;
  /** Another goal on some weekdays: {"5": 10, "6": 10} = ten at the weekend. */
  day_targets?: Record<string, number>;
  source?: Source | null;
  /** Its circle also shows above the tasks, in Today and in Tasks. */
  in_tasks?: boolean;
  /** The family circle it belongs to. */
  circle_id?: string | null;
  /** It was a repeating task: that task as it was. */
  task?: Record<string, unknown> | null;
  schedule: Schedule;
  time_of_day: TimeOfDay;
  reminders: string[];
  start_date: string | null;
  /** every-N-days counts from here (else start_date); backfills never move it. */
  anchor_date?: string | null;
  /** The last day the habit existed (on archived copies). */
  end_date?: string | null;
  /** X-per-week/month: remind only on these weekdays (empty = any). */
  reminder_days?: number[];
  /** X-per-week/month: remind only when behind pace. */
  remind_when_behind?: boolean;
  active_timer?: ActiveTimer | null;
  /** Earlier set-ups, oldest first. */
  history?: Era[];
  archived: boolean;
  intention: string;
  identity: string;
  why: string;
  notes: string;
  created_at: string;
  logs: HabitLog[];
}

export interface HabitSettings {
  day_ends_at: number;
  week_start: number;
  reminders_on: boolean;
  evening_summary: boolean;
  evening_time: string;
  review_reminder: boolean;
  review_weekday: number;
  review_time: string;
  celebrate: boolean;
  areas: string[];
  onboarded: boolean;
  /** The week whose Sunday idea was taken or put away. */
  idea_week?: string;
}

export interface Review {
  week: string;
  wins: string;
  misses: string;
  notes: string;
  focus: string;
  insights: string;
  updated_at: string;
}

export interface HabitsData {
  habits: Habit[];
  settings: HabitSettings;
  reviews: Review[];
}
