import { create } from "zustand";

import type { LiveCardData } from "./types";

interface LiveState {
  /** Each feed's cards, as last reported. */
  byFeed: Record<string, LiveCardData[]>;
  setFeed: (feedId: string, cards: LiveCardData[]) => void;
}

export const useLiveStore = create<LiveState>((set) => ({
  byFeed: {},
  setFeed: (feedId, cards) =>
    set((s) => {
      if (cards.length === 0 && !(s.byFeed[feedId]?.length)) return s;
      return { byFeed: { ...s.byFeed, [feedId]: cards } };
    }),
}));

/** The newest version of every card, so a button always runs the handler
 *  from the feed's latest render (the store only updates when what a card
 *  shows changes). */
export const latestCards = new Map<string, LiveCardData>();

/** Every feed's cards, most important first. */
export function sortCards(byFeed: Record<string, LiveCardData[]>): LiveCardData[] {
  return Object.values(byFeed)
    .flat()
    .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
}
