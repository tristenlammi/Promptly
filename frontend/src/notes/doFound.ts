/** Doing what a note says: into Calendar, Contacts, Maps, Recipes, with one
 *  tap. Each gives back the words for "it's done" and the way back. */
import { calendarApi } from "@/api/calendar";
import { apiClient } from "@/api/client";
import { itemsApi } from "@/items/api";
import { mapsApi } from "@/maps/api";

import type { Found } from "./found";
import { docText, displayTitle, type Note } from "./types";

export interface Done {
  words: string;
  /** Where it is now. */
  href?: string;
  undo?: () => Promise<unknown>;
}

/** Something a person can do about it, in plain words. */
export class FoundError extends Error {
  constructor(
    message: string,
    public href?: string,
  ) {
    super(message);
  }
}

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export function whenWords(f: Extract<Found, { kind: "event" }>): string {
  const d = new Date(`${f.date}T${f.start ?? "12:00"}:00`);
  const day = d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "long" });
  return f.start ? `${day}, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` : day;
}

async function event(note: Note, f: Extract<Found, { kind: "event" }>): Promise<Done> {
  let time: { start: string; end: string };
  if (!f.start) time = { start: f.date, end: f.date };
  else {
    const start = new Date(`${f.date}T${f.start}:00`);
    const end = f.end ? new Date(`${f.date}T${f.end}:00`) : new Date(start.getTime() + 3_600_000);
    if (end <= start) end.setDate(end.getDate() + 1); // past midnight
    time = { start: start.toISOString(), end: end.toISOString() };
  }
  const { event: made } = await calendarApi.create({ title: f.title, all_day: !f.start, ...time, tz: zone(), location: f.place || undefined, description: note.title.trim() && note.title.trim() !== f.title ? `From the note “${note.title.trim()}”` : undefined });
  return { words: `In your calendar, ${whenWords(f)}`, href: `/calendar?event=${made.event_id}`, undo: () => calendarApi.remove(made.event_id) };
}

async function contact(f: Extract<Found, { kind: "contact" }>): Promise<Done> {
  const { file_id } = await itemsApi.openApp("contacts");
  const res = await itemsApi.action(file_id, "add_contacts", {
    contacts: [{ full_name: f.name, phones: f.phone ? [{ label: "", value: f.phone }] : [], emails: f.email ? [{ label: "", value: f.email }] : [] }],
    on_duplicate: "merge",
  });
  const out = res.result as { added?: { id: string; name: string }[]; merged?: { id: string; name: string }[] } | null;
  const added = out?.added?.[0];
  const had = out?.merged?.[0];
  if (!added && !had) throw new FoundError("Contacts couldn't make sense of that one.");
  const id = (added ?? had)!.id;
  return {
    words: added ? "In your contacts" : `Added to ${had!.name} in your contacts`,
    href: `/apps/contacts/${file_id}?contact=${encodeURIComponent(id)}`,
    undo: added ? () => itemsApi.action(file_id, "delete_contact", { contact_ids: [id] }) : undefined,
  };
}

async function place(f: Extract<Found, { kind: "place" }>): Promise<Done> {
  const look = `/maps?q=${encodeURIComponent(f.address)}`;
  let hit;
  try {
    hit = (await mapsApi.search(f.address))[0];
  } catch {
    throw new FoundError("Maps isn't available just now.");
  }
  if (!hit) throw new FoundError("Maps doesn't know that address.", look);
  const saved = await mapsApi.save({ kind: "favourite", name: f.name.slice(0, 200), address: hit.address ?? f.address, lat: hit.lat, lon: hit.lon });
  return { words: "Saved in Maps", href: look, undo: () => mapsApi.remove(saved.id) };
}

async function recipe(note: Note): Promise<Done> {
  const words = note.kind === "list" ? note.items.map((i) => i.text).join("\n") : docText(note.body_doc, note.items).replace(/^[☐☑] /gm, "");
  const { data } = await apiClient.post<{ status: string; title?: string; href?: string; file_id?: string; recipe_id?: string; message?: string; duplicate?: { href: string } | null }>(
    "/items/k/mealplan/save",
    { text: `${displayTitle(note)}\n${words}` },
    { timeout: 60_000 },
  );
  if (data.status === "saved" && data.file_id) {
    const { file_id, recipe_id } = data;
    return { words: "In your recipes", href: data.href, undo: () => itemsApi.action(file_id, "delete_recipes", { recipe_ids: [recipe_id] }) };
  }
  if (data.status === "duplicate") return { words: "Already in your recipes", href: data.duplicate?.href };
  throw new FoundError(data.message ?? "Recipes couldn't read this one.");
}

/** Everything but tasks: those are picked first (``TasksSheet``). */
export function doFound(note: Note, f: Exclude<Found, { kind: "tasks" }>): Promise<Done> {
  if (f.kind === "event") return event(note, f);
  if (f.kind === "contact") return contact(f);
  if (f.kind === "place") return place(f);
  return recipe(note);
}
