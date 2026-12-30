import { authApi } from "@/api/auth";
import type { TodayHome } from "@/api/home";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { sameThing, type Widget } from "../board/layout";

/** Which of a home's cards are on Today too: the person's own setting, each with an id of its own there. */

export const MOST_ON_TODAY = 12;

export type Offer = Omit<Widget, "id" | "at">;

/** The same card, wherever it was put. */
export const sameCard = (a: Offer, b: Offer) =>
  a.type === b.type && (a.type === "device" || a.type === "music" ? a.key === b.key || sameThing(a.key, b.key) : a.type === "room" ? (a.area ?? "") === (b.area ?? "") : (a.items ?? []).join() === (b.items ?? []).join());

export function todayId(taken: string[]): string {
  for (;;) {
    const id = `home-${Math.random().toString(36).slice(2, 10) || "a"}`;
    if (!taken.includes(id)) return id;
  }
}

export const entryOf = (homeId: string, w: Offer, taken: string[]): TodayHome => {
  const { type, size, title, key, area, items } = w;
  const widget = JSON.parse(JSON.stringify({ id: "card", type, size, title, key, area, items })) as Widget;
  return { id: todayId(taken), home: homeId, widget };
};

export function useOnToday() {
  const list = useAuthStore((s) => s.user?.settings?.today_home) ?? [];
  const patch = useAuthStore((s) => s.patchSettings);
  const setUser = useAuthStore((s) => s.setUser);
  const save = async (next: TodayHome[]) => {
    const before = list;
    patch({ today_home: next });
    try {
      setUser(await authApi.updatePreferences({ today_home: next }));
      return true;
    } catch (err) {
      patch({ today_home: before });
      toast.error(apiErrorMessage(err, "Couldn't change Today."));
      return false;
    }
  };
  return {
    full: list.length >= MOST_ON_TODAY,
    has: (homeId: string, w: Offer) => list.some((t) => t.home === homeId && sameCard(t.widget, w)),
    add: (homeId: string, w: Offer) => save([...list, entryOf(homeId, w, list.map((t) => t.id))]),
    remove: (homeId: string, w: Offer) => save(list.filter((t) => !(t.home === homeId && sameCard(t.widget, w)))),
  };
}
