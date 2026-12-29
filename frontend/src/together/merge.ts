import type { GroupKey, MightItem, TogetherGroup, TogetherItem, TogetherPart } from "@/api/together";

/* Putting the page's two parts together, and changing it at once when the
 * person says yes or no. */

/** What arrives first stays where it is; what arrives later goes under it. */
export const LATE: ReadonlySet<GroupKey> = new Set<GroupKey>(["mail", "files", "notes", "photos"]);
const ORDER: GroupKey[] = ["calendar", "trips", "todo", "money", "places", "linked", "mail", "files", "notes", "photos"];

export const sameThing = (a: { kind: string; id: string }, b: { kind: string; id: string }) => a.kind === b.kind && a.id === b.id;

export interface Merged {
  groups: TogetherGroup[];
  might: MightItem[];
  failed: string[];
}

/** ``hide``: groups the page draws itself (a trip's album): only what someone
 *  linked by hand is kept of them. */
export function merge(first: TogetherPart | undefined, rest: TogetherPart | undefined, hide: readonly GroupKey[] = []): Merged {
  const by = new Map<GroupKey, TogetherGroup>();
  for (const group of [...(first?.groups ?? []), ...(rest?.groups ?? [])]) {
    let g = group;
    if (hide.includes(g.key)) {
      const byHand = g.items.filter((i) => i.link_id);
      if (!byHand.length) continue;
      g = { ...g, items: byHand, count: byHand.length, note: "" };
    }
    const had = by.get(g.key);
    if (!had) {
      by.set(g.key, g);
      continue;
    }
    const fresh = g.items.filter((i) => !had.items.some((x) => sameThing(x, i)));
    by.set(g.key, { ...had, items: [...had.items, ...fresh], note: had.note || g.note, count: had.items.length + Math.max(g.count - (g.items.length - fresh.length), fresh.length) });
  }
  const shown = [...by.values()];
  const might = [...(first?.might ?? []), ...(rest?.might ?? [])].filter((m) => !hide.includes(m.group) && !shown.some((g) => g.items.some((i) => sameThing(i, m))));
  return {
    groups: ORDER.flatMap((k) => by.get(k) ?? []),
    might,
    failed: [...new Set([...(first?.failed ?? []), ...(rest?.failed ?? [])])],
  };
}

/** One thing once: what's in "Next" isn't said again in the groups below. */
export function beyondNext(groups: TogetherGroup[], next: { kind: string; id: string }[]): TogetherGroup[] {
  return groups.flatMap((g) => {
    const items = g.items.filter((i) => !next.some((n) => sameThing(n, i)));
    return items.length ? [items.length === g.items.length ? g : { ...g, items, count: g.count - (g.items.length - items.length) }] : [];
  });
}

export const TITLES: Record<GroupKey, string> = {
  calendar: "Calendar", trips: "Trips", todo: "To do", money: "Money", places: "Places", linked: "Also linked", mail: "Emails", files: "Files", notes: "Notes", photos: "Photos",
};

/** The page without this thing. */
export function without(p: TogetherPart, thing: { kind: string; id: string }): TogetherPart {
  return {
    ...p,
    next: p.next.filter((n) => !sameThing(n, thing)),
    might: p.might.filter((m) => !sameThing(m, thing)),
    groups: p.groups
      .map((g) => {
        const items = g.items.filter((i) => !sameThing(i, thing));
        return items.length === g.items.length ? g : { ...g, items, count: g.count - 1 };
      })
      .filter((g) => g.items.length > 0),
  };
}

/** The page with this "might belong" thing where it belongs. */
export function accepted(p: TogetherPart, m: MightItem, linkId: string): TogetherPart {
  const item: TogetherItem = { ...m, link_id: linkId };
  const base = without(p, m);
  const has = base.groups.some((g) => g.key === m.group);
  return {
    ...base,
    groups: has
      ? base.groups.map((g) => (g.key === m.group ? { ...g, items: [item, ...g.items], count: g.count + 1 } : g))
      : [...base.groups, { key: m.group, title: TITLES[m.group], count: 1, note: "", items: [item] }],
  };
}

/** Who will see an added thing, said before it's added. "" when nobody else
 *  can open the page: then there's nothing to say. */
export function whoSees(seenBy: string[], sharedWith: string[]): string {
  if (sharedWith.length === 0) return "";
  if (seenBy.length === 0) return "Only you will see it here";
  if (seenBy.length === 1) return `${seenBy[0]} will see it too`;
  if (seenBy.length === 2) return `${seenBy[0]} and ${seenBy[1]} will see it too`;
  return `${seenBy[0]}, ${seenBy[1]} and ${seenBy.length - 2} more will see it too`;
}

/** "Today", "Tomorrow", "In 5 days", "In 3 weeks", "Overdue". */
export function inDays(days: number): string {
  if (days < 0) return "Overdue";
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days < 14) return `In ${days} days`;
  if (days < 60) return `In ${Math.round(days / 7)} weeks`;
  return `In ${Math.round(days / 30.4)} months`;
}
