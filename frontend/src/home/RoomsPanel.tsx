import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp } from "lucide-react";

import { homeApi, type Home } from "@/api/home";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { OpenHomeAssistant } from "./homeAssistant";
import { HOMES_KEY, look } from "./live";

/** The order the rooms come in, for everyone in the home. The rooms themselves, and their names, are Home Assistant's. */
export function RoomsPanel({ home }: { home: Home }) {
  const qc = useQueryClient();
  const box = home.boxes[0];
  const order = useMutation({
    mutationFn: (ids: string[]) => homeApi.orderRooms(home.id, box.id, ids),
    onMutate: (ids) => qc.setQueryData<Home[]>(HOMES_KEY, (old) => old?.map((h) => (h.id === home.id ? { ...h, areas: [...h.areas].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)) } : h))),
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't move it.")),
    onSettled: () => look(qc, home.id),
  });
  const move = (at: number, by: number) => {
    const ids = home.areas.map((a) => a.id);
    [ids[at], ids[at + by]] = [ids[at + by], ids[at]];
    order.mutate(ids);
  };
  const last = home.areas.length - 1;
  return (
    <>
      <p className="hm-muted -mt-2">Rooms and their names come from Home Assistant. Their order here is the same for everyone in this home.</p>
      {home.areas.length > 0 && (
        <ul className="hm-list" aria-label="Rooms">
          {home.areas.map((a, i) => (
            <li key={a.id} className="hm-li">
              <span className="hm-grow nm">{a.name}</span>
              <button type="button" className="hm-rb plain" aria-label={`Move ${a.name} up`} disabled={i === 0 || order.isPending} onClick={() => move(i, -1)}><ArrowUp className="h-[18px] w-[18px]" aria-hidden /></button>
              <button type="button" className="hm-rb plain" aria-label={`Move ${a.name} down`} disabled={i === last || order.isPending} onClick={() => move(i, 1)}><ArrowDown className="h-[18px] w-[18px]" aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}
      <OpenHomeAssistant home={home} className="hm-btn wide">Change rooms in Home Assistant</OpenHomeAssistant>
    </>
  );
}
