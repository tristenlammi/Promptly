import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { homeApi, type Home } from "@/api/home";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { ConnectForm } from "./ConnectForm";
import { Row } from "./controls/parts";
import { connectionKey, OpenHomeAssistant, useConnection } from "./homeAssistant";
import { HOMES_KEY } from "./live";
import { ASK_OWNER } from "./roles";
import { reachOf } from "./state";

/** The home's Home Assistant: whether it's connected and why not, another address or token, and letting go of it. */
export function ConnectionPanel({ home, onGone }: { home: Home; /** Disconnected: the page takes over from here. */ onGone: () => void }) {
  const qc = useQueryClient();
  const box = home.boxes[0];
  const { data } = useConnection(home);
  const [step, setStep] = useState<"rest" | "change" | "leave">("rest");
  const again = () => qc.invalidateQueries({ queryKey: HOMES_KEY });
  const leave = useMutation({
    mutationFn: () => homeApi.disconnect(home.id, box.id),
    onSuccess: async () => {
      await again();
      onGone();
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't disconnect it. Try again.")),
  });
  if (!box) return <p className="hm-muted">This home isn't connected to a Home Assistant.</p>;
  const reach = reachOf(home);
  if (step === "change") {
    return (
      <>
        <p className="hm-muted -mt-2">Your page, people and automations stay. Automations that unlock or open something ask for the PIN again before they do.</p>
        <ConnectForm
          address={data?.address}
          verb="Save"
          onCancel={() => setStep("rest")}
          onSend={async (body) => {
            await homeApi.changeConnection(home.id, box.id, body);
            void qc.invalidateQueries({ queryKey: connectionKey(home) });
            await again();
            toast.success("Connected");
            setStep("rest");
          }}
        />
      </>
    );
  }
  return (
    <>
      <div className="hm-list">
        <Row
          name={reach === "well" ? "Connected" : reach === "starting" ? "Connecting" : "Not connected"}
          note={data?.address}
          lead={<span className={cn("ml-1 h-2.5 w-2.5 shrink-0 rounded-full", reach === "well" ? "bg-[var(--success)]" : reach === "away" ? "bg-[var(--warning)]" : "bg-[var(--border-strong,var(--border))]")} aria-hidden />}
        />
      </div>
      {box.trouble && <p role="status" className="text-[15px]">{box.trouble}{box.waits ? "" : " Promptly keeps trying by itself."}</p>}
      <p className="hm-muted">Promptly reads what's in it and switches what somebody asks for. It changes nothing else there.</p>
      {!home.can_manage ? (
        <p className="hm-muted text-[13px]">{ASK_OWNER}</p>
      ) : step === "leave" ? (
        <div className="hm-ask" role="alertdialog" aria-label="Disconnect Home Assistant?">
          <p><b className="font-semibold">Disconnect Home Assistant?</b> Its devices leave this page, and automations that use them stop. People, the PIN, your page and the automations themselves are kept for when you connect again. Nothing changes in Home Assistant; delete Promptly's token there too.</p>
          <div className="two">
            <button type="button" className="hm-btn" onClick={() => setStep("rest")}>Cancel</button>
            <button type="button" className="hm-btn bad" disabled={leave.isPending} onClick={() => leave.mutate()}>Disconnect</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <OpenHomeAssistant home={home} className="hm-btn wide" />
          <button type="button" className="hm-btn wide" onClick={() => setStep("change")}>Change the address or token</button>
          <button type="button" className="hm-link self-center !text-[var(--danger)]" onClick={() => setStep("leave")}>Disconnect</button>
        </div>
      )}
    </>
  );
}
