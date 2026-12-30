/** Calling whoever a chat of another app is with: their own number, from your
 *  contacts, or on Promptly when they are here too. Which it is, is said first. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Phone, Smartphone, Video } from "lucide-react";
import type { ReactNode } from "react";

import { roomAppsApi, type Reach } from "@/api/roomApps";
import type { Bootstrap, Room } from "@/api/rooms";
import { MenuButton, type MenuItem } from "@/components/shared/Menu";
import { telHref } from "@/items/kinds/contacts/model";
import { isTouch } from "@/items/kinds/contacts/reach";
import { calls } from "@/rtc/call/actions";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

export const reachKey = (roomId: string) => ["rooms", "reach", roomId];

const placed = (label: string) => (label ? label.toLowerCase() : "their phone");

/** The lines of the menu; none: nobody to call. */
export function callItems(r: Reach | undefined, o: { voice: boolean; touch: boolean; thatsThem: () => void; copy: (n: string) => void; dial: (n: string) => void; promptly: (video: boolean) => void }): MenuItem[] {
  if (!r) return [];
  if (r.maybe && !r.phones.length && !r.account)
    return [
      { type: "label", label: `${r.maybe.name} is in your contacts` },
      { label: "Yes, it's the same person", icon: Check, keepOpen: true, onSelect: o.thatsThem },
    ];
  return [
    ...r.phones.map((p, i): MenuItem => ({ id: `call${i}`, label: `Call ${placed(p.label)}`, icon: Smartphone, hint: p.value, onSelect: () => o.dial(p.value) })),
    ...(r.account && o.voice
      ? ([
          { label: "Call on Promptly", icon: Phone, onSelect: () => o.promptly(false) },
          { label: "Video call on Promptly", icon: Video, onSelect: () => o.promptly(true) },
        ] satisfies MenuItem[])
      : []),
    // A computer may have nothing to call with: the number is of use anyway.
    ...(!o.touch && r.phones.length ? ([{ type: "divider" }, ...r.phones.map((p, i) => ({ id: `copy${i}`, label: r.phones.length > 1 ? `Copy ${p.value}` : "Copy the number", icon: Copy, onSelect: () => o.copy(p.value) }))] satisfies MenuItem[]) : []),
  ];
}

export function CallThem({ b, room, title, words, instead }: { b: Bootstrap; room: Room; title: string; /** With "Call" under it, among the big ones of the panel. */ words?: boolean; /** What stands here while you have no number for them. */ instead?: ReactNode }) {
  const qc = useQueryClient();
  const { data: r } = useQuery({ queryKey: reachKey(room.id), queryFn: () => roomAppsApi.reach(room.id), enabled: !room.group, staleTime: 60_000 });
  const thatsThem = async () => {
    if (!r?.maybe) return;
    try {
      await roomAppsApi.saveContact(room.id, { person_id: room.person_id ?? undefined, name: r.maybe.name, phones: [], link: true, picture: true, into: r.maybe.id });
      const now = await qc.fetchQuery({ queryKey: reachKey(room.id), queryFn: () => roomAppsApi.reach(room.id) });
      if (!now.phones.length && !now.account) toast.success(`Added to ${r.maybe.name}. There's no number on that contact yet`);
    } catch (err) {
      toast.error(apiErrorMessage(err, "That didn't work. Try again."));
    }
  };
  const items = callItems(r, {
    voice: b.voice_available === true,
    touch: isTouch(),
    thatsThem: () => void thatsThem(),
    dial: (n) => (window.location.href = telHref(n, r!.country)),
    copy: (n) => void navigator.clipboard.writeText(n).then(() => toast.success("Number copied"), () => toast.error(`The number is ${n}`)),
    promptly: (video) => void calls.startWith([r!.account!], video ? "video" : "audio"),
  });
  if (!items.length || (instead && !r?.phones.length)) return instead ?? null;
  return words ? (
    <MenuButton label={`Call ${title}`} items={items} className="rm-quick-b" placement="bottom-start">
      <Phone aria-hidden />
      <span>Call</span>
    </MenuButton>
  ) : (
    <MenuButton label={`Call ${title}`} items={items} className="ui-ib ui-reach">
      <Phone className="h-5 w-5" aria-hidden />
      <span className="sr-only">Call {title}</span>
    </MenuButton>
  );
}
