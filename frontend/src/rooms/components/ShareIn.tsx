/**
 * "Share → P Rooms" from another app on the phone: choose the chat. It opens
 * with the photos, files and words waiting in the box; nothing is sent until
 * you press Send there.
 */
import { FileText, Image as ImageIcon, MapPin } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";

import type { Bootstrap } from "@/api/rooms";
import { Dialog } from "@/components/shared/Dialog";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { aimIncomingShare, dropIncomingShare, type IncomingShare } from "../incomingShare";
import { PickChats, roomsOf, type Pick } from "./PickChats";

function whatItIs(s: IncomingShare): string {
  const n = s.files.length;
  if (!n) return s.place?.name ?? "";
  const seen = s.files.filter((f) => /^(image|video)\//.test(f.type)).length;
  if (seen === n) return n === 1 ? "A photo or video" : `${n} photos and videos`;
  return n === 1 ? s.files[0].name : `${n} files`;
}

export function ShareIn({ share, b }: { share: IncomingShare; b: Bootstrap }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const what = whatItIs(share);
  const Icon = share.files.length ? (what === share.files[0]?.name ? FileText : ImageIcon) : share.place ? MapPin : FileText;
  const go = async (p: Pick) => {
    if (busy) return;
    setBusy(true);
    try {
      const [id] = await roomsOf([p]);
      aimIncomingShare(id);
      navigate(`/rooms/r/${id}`);
    } catch (err) {
      toast.error(apiErrorMessage(err, "That chat couldn't be opened. Try again."));
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={dropIncomingShare} title="Send it to…" size="md">
      <PickChats
        b={b}
        picked={[]}
        onPick={(p) => void go(p)}
        lead={
          <p className="ui-small flex items-center gap-2">
            <Icon className="h-4 w-4 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">
              {what && <b className="font-medium text-[var(--text)]">{what}</b>}
              {share.text ? (what ? ", and your words" : share.text.slice(0, 80)) : ""}
            </span>
          </p>
        }
      />
      <p className="ui-small pt-3">It waits in the chat's box. Nothing goes until you press Send.</p>
    </Dialog>
  );
}
