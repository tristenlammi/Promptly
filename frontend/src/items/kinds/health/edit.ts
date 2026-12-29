import { useEffect, useState } from "react";

import { uid } from "@/items/ui/format";
import type { ItemHandle } from "@/items/useItem";
import { toast } from "@/store/toastStore";

import type { HealthData, Reading } from "./types";
import { nowISO } from "./zone";

export type Item = ItemHandle<HealthData>;

let shown: string | number | undefined;

/** What just happened, with Undo where it can be undone. One at a time. */
export function tell(text: string, undo?: () => void): void {
  if (shown !== undefined) toast.dismiss(shown as never);
  shown = toast.success(text, undo ? { action: { label: "Undo", onClick: undo } } : undefined) as never;
}

export function blankReading(metric: string, at = nowISO()): Omit<Reading, "id"> {
  return { metric, at, value: null, sys: null, dia: null, pulse: null, arm: null, position: null, context: null, bed: null, quality: null, note: "" };
}

/** Put it in, in order of time (a mutator helper). Never trims old readings at
 *  the ceiling: the server says no past it, and the file's menu offers to
 *  archive older ones. */
export function insertReading(d: HealthData, r: Omit<Reading, "id"> & { id?: string }): string {
  const row = { ...r, id: r.id ?? uid("r") } as Reading;
  if (d.readings.some((x) => x.id === row.id)) return row.id;
  const arr = d.readings;
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].at <= row.at) lo = mid + 1;
    else hi = mid;
  }
  arr.splice(lo, 0, row);
  return row.id;
}

type Lists = "symptoms" | "appointments" | "labs" | "vaccinations";
const timeOf = (x: { at?: string; day?: string }) => x.at ?? x.day ?? "";

/** Save a row of one of the lists: a new one, or in place of itself. */
export function putRow<K extends Lists>(item: Item, key: K, row: HealthData[K][number]): void {
  item.update((d) => {
    const list = d[key] as { id: string; at?: string; day?: string }[];
    const i = list.findIndex((x) => x.id === row.id);
    if (i >= 0) list[i] = structuredClone(row);
    else list.push(structuredClone(row));
    list.sort((a, b) => (timeOf(a) < timeOf(b) ? -1 : timeOf(a) > timeOf(b) ? 1 : 0));
  });
}

/** Take a row out; Undo puts it back as it was. */
export function dropRow(item: Item, key: Lists, id: string, said: string): void {
  const row = (item.data[key] as { id: string }[]).find((x) => x.id === id);
  if (!row) return;
  item.update((d) => {
    (d as unknown as Record<string, { id: string }[]>)[key] = (d[key] as { id: string }[]).filter((x) => x.id !== id);
  });
  tell(said, () => putRow(item, key, row as never));
}

export function parseNum(s: string): number | null {
  const n = parseFloat(s.replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

export function round(v: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

/** Now, looked at twice a minute and when they come back to the page. */
export function useNow(): string {
  const [now, setNow] = useState(nowISO);
  useEffect(() => {
    const look = () => setNow(nowISO());
    const t = window.setInterval(look, 30_000);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);
  return now;
}
