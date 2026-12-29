import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { apiClient } from "@/api/client";
import { addDays } from "@/items/ui";
import type { ItemHandle } from "@/items/useItem";

import type { MealsData } from "./types";

/* Years of days: the last three months come with the page, a month before
 * that when somebody looks at it (items/months.ts). */

type Item = ItemHandle<MealsData>;

/** A day to show. When its month isn't here yet, it's fetched, and the month
 *  before with it: whoever goes back goes on going back. */
export function useDayHere(item: Item, day: string, on = true): "here" | "opening" | "away" {
  const here = item.has(day);
  const [failed, setFailed] = useState("");
  const [tries, setTries] = useState(0);
  const { open } = item;
  useEffect(() => {
    if (here || !on) return;
    let live = true;
    open([day.slice(0, 7), addDays(`${day.slice(0, 7)}-01`, -1).slice(0, 7)]).then(
      () => live && setFailed(""),
      () => live && setFailed(day),
    );
    const again = () => setTries((n) => n + 1);
    window.addEventListener("online", again);
    return () => {
      live = false;
      window.removeEventListener("online", again);
    };
  }, [here, on, day, open, tries]);
  return here ? "here" : failed === day ? "away" : "opening";
}

interface Older {
  foods: Record<string, number>;
  slots: Record<string, number>;
  days: Set<string>;
}
const NONE: Older = { foods: {}, slots: {}, days: new Set() };

/** What is counted over all the years: the older months by the server (null
 *  until it has), the ones that came with the page here. */
export function useOlder(item: Item): Older | null {
  const ids = Object.entries(item.apart).map(([m, [id]]) => m + id).sort().join();
  const { data } = useQuery({
    queryKey: ["items", "meals", "older", item.fileId, ids],
    queryFn: async () => {
      const { data: got } = await apiClient.get<{ foods: Record<string, number>; slots: Record<string, number>; days: string[] }>(`/items/k/meals/older/${item.fileId}`);
      return { ...got, days: new Set(got.days) };
    },
    enabled: !!ids,
    staleTime: Infinity,
  });
  return ids ? data ?? null : NONE;
}

/** The days that came with the page, without the older ones since opened. */
export const newDays = (item: Item) => Object.entries(item.data.days ?? {}).filter(([d]) => !(d.slice(0, 7) in item.apart)).map(([, x]) => x);
