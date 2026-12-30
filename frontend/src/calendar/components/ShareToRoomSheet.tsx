import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { calendarApi, type CalEvent } from "@/api/calendar";
import { roomsApi } from "@/api/rooms";
import { extractError } from "@/components/files/helpers";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { SkeletonAvatarRows } from "@/components/shared/Skeleton";
import { ToggleRow } from "@/components/shared/Toggle";
import { BOOTSTRAP_KEY as ROOMS_BOOTSTRAP_KEY } from "@/rooms/cache";
import { PickChats, roomsOf, type Pick } from "@/rooms/components/PickChats";
import { toast } from "@/store/toastStore";

import { addUsers, useRefreshEvents } from "../data";

/** Send an event's card into one of my chats (and maybe invite everyone there). */
export function ShareToRoomSheet({ ev, open, onClose, sharedIds }: { ev: CalEvent; open: boolean; onClose: () => void; sharedIds: string[] }) {
  const qc = useQueryClient();
  const refresh = useRefreshEvents();
  const { data: rb, isError } = useQuery({ queryKey: ROOMS_BOOTSTRAP_KEY, queryFn: roomsApi.bootstrap, staleTime: 30_000, enabled: open });
  const [picked, setPicked] = useState<Pick | null>(null);
  const [inviteAll, setInviteAll] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setPicked(null);
    setInviteAll(false);
  }, [open]);

  const share = async () => {
    if (!picked || busy) return;
    setBusy(true);
    try {
      const [room] = await roomsOf([picked]);
      const r = await calendarApi.share(ev.event_id, room, inviteAll);
      addUsers(r.users);
      toast.success(`Sent to ${picked.title}`);
      void qc.invalidateQueries({ queryKey: ["calendar", "event", ev.event_id] });
      if (inviteAll) refresh();
      onClose();
    } catch (err) {
      toast.error(extractError(err) || "Couldn't send it there.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Send to a chat"
      description={`“${ev.title}”, as a card people can add to their calendar`}
      size="md"
      footer={
        <Button variant="primary" block disabled={!picked} loading={busy} onClick={() => void share()}>
          Send
        </Button>
      }
    >
      {rb ? (
        <PickChats own b={rb} picked={picked ? [picked] : []} onPick={(p) => setPicked((was) => (was?.id === p.id && was.kind === p.kind ? null : p))} />
      ) : isError ? (
        <p className="ui-small py-4">Couldn't load your chats.</p>
      ) : (
        <SkeletonAvatarRows count={4} className="-mx-3" />
      )}
      {picked && sharedIds.includes(picked.id) && <p className="ui-small mt-2">It was already sent there.</p>}
      <ToggleRow className="-mx-3 mt-1" checked={inviteAll} onChange={setInviteAll} title="Invite everyone there too" detail="Off, people can add themselves from the card." />
    </Dialog>
  );
}
