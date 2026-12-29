import type { LucideIcon } from "lucide-react";
import { Archive, Settings, Store, Trash2 } from "lucide-react";

import { BUILT_IN_APPS, CORE_APPS, type NavApp } from "@/items/builtInApps";
import { PLACES } from "@/lib/paletteCommands";
import { findSettings } from "@/settings/all";

/** Somewhere in Promptly the box can take you: an app, a page, a setting. */
export interface Place {
  to: string;
  name: string;
  /** What it is, when that isn't plain. */
  second?: string;
  app?: NavApp;
  icon?: LucideIcon;
}

const EXTRA: Place[] = [
  { to: "/apps/store", name: "Get more apps", icon: Store },
  { to: "/trash", name: "Trash", icon: Trash2 },
  { to: "/archive", name: "Archived chats", icon: Archive },
];

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Every typed word starts a word of ``text``. */
export function says(text: string, query: string): boolean {
  const want = words(query);
  const has = words(text);
  return want.length > 0 && want.every((w) => has.some((h) => h.startsWith(w)));
}

/** Where ``query`` could want to go, best first, at most four. The name counts
 *  most, then what people also call it. */
export function placesFor(query: string, apps: NavApp[], admin: boolean): Place[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const found: { place: Place; rank: number }[] = [];
  const add = (place: Place, also: string) => {
    if (found.some((f) => f.place.to === place.to)) return;
    const name = place.name.toLowerCase();
    const rank = name === q ? 0 : name.startsWith(q) ? 1 : says(name, q) ? 2 : q.length > 2 && says(also, q) ? 3 : -1;
    if (rank >= 0) found.push({ place, rank });
  };
  const other = (to: string) => PLACES.filter((p) => p.to === to || (to === "/photos" && p.to === "/files/photos")).flatMap((p) => p.words).join(" ");
  for (const app of apps) add({ to: app.to, name: app.name, app }, other(app.to));
  // Pages that aren't apps. An app the person doesn't have stays out.
  const mine = new Set(apps.map((a) => a.to));
  const allApps = new Set([...BUILT_IN_APPS, ...CORE_APPS].map((a) => a.to));
  for (const p of PLACES) {
    if (mine.has(p.to) || allApps.has(p.to) || /^\/(settings|apps|tasks|files\/photos)(\/|$)/.test(p.to)) continue;
    add({ to: p.to, name: p.label, app: apps.find((a) => p.to.startsWith(a.to)) }, p.words.join(" "));
  }
  for (const p of EXTRA) add(p, "");
  add({ to: "/settings", name: "Settings", icon: Settings }, "account preferences options");
  // Every single setting too, under the names it has there. Two letters are a word on their way.
  if (q.length > 2)
    for (const f of findSettings(q, { admin }, 4)) if (f.to !== "/settings") add({ to: f.to, name: f.name, second: f.where === "Settings" ? "Settings" : `Settings, ${f.where}`, icon: f.icon }, f.also);
  return found
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 4)
    .map((f) => f.place);
}

/** It reads like something to ask, not like the name of a thing. */
export const asks = (query: string): boolean => /\?\s*$/.test(query) || /^(what|when|where|who|why|how|which|can|could|should|would|is|are|do|does|did|will|tell|explain|write|help|give|plan|summari[sz]e)\b.*\s\S/i.test(query.trim());
