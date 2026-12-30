import { apiClient } from "./client";

/** Booking an appointment (`backend/app/booking`): what its card shows and says. */
export type BookingState = "working" | "asking" | "yours" | "ready" | "booking" | "booked" | "none" | "stopped" | "failed" | "expired" | "interrupted";

/** A time in the words of the place's own clock. */
export interface BookingTime {
  start: string;
  day: string;
  long_day: string;
  time: string;
  until: string;
  /** Said when the person's own clock says something else then. */
  also: string;
}

export interface BookingOption extends Partial<BookingTime> {
  id: string;
  text?: string;
  /** Who with. */
  note?: string;
  /** "20 minutes after something else". */
  near?: string;
}

export interface BookingQuestion {
  id: string;
  kind: "details" | "computer" | "times" | "ask" | "press" | "check" | "login" | "sign_in" | "unlock" | "pay" | "human" | "other";
  text: string;
  more?: string;
  detail?: string;
  options?: BookingOption[];
  logins?: { id: string; title: string; name: string }[];
  computer?: string;
  phone?: string;
  name?: string;
  email?: string;
}

export interface BookingOffer extends BookingTime {
  id: string;
  version: number;
  host: string;
  url: string;
  place: string;
  service: string;
  price: string;
  cancellation: string;
  address: string;
  phone: string;
  with_whom: string;
  for_whom: string;
  extra: string;
  /** What the site wants them to agree to; "Book it" ticks it. */
  agrees?: string[];
  near: string;
  /** What the page itself didn't say: "time", "day", "price". */
  unsure: string[];
  name: string;
  email: string;
}

export interface BookingRun {
  id: string;
  state: BookingState;
  version: number;
  computer: string;
  computer_here: boolean;
  /** They took the window at the computer over; it waits for them. */
  held?: boolean;
  request: { what?: string; place?: string; when?: string };
  steps: string[];
  doing: string;
  question: BookingQuestion | null;
  card: BookingOffer | null;
  result: { why?: string; reference?: string; text?: string; phone?: string; address?: string; url?: string; pressed?: boolean; no_event?: boolean } | null;
  event: string | null;
  /** Names the picture of the page; none while there is none. */
  picture: number | null;
  until: string | null;
  ended_at: string | null;
}

export interface BookingDetails {
  name: string;
  email: string;
  phone: string;
}

export interface BookingStatus {
  may: boolean;
  /** The computer it would be done on. */
  computer: string | null;
  computers: string[];
  details: (BookingDetails & { saved: string }) | null;
}

const run = (id: string) => `/booking/runs/${id}`;

export const bookingApi = {
  /** With `after` the answer comes when there is something newer, or after a while. */
  get: async (id: string, after?: number, signal?: AbortSignal) => (await apiClient.get<BookingRun>(run(id), { params: after === undefined ? {} : { after }, signal, timeout: 40_000 })).data,
  picture: async (id: string) => (await apiClient.get<Blob>(`${run(id)}/picture`, { responseType: "blob" })).data,
  /** The page while it works: the answer comes when there is a newer picture than `after`, or without one after a while. */
  watch: async (id: string, after: number, signal: AbortSignal) => {
    const r = await apiClient.get<Blob>(`${run(id)}/watch`, { params: { after }, responseType: "blob", signal, timeout: 40_000 });
    return r.status === 200 ? { n: Number(r.headers["x-picture"]), image: r.data } : null;
  },
  answer: async (id: string, question: string, choice: string | null, text = "") => (await apiClient.post<BookingRun>(`${run(id)}/answer`, { question, choice, text })).data,
  book: async (id: string, version: number) => (await apiClient.post<BookingRun>(`${run(id)}/book`, { version })).data,
  done: async (id: string) => (await apiClient.post<BookingRun>(`${run(id)}/done`)).data,
  show: async (id: string) => void (await apiClient.post(`${run(id)}/show`)),
  stop: async (id: string) => (await apiClient.post<BookingRun>(`${run(id)}/stop`)).data,
  again: async (id: string) => (await apiClient.post<BookingRun>(`${run(id)}/again`)).data,
  status: async () => (await apiClient.get<BookingStatus>("/booking/status")).data,
  saveDetails: async (d: BookingDetails) => (await apiClient.put<BookingDetails>("/booking/details", d)).data,
};
