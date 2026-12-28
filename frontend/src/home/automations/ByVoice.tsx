import { useState } from "react";

import type { Home } from "@/api/home";
import { homeAutomationsApi, type HomeAutomation } from "@/api/homeAutomations";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { useDo } from "../act";
import { Row, Toggle } from "../controls/parts";
import { listed } from "./steps";

/**
 * "Can be started by voice", for an automation that unlocks or opens
 * something: off until someone turns it on here, reads what that makes
 * possible, and types the home's PIN once more. The server keeps it apart
 * from everything else about the automation, and turns it off again when the
 * steps, the name or the phrases change.
 */
export function ByVoice({ home, a, unsaved, onSaved }: { home: Home; a: HomeAutomation; /** It was changed and not saved: what would be allowed isn't settled yet. */ unsaved?: boolean; onSaved: (now: HomeAutomation) => void }) {
  const { careful } = useDo();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!a.opens) return null;
  const off = async () => {
    setBusy(true);
    await homeAutomationsApi.setVoice(home.id, a.id, { on: false }).then(onSaved, (e) => toast.error(apiErrorMessage(e, "Couldn't change that. Try again.")));
    setBusy(false);
  };
  const does = listed(a.opening) || "unlocks or opens something";
  return (
    <div className="hm-list">
      <Row name="Can be started by voice" note={a.voice ? "Saying it, or asking the assistant, runs it" : unsaved ? "Save your changes first" : "Off: it runs from its button only"}>
        <Toggle on={a.voice} label="Can be started by voice" disabled={!a.can_edit || busy || (unsaved && !a.voice)} onFlip={() => (a.voice ? void off() : setAsking(!asking))} />
      </Row>
      {asking && !a.voice && (
        <div className="hm-ask m-2.5 !mt-0" role="alertdialog" aria-label={`Let ${a.name} be started by voice?`}>
          <p>
            <b className="font-semibold">Let this be started by voice?</b> It {does}. Anyone in this home will be able to do that by saying {a.phrases.length > 0 ? listed(a.phrases.map((p) => `“${p}”`), "or") : `“run ${a.name}”`} to their unlocked phone, or by asking for it in a chat. No PIN is asked then.
          </p>
          <div className="two">
            <button type="button" className="hm-btn" onClick={() => setAsking(false)}>Leave it off</button>
            <button
              type="button"
              className="hm-btn go"
              onClick={() => {
                setAsking(false);
                careful({ title: a.name, say: "", verb: "Allow by voice", hold: "", sure: true, run: async (pin) => onSaved(await homeAutomationsApi.setVoice(home.id, a.id, { on: true, confirm: true, pin })) });
              }}
            >
              Allow it
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
