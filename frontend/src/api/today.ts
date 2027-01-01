import { apiClient } from "@/api/client";
import type { OfferKey } from "./invites";
import type { PhotoItem } from "@/api/photos";

/**
 * Today — the day across Promptly in one call (``backend/app/today``), the
 * morning summary push setting, and the everyday half of the search box
 * (events, contacts, tasks). Every ``url`` is an in-app route to open.
 */

export interface TodayEvent {
  id: string;
  event_id: string;
  title: string;
  /** UTC instant (``…Z``), or a date for all-day events. */
  start: string;
  end: string;
  all_day: boolean;
  location: string;
  color: string | null;
  url: string;
}

export interface TodayTask {
  id: string;
  title: string;
  due: string | null;
  time: string | null;
  priority: number;
  list: string;
  /** Straight to this task in the Tasks app. */
  url?: string;
}

export interface TodayHabit {
  id: string;
  name: string;
  emoji: string;
  /** Its line picture; empty = matched from the emoji or the name. */
  icon?: string;
  color: string | null;
  type: string;
  target: number;
  unit: string;
  done: boolean;
  value: number;
  /** Has to be today ("3 times a week" with days to spare hasn't). */
  must?: boolean;
  /** Its circle shows above the tasks. */
  in_tasks?: boolean;
  /** It ticks itself from another app. */
  source?: { rule: string; app?: string } | null;
  circle_id?: string | null;
  /** When its timer was started, while it runs. */
  timer?: string | null;
  /** Resting today (only the Habits page shows those). */
  rest?: boolean;
}

/** A habit a few people do together, and who has done it today. */
export interface HabitCircleState {
  id: string;
  name: string;
  mine: boolean;
  people: { id: string; name: string; username?: string; avatar_url?: string | null; color?: string | null; joined: boolean; you: boolean; today: boolean }[];
  /** The days everyone did it. */
  everyone: string[];
  everyone_30: number;
}

export interface HabitsToday {
  file_id: string;
  url: string;
  day: string;
  habits: TodayHabit[];
  left: number;
  circles?: HabitCircleState[];
}

export interface TodaySections {
  events?: { events: TodayEvent[]; url: string };
  tasks?: {
    file_id: string;
    url: string;
    overdue_count: number;
    today_count: number;
    overdue: TodayTask[];
    today: TodayTask[];
  };
  habits?: HabitsToday;
  workout?: {
    file_id: string;
    url: string;
    sessions: { id: string; name: string; time: string | null; status: "planned" | "done"; exercises: number }[];
  };
  meals?: {
    file_id: string;
    url: string;
    meals: { id: string; slot: string; title: string; cooked: boolean; leftovers: boolean }[];
  };
  photos?: { count: number; items: PhotoItem[]; years: number[]; url: string };
  rooms?: {
    total: number;
    url: string;
    rooms: { id: string; name: string; where: string; dm: boolean; unread: number; url: string }[];
  };
  work?: {
    open_count: number;
    due_count: number;
    url: string;
    cards: { id: string; title: string; workspace: string; board: string | null; due: string | null; overdue: boolean; url: string }[];
    shifts: { date: string; workspace: string; roster: string; start: string | null; end: string | null; hours: number | null; note: string | null; url: string }[];
    /** The coming week's shifts (after today), up to five. */
    upcoming?: { date: string; workspace: string; roster: string; start: string | null; end: string | null; hours: number | null; note: string | null; url: string }[];
  };
}

export interface TodayDose {
  med_id: string;
  name: string;
  dose: string;
  time: string;
  state: "taken" | "late" | "skipped" | "due" | "upcoming";
}

/** One thing on the day's schedule, whichever app it lives in. */
export interface TodayScheduleItem {
  time: string;
  end?: string | null;
  kind: string;
  title: string;
  detail?: string;
  url: string;
  color?: string | null;
  done: boolean;
  due?: boolean;
  /** An event with a place: open it in P Maps. */
  directions?: string | null;
}

/** Something that needs you now. */
export interface TodayAttention {
  kind: string;
  level: "danger" | "warn" | "info";
  title: string;
  detail: string;
  url: string;
  /** A card on this page to scroll to, instead of leaving. */
  anchor?: string;
  /** The brief at the top already says it. */
  said?: boolean;
}

export interface TodayComing {
  date: string;
  time: string | null;
  kind: string;
  title: string;
  url: string;
  color?: string | null;
  /** An event that runs past its first day: the day it ends, and how many nights. */
  until?: string | null;
  nights?: number;
  location?: string;
  directions?: string | null;
}

/** A stay or booked day found in your mail that isn't on your calendar yet. */
/** One thing Promptly noticed, with one button. */
export interface Suggestion {
  id: string;
  /** "event" goes in the calendar, "task" in Tasks. */
  kind: "event" | "task";
  about: "mail" | "birthday";
  title: string;
  /** ISO days; the same day when it's one day. */
  day: string;
  end: string;
  /** "HH:MM", or empty for all day. */
  time: string;
  end_time: string;
  place: string;
  note: string;
  /** Opens the email, or the contact. */
  url: string;
  from: string;
  /** The brief at the top already says it. */
  said?: boolean;
}

export interface TodaySuggestions {
  on: boolean;
  items: Suggestion[];
  /** How many come after these. */
  more: number;
}

export interface TodayBooking {
  /** The email it was read from. */
  id: string;
  title: string;
  /** ISO days; ``end`` is the last day (the same day when it's one day). */
  start: string;
  end: string;
  nights: number;
  location: string;
  /** Opens the email. */
  url: string;
  from: string;
}

export interface TodayNoteCard {
  id: string;
  title: string;
  kind: "text" | "list";
  color: string;
  snippet: string;
  /** Lists: unticked items, and all of them. */
  left: number | null;
  total: number | null;
  shared: boolean;
  url: string;
}

export interface TodayHub {
  /** Study: the subject in hand, how far along, and the idea that comes next. */
  learn?: {
    /** Null when nothing is being learned but reviews have come due. */
    subject_id: string | null;
    title: string | null;
    status: "placement" | "active" | null;
    progress: { total: number; done: number; learning: number; percent: number } | null;
    next_concept: { id: string; title: string } | null;
    next_capstone?: { scope: "unit" | "final"; unit_id: string | null; title: string } | null;
    last_studied_at: string | null;
    /** Learned ideas due for review now, across every subject. */
    due_count?: number;
  };
  passwords?: { attention: number; updated_at: string | null };
  /** Forms (WP-F1.4): answers you haven't seen, and your forms closing today. Counts only. */
  forms?: {
    url: string;
    new_total: number;
    forms: { title: string; new: number; total: number; url: string }[];
    more: number;
    closing: { title: string; closes_at: string; url: string }[];
    /** Quizzes with answers waiting for a hand mark (WP-F2.4). */
    to_mark?: { title: string; count: number; url: string }[];
  };
  /** The calls that are on in your groups now. */
  voice?: {
    channels: { room_id: string; call_id: string; name: string; space: string; user_ids: string[]; people: string[]; here: boolean; url: string }[];
    in_voice: string | null;
  };
  /** Notes: your pinned notes, and voice notes still being transcribed. */
  notes?: {
    url: string;
    pinned: TodayNoteCard[];
    more_pinned: boolean;
    transcribing: { id: string; title: string; url: string }[];
  };
  /** Who wrote last, by email or in a chat: never what. */
  waiting?: { people: WaitingPerson[]; total: number };
  mail?: {
    url: string;
    unread: number;
    needs_reply: number;
    items: { from: string; subject: string; summary: string; url: string }[];
  };
  health?: {
    file_id: string;
    url: string;
    doses: TodayDose[];
    doses_due: number;
    doses_taken: number;
    numbers: { metric: string; label: string; value: string | null; series?: (number | null)[] }[];
    goals: { metric: string; label: string; today: string; target: string; pct: number; met: boolean; series: (number | null)[] }[];
    /** Daily weights over the last 30 days, oldest first, and the change. */
    weight_series: number[];
    weight_change: string | null;
    weight: string | null;
    weight_day: string | null;
    weight_unit: string;
    /** Null when nothing recorded it: then the tile says nothing about it. */
    night?: { h: string; say: string; phases: Record<"deep" | "rem" | "light" | "awake", number> | null; url: string } | null;
    appointments: { id: string; title: string; who: string; location: string; date: string; time: string }[];
  };
  nutrition?: {
    file_id: string;
    url: string;
    kcal: number;
    kcal_target: number | null;
    /** The last 14 days, oldest first; null = nothing logged. */
    kcal_series: (number | null)[];
    protein_series: (number | null)[];
    macros: { key: string; label: string; value: number; target: number | null }[];
    water_ml: number;
    water_target: number | null;
    entries: number;
    meals_left: string[];
    /** What they usually have about now, one tap from being logged. */
    usual?: { key: string; name: string; why: string; kcal: number; guess: boolean; day: string; foods: string[] } | null;
  };
  budget?: {
    file_id: string;
    url: string;
    /** False: it can't say yet, and ``say`` tells what it needs. */
    ok: boolean;
    say: string;
    /** Free to spend until payday (or over by), worked out by Budget. */
    free?: string;
    over: boolean;
    a_day?: string | null;
    payday?: string;
    payday_text?: string;
    late?: boolean;
    today_is_payday?: boolean;
    spent?: string;
    bills: { name: string; date: string; amount: string }[];
    overspent: { name: string; by: string }[];
  };
  maps?: {
    next: { title: string; place: string; minutes: number; km: number; leave_by: string; leave_by_label: string; soon: boolean; url: string; traffic?: boolean; adds?: number; warning?: string | null } | null;
    parked: { at: string; url: string } | null;
    /** People sharing a trip with you right now: when they arrive, never where they are. */
    arriving?: { user_id: string; name: string; destination: string | null; eta: string | null; minutes: number | null; url: string }[];
  };
  trip?: {
    file_id: string;
    url: string;
    title: string;
    emoji: string;
    start: string | null;
    end: string | null;
    phase: "before" | "during";
    days_to_go?: number;
    day?: number;
    of?: number;
    next: { what: string; in: string }[];
    packed: number;
    packing_total: number;
  };
  study?: { file_id: string; url: string; due: number; new: number; review: number; done_today: number; streak: number; studied_today: boolean };
  journal?: { file_id: string; url: string; wrote_today: boolean; words_today: number; mood: number | null; streak: number; total: number };
  people?: {
    file_id: string;
    url: string;
    dates: { name: string; kind: string; label: string; date: string; in_days: number; turns: number | null; url: string }[];
    catchup: { name: string; days_since: number | null; overdue_days: number; url: string }[];
    catchup_total: number;
  };
  automations?: { url: string; failed_24h: number; next: { id: string; title: string; at: string }[] };
  /** Porch: new posts in your ticked groups since you last looked, and today's birthdays. */
  porch?: {
    url: string;
    new_posts: { count: number; thumbs: { post_id: string; thumb: string | null; url: string }[]; from: string[]; more_people: number } | null;
    birthdays: { user: { id: string; username: string; name: string; avatar_url: string | null; color: string | null }; profile_url: string; post_url: string }[];
  };
}

export interface MorningSummary {
  on: boolean;
  time: string;
  /** Where the switch lives: the Tasks app's settings, or the account. */
  source: "tasks" | "account";
  file_id: string | null;
  /** The whole brief in the notification, also on a locked phone. */
  full?: boolean;
}

/** The day in a few sentences (``app/today/day.py``). */
export interface TodayBrief {
  /** What each sentence is about, and its words; the ones with an address open it. */
  lines: { facts: string[]; section: string; parts: [string, string | null][] }[];
  text: string;
  /** What it says already (``BellLine.about``), so nothing is said twice. */
  covers?: string[];
  /** The one button: opens something, or does it (and can be undone). */
  action: { key: string; kind: "open" | "move" | "remind"; label: string; url: string | null; fact: string } | null;
  by: "rules" | "model";
  model: string | null;
  /** A model is still wording it; it's there on one of the next looks. */
  pending: boolean;
  /** Offered once: the model already at work on their mail or suggestions. */
  offer: { provider_id: string; model_id: string } | null;
  /** What couldn't be read just now ("your calendar"). */
  gaps: string[];
}

export interface BriefSettings {
  /** The model that words it. None: Promptly does. */
  model: { provider_id: string; model_id: string } | null;
  /** It also hears who is waiting for a reply. */
  mail: boolean;
}

/** The hour's weather at Home, and what is coming. */
export interface TodayWeather {
  temp: number;
  words: string;
  high: number | null;
  low: number | null;
  later: { kind: "storm" | "rain"; hour: number } | null;
}

export interface TodayData {
  date: string;
  tz: string;
  now: string;
  greeting: string;
  sections: TodaySections & TodayHub;
  morning: MorningSummary;
  schedule: { items: TodayScheduleItem[]; all_day: { kind: string; title: string; url: string; color?: string | null; done?: boolean; directions?: string | null }[] };
  attention: TodayAttention[];
  coming: TodayComing[];
  bookings?: TodayBooking[];
  /** Null when they are off and were already offered (``app/suggestions``). */
  suggestions?: TodaySuggestions | null;
  /** None: nothing to go by yet, or taken off the page. */
  brief?: TodayBrief | null;
  brief_settings?: BriefSettings;
  /** Null without a Home place, or with the weather off. */
  weather?: TodayWeather | null;
  progress: { done: number; total: number; pct: number } | null;
  discover: { kind: string; name: string; why: string }[];
  /** A new person's first days: only what's still worth doing. */
  beginning?: TodayBeginning | null;
  /** What to offer after those, the best first. */
  offers?: OfferKey[];
}

export interface TodayBeginning {
  people: { id: string; username: string; avatar_url: string | null; color: string; name: string; hi: boolean }[];
  more: number;
  photo: boolean;
  ask: boolean;
}

export const beginningApi = {
  async close(): Promise<void> {
    await apiClient.post("/today/beginning/close");
  },
};

export interface EverydaySearch {
  mail?: { id: string; subject: string; from: string; at: string; url: string }[];
  events: { id: string; event_id: string; title: string; start: string; all_day: boolean; location: string; url: string }[];
  contacts: { id: string; name: string; detail: string; favorite: boolean; url: string }[];
  tasks: { id: string; title: string; done: boolean; due: string | null; time: string | null; list: string; url: string }[];
  /** Shared tags matching the query (#tags). */
  tags?: { id: string; name: string; color: string | null; count?: number; url: string }[];
  /** Notes you can open whose title, text, items or recordings match. */
  notes?: TodayNoteCard[];
  /** Porch posts you can see (words, and photos by what's in them). */
  porch?: { id: string; title: string; subtitle: string; thumb: string | null; url: string }[];
}

export interface JournalDay {
  date: string;
  events: (TodayEvent & { time: string; end_time: string })[];
  photos: PhotoItem[];
  photo_count: number;
}

/** "Read me my day" (Talk phase 2): the script and its parts, for captions. */
export interface Briefing {
  script: string;
  greeting: string;
  sections: { key: "weather" | "events" | "tasks" | "bills" | "birthdays" | "mail" | "gaps"; text: string }[];
}

export interface WaitingPerson {
  key: string;
  name: string;
  avatar_url: string | null;
  color: string | null;
  /** "mail", "rooms" or another app's name. */
  app: string;
  app_name: string;
  /** The group they asked it in. */
  where: string | null;
  since: string;
  url: string;
}

export const waitingApi = {
  /** What it changed in the mailbox comes back, for ``undo``. */
  async noReply(key: string): Promise<unknown[]> {
    return (await apiClient.post<{ was: unknown[] }>("/today/waiting/no-reply", { key })).data.was;
  },
  async undo(key: string, was: unknown[]): Promise<void> {
    await apiClient.post("/today/waiting/undo", { key, was });
  },
};

export interface SuggestionSettings {
  /** The model that reads your email for them. None: they're off. */
  model: { provider_id: string; model_id: string } | null;
}

export const suggestionsApi = {
  async settings(): Promise<SuggestionSettings> {
    return (await apiClient.get<SuggestionSettings>("/suggestions/settings")).data;
  },
  async set(model: SuggestionSettings["model"]): Promise<SuggestionSettings> {
    return (await apiClient.put<SuggestionSettings>("/suggestions/settings", model ?? {})).data;
  },
  async notNow(): Promise<void> {
    await apiClient.post("/suggestions/not-now");
  },
  async accept(id: string): Promise<{ url: string; undo: boolean }> {
    return (await apiClient.post<{ url: string; undo: boolean }>(`/suggestions/${id}/accept`)).data;
  },
  async dismiss(id: string): Promise<void> {
    await apiClient.post(`/suggestions/${id}/dismiss`);
  },
  async undo(id: string): Promise<void> {
    await apiClient.post(`/suggestions/${id}/undo`);
  },
};

export const briefApi = {
  async set(to: { provider_id: string; model_id: string; mail: boolean } | null): Promise<BriefSettings> {
    return (await apiClient.put<BriefSettings>("/today/brief/settings", to ?? {})).data;
  },
  async act(key: string): Promise<{ done: string; undo: string }> {
    return (await apiClient.post<{ done: string; undo: string }>("/today/brief/act", { key })).data;
  },
  async undo(key: string): Promise<void> {
    await apiClient.post("/today/brief/undo", { key });
  },
  async notNow(key: string): Promise<void> {
    await apiClient.post("/today/brief/not-now", { key });
  },
  async closeOffer(): Promise<void> {
    await apiClient.post("/today/brief/offer-closed");
  },
};

export const todayApi = {
  async get(): Promise<TodayData> {
    const { data } = await apiClient.get<TodayData>("/today");
    return data;
  },
  async setMorning(on: boolean, time: string, full?: boolean): Promise<MorningSummary> {
    const { data } = await apiClient.put<MorningSummary>("/today/morning", { on, time, full });
    return data;
  },
  async briefing(): Promise<Briefing> {
    const { data } = await apiClient.get<Briefing>("/today/briefing");
    return data;
  },
  async search(q: string, signal?: AbortSignal): Promise<EverydaySearch> {
    const { data } = await apiClient.get<EverydaySearch>("/today/search", { params: { q }, signal });
    return data;
  },
  /** That day's events and your photos, for a journal entry. */
  async journalDay(fileId: string, date: string): Promise<JournalDay> {
    const { data } = await apiClient.get<JournalDay>(`/items/k/journal/${fileId}/day`, { params: { date } });
    return data;
  },
};
