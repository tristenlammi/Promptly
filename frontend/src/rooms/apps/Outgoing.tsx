/** How far a message of yours got at the other app, under it. What surely
 *  didn't go can go again; what may have arrived never does by itself. */
import { AlertCircle, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";

import { outOf, roomAppsApi } from "@/api/roomApps";
import type { Message } from "@/api/rooms";
import { confirm } from "@/components/shared/ConfirmDialog";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { deleteMessage } from "../actions";
import { useRoomsStore } from "../store";

const LATE_MS = 2500;

export function Outgoing({ m, app }: { m: Message; app: string }) {
  const out = outOf(m)!;
  const [busy, setBusy] = useState(false);
  const [late, setLate] = useState(() => Date.now() - Date.parse(m.created_at) > LATE_MS);
  useEffect(() => {
    if (out.state !== "sending" || late) return;
    const t = window.setTimeout(() => setLate(true), LATE_MS);
    return () => window.clearTimeout(t);
  }, [out.state, late]);

  if (out.state === "sending") return late ? <span className="rm-m-small" role="status">Sending…</span> : null;
  if (out.state === "sent") {
    return out.note ? (
      <span className="rm-m-small" role="status">
        <AlertCircle aria-hidden />
        <span>{out.note}</span>
      </span>
    ) : null;
  }
  const unsure = out.state === "unsure";
  const again = async () => {
    if (unsure && !(await confirm({ title: "Send it again?", message: `It may have reached ${app} the first time. Then they get it twice.`, confirmLabel: "Send again" }))) return;
    setBusy(true);
    try {
      useRoomsStore.getState().upsertMessage(await roomAppsApi.again(m.id));
    } catch (err) {
      toast.error(apiErrorMessage(err, "That couldn't be sent just now."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="rm-m-small" role="status">
      <AlertCircle aria-hidden />
      <span>{unsure ? `This may not have reached ${app}.` : `This didn't go. ${out.why ?? ""}`.trim()}</span>
      <button type="button" data-no-press className="ui-reach" disabled={busy} onClick={() => void again()}>
        <RotateCw aria-hidden /> {unsure ? "Send again" : "Try again"}
      </button>
      {!unsure && (
        <button type="button" data-no-press className="ui-reach" disabled={busy} onClick={() => deleteMessage(m, true)}>
          Remove
        </button>
      )}
    </span>
  );
}
