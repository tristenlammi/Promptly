import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import { apiClient } from "@/api/client";
import type { RoomUser } from "@/api/rooms";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { cardAfter, HOUSE_KEY, houseApi, houseContactId, isHouseOnly, joinHouse, sharedOf, SHARED_FIELDS, useHouse, type HouseCard } from "./house";
import type { Handle } from "./shared";
import type { Contact, ContactsData } from "./types";

/*
 * Everyone you know: your own contacts, with House over them, and what the
 * server knows about them for you (who is on Promptly, when you were last in
 * touch). The list and the page read it; a change goes where it belongs:
 * into your own file, onto the House card, or both.
 */

export interface Plan {
  kind: "plan";
  id: string;
  at: string;
  day: string;
  last_day: string;
  all_day: boolean;
  title: string;
  place: string;
  url: string;
}

export interface Facts {
  last: Record<string, { day: string; how: string }>;
  soon: Record<string, Plan>;
  users: Record<string, RoomUser>;
}

const NONE: Facts = { last: {}, soon: {}, users: {} };
export const FACTS_KEY = ["people-hub", "nudges"] as const;

export function useBook(item: Handle) {
  const qc = useQueryClient();
  const house = useHouse();
  // Your own book only: one shared with you is its owner's.
  const cards = useMemo(() => house.data?.people ?? [], [house.data]);
  const own = item.data;
  const data = useMemo<ContactsData>(() => ({ ...own, contacts: joinHouse(own.contacts, cards) }), [own, cards]);
  const byId = useMemo(() => {
    const m = new Map(data.contacts.map((c) => [c.id, c]));
    // The address from before you wrote something about them still finds them.
    for (const c of data.contacts) if (c.house_id) m.set(houseContactId(c.house_id), c);
    return m;
  }, [data]);
  // Asked again when who you are nudged about, or who is linked, changes.
  const stamp = useMemo(() => own.contacts.filter((c) => c.cadence_days || c.promptly_user_id).map((c) => `${c.id}${c.promptly_user_id}`).join() + own.contacts.length, [own.contacts]);
  const facts =
    useQuery({
      queryKey: [...FACTS_KEY, stamp],
      queryFn: async () => (await apiClient.get<Facts>("/people/nudges")).data,
      staleTime: 60_000,
      retry: 1,
      placeholderData: (was) => was,
    }).data ?? NONE;

  const setCard = useCallback(
    (h: HouseCard) =>
      qc.setQueryData<{ people: HouseCard[]; gone: HouseCard[] }>(HOUSE_KEY, (was) => {
        const without = (l: HouseCard[]) => l.filter((x) => x.id !== h.id);
        const { people = [], gone = [] } = was ?? {};
        if (h.gone_at) return { people: without(people), gone: [...without(gone), h] };
        return { people: people.some((x) => x.id === h.id) ? people.map((x) => (x.id === h.id ? h : x)) : [...people, h], gone: without(gone) };
      }),
    [qc],
  );

  /** Change what is yours about someone. A House person you have no contact
   *  for gets one now. ``fn`` may run again on newer data. */
  const edit = useCallback(
    (c: Contact, fn: (draft: Contact, d: ContactsData) => void) => {
      const now = new Date().toISOString();
      item.update((d) => {
        let mine = d.contacts.find((x) => x.id === c.id) ?? (c.house_id ? d.contacts.find((x) => x.house_id === c.house_id) : undefined);
        if (!mine) {
          if (!isHouseOnly(c.id)) return;
          // The same id on every device, so two of them never make two.
          mine = { ...structuredClone(c), id: `h-${c.house_id.replace(/-/g, "")}`, created_at: now };
          d.contacts.push(mine);
        }
        fn(mine, d);
        mine.updated_at = now;
      });
    },
    [item],
  );

  /** Save the details someone changed: into your file, and onto the House
   *  card when they have one. */
  const saveDetails = useCallback(
    (c: Contact, next: Contact, keys: (keyof Contact)[], also?: (draft: Contact, d: ContactsData) => void) => {
      const values = Object.fromEntries(keys.map((k) => [k, structuredClone(next[k])]));
      const h = cards.find((x) => x.id === c.house_id);
      const mineToo = !isHouseOnly(c.id) || keys.some((k) => !SHARED_FIELDS.includes(k)) || !!also;
      const before = own.contacts.find((x) => x.id === c.id);
      if (mineToo)
        edit(c, (x, d) => {
          Object.assign(x, structuredClone(values));
          also?.(x, d);
        });
      if (!h || !keys.some((k) => SHARED_FIELDS.includes(k))) return;
      void houseApi
        .change(h.id, cardAfter(h, before, next, keys as string[]), h.rev)
        .then(setCard)
        .catch((e) => {
          toast.error(apiErrorMessage(e, "Everyone at home doesn't see that change yet. Try again when you're connected."));
          void qc.invalidateQueries({ queryKey: HOUSE_KEY });
        });
    },
    [cards, edit, own.contacts, qc, setCard],
  );

  /** Into House, or out of it, for everyone at home. */
  const setHouse = useCallback(
    async (c: Contact, on: boolean): Promise<boolean> => {
      try {
        if (on) {
          const h = await houseApi.add(sharedOf(c));
          setCard(h);
          edit(c, (x) => void (x.house_id = h.id));
          if (h.joined) void qc.invalidateQueries({ queryKey: HOUSE_KEY });
          return true;
        }
        const id = c.house_id;
        // What everyone corrected on the card stays on your own contact.
        if (!isHouseOnly(c.id)) edit(c, (x) => Object.assign(x, sharedOf(c)));
        setCard(await houseApi.remove(id));
        toast.success("Taken out of House, for everyone at home", {
          action: { label: "Undo", onClick: () => void houseApi.back(id).then(setCard).catch((e) => toast.error(apiErrorMessage(e, "Couldn't put them back."))) },
        });
        return true;
      } catch (e) {
        toast.error(apiErrorMessage(e, "That needs a connection. Nothing was changed."));
        return false;
      }
    },
    [edit, qc, setCard],
  );

  return useMemo(
    () => ({
      item,
      /** Everyone, as shown. */
      data,
      facts,
      /** Do you live here? Without that there is no House. */
      home: house.home,
      gone: house.data?.gone ?? [],
      find: (id: string | null | undefined) => (id ? byId.get(id) : undefined),
      /** Is this contact in House right now? */
      inHouse: (c: Contact) => !!c.house_id && cards.some((h) => h.id === c.house_id),
      edit,
      saveDetails,
      setHouse,
    }),
    [item, data, facts, house.home, house.data, byId, cards, edit, saveDetails, setHouse],
  );
}

export type Book = ReturnType<typeof useBook>;
