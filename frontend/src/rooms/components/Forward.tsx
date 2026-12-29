/** Send a message on to other chats. It goes as it is, marked as forwarded. */
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { roomsApi, type Bootstrap, type Message } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { saidWords, whatOf } from "../chats";
import { useRoomsStore } from "../store";
import { PickChats, roomsOf, type Pick } from "./PickChats";

const MOST = 10;

export function ForwardSheet({ b, m, onClose }: { b: Bootstrap; m: Message | null; onClose: () => void }) {
  const navigate = useNavigate();
  const [picked, setPicked] = useState<Pick[]>([]);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<Message | null>(m);
  useEffect(() => {
    if (!m) return;
    setShown(m);
    setPicked([]);
    setBusy(false);
  }, [m]);
  const pick = (p: Pick) => setPicked((was) => (was.some((x) => x.kind === p.kind && x.id === p.id) ? was.filter((x) => !(x.kind === p.kind && x.id === p.id)) : was.length < MOST ? [...was, p] : was));
  const send = async () => {
    if (!m || !picked.length || busy) return;
    setBusy(true);
    try {
      const rooms = await roomsOf(picked);
      for (const got of await roomsApi.forward(m.id, rooms)) useRoomsStore.getState().upsertMessage(got);
      toast.success(picked.length > 1 ? `Sent to ${picked.length} chats` : `Sent to ${picked[0].title}`, { action: { label: "Open", onClick: () => navigate(`/rooms/r/${rooms[0]}`) } });
      onClose();
    } catch (err) {
      toast.error(apiErrorMessage(err, "That couldn't be sent on. Try again."));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={!!m}
      onClose={onClose}
      title="Send to"
      size="md"
      footer={
        <Button variant="primary" block disabled={!picked.length} loading={busy} onClick={() => void send()}>
          {picked.length > 1 ? `Send to ${picked.length}` : "Send"}
        </Button>
      }
    >
      <PickChats b={b} picked={picked} onPick={pick} without={m?.room_id} lead={shown && <p className="ui-small line-clamp-2">{saidWords({ body: shown.body, what: whatOf(shown) })}</p>} />
    </Dialog>
  );
}
