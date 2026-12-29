import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router-dom";

import { crossApi, GRANTABLE, type ShareTarget } from "@/api/crossapp";
import { roomsApi } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { TextArea } from "@/components/shared/Field";
import { SkeletonAvatarRows } from "@/components/shared/Skeleton";
import { ToggleRow } from "@/components/shared/Toggle";
import { BOOTSTRAP_KEY } from "@/rooms/cache";
import { PickChats, roomsOf, type Pick } from "@/rooms/components/PickChats";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

/**
 * "Send to…": share a file, folder, photo, album, task, recipe, trip, form, note or Porch post into
 * a chat or to a person (their chat is made if there's none). It posts a card
 * in Rooms with an optional message. Sending never gives anyone access on its
 * own: for things that can be shared (Drive files and folders, photos, albums)
 * the owner can switch on "They can open it too".
 */

/** Where the thing lives, for the "who can open it" line. */
const HOME: Partial<Record<ShareTarget["kind"], string>> = { task: "Tasks", recipe: "Recipes", trip: "Trip Planner" };
/** Who can open it, said for kinds that are shared on their own (a note). */
const WHO: Partial<Record<ShareTarget["kind"], string>> = {
  form: "Everyone who can answer the form sees it with a Fill in button. It doesn't let anyone change the form or see its answers.",
  note: "Only people this note is shared with can open it. Others see that a note was shared.",
  porch_post: "Only people who can see this post in Porch can open it. Anyone else sees “This post isn't shared with you”.",
};

export function SendToSheet({
  open,
  onClose,
  target,
  canGrant = true,
}: {
  open: boolean;
  onClose: () => void;
  target: ShareTarget | null;
  /** False when the person isn't the owner (they can still send the card). */
  canGrant?: boolean;
}) {
  if (!target) return null;
  return <SendTo key={`${target.kind}:${target.id}`} open={open} onClose={onClose} target={target} canGrant={canGrant} />;
}

function SendTo({ open, onClose, target, canGrant }: { open: boolean; onClose: () => void; target: ShareTarget; canGrant: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [picked, setPicked] = useState<Pick | null>(null);
  const [note, setNote] = useState("");
  const [grant, setGrant] = useState(false);
  const [busy, setBusy] = useState(false);

  const boot = useQuery({ queryKey: BOOTSTRAP_KEY, queryFn: roomsApi.bootstrap, staleTime: 30_000, enabled: open });
  const grantable = GRANTABLE.includes(target.kind) && canGrant;
  const home = HOME[target.kind];

  const send = async () => {
    if (!picked || busy) return;
    setBusy(true);
    try {
      const [room] = await roomsOf([picked]);
      const out = await crossApi.share({ room_id: room, kind: target.kind, id: target.id, file_id: target.file_id, note: note.trim(), grant: grantable && grant });
      void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      const left = out.granted?.skipped ?? 0;
      const extra = left > 0 ? ` ${left === 1 ? "1 person can't" : `${left} people can't`} open it: a file can be shared with at most 10 people.` : "";
      toast.success(`Sent to ${picked.title}.${extra}`, { action: { label: "Open", onClick: () => navigate(`/rooms/r/${room}`) } });
      setPicked(null);
      setNote("");
      setGrant(false);
      onClose();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't send that. Try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Send to"
      description={`“${target.title}”`}
      size="md"
      footer={
        <Button variant="primary" block disabled={!picked} loading={busy} onClick={() => void send()}>
          Send
        </Button>
      }
    >
      {boot.data ? (
        <PickChats b={boot.data} picked={picked ? [picked] : []} onPick={(p) => setPicked((was) => (was?.id === p.id && was.kind === p.kind ? null : p))} />
      ) : boot.isError ? (
        <p className="ui-small py-4">Couldn't load your chats. Close this and try again.</p>
      ) : (
        <SkeletonAvatarRows count={4} className="-mx-3" />
      )}
      <TextArea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={2000} placeholder="Add a message" aria-label="Message" className="mt-3" />
      {grantable ? (
        <ToggleRow className="-mx-3 mt-1" checked={grant} onChange={setGrant} title="They can open it too" detail="Off, only people who already have access can open it." />
      ) : (
        <p className="ui-small mt-3">{WHO[target.kind] ?? (home ? `Only people you've shared your ${home} with can open it. Others see that it was shared.` : "Only people who already have access can open it. Others see that it was shared.")}</p>
      )}
    </Dialog>
  );
}
