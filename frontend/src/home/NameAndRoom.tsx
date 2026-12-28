import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { homeApi, type Home, type HomeEntity } from "@/api/home";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { HOMES_KEY } from "./live";

const NEW_ROOM = "__new__";

/** What a device is called and which room it's in: for whoever looks after the home. */
export function NameAndRoom({ home, e, onSaved }: { home: Home; e: HomeEntity; onSaved: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(e.name);
  const [area, setArea] = useState(e.area ?? "");
  const [room, setRoom] = useState("");
  const save = useMutation({
    mutationFn: async () => {
      let to = area;
      if (to === NEW_ROOM) to = room.trim() ? (await homeApi.addRoom(home.id, e.box_id, room.trim())).id : "";
      const change: { entity_id: string; name?: string; area?: string } = { entity_id: e.id };
      if (name.trim() && name.trim() !== e.name) change.name = name.trim();
      if (to !== (e.area ?? "")) change.area = to;
      if (change.name !== undefined || change.area !== undefined) await homeApi.updateDevice(home.id, e.box_id, change);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: HOMES_KEY });
      onSaved();
    },
    onError: (err) => toast.error(apiErrorMessage(err, "Couldn't save that. Try again.")),
  });
  const changed = name.trim() !== e.name || area !== (e.area ?? "");
  return (
    <form
      className="flex flex-col gap-3 pt-1"
      onSubmit={(ev) => {
        ev.preventDefault();
        if (changed && name.trim()) save.mutate();
      }}
    >
      <label className="block text-[13px] font-medium">
        <span className="mb-1.5 block">Name</span>
        <input className="hm-field" value={name} maxLength={80} onChange={(ev) => setName(ev.target.value)} />
      </label>
      <label className="block text-[13px] font-medium">
        <span className="mb-1.5 block">Room</span>
        <select className="hm-field" value={area} onChange={(ev) => setArea(ev.target.value)}>
          <option value="">No room yet</option>
          {home.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          <option value={NEW_ROOM}>A new room…</option>
        </select>
      </label>
      {area === NEW_ROOM && <input className="hm-field" value={room} maxLength={60} placeholder="Room name" aria-label="New room name" onChange={(ev) => setRoom(ev.target.value)} />}
      <button type="submit" className="hm-btn go wide" disabled={!changed || save.isPending || !name.trim()}>{save.isPending ? "Saving…" : "Save"}</button>
    </form>
  );
}
