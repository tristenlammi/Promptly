import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, KeyRound } from "lucide-react";
import { useState } from "react";

import { homeApi, type Home } from "@/api/home";
import { Skeleton } from "@/components/shared/Skeleton";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { HOMES_KEY } from "./live";
import { PinPad } from "./PinPad";

/**
 * The home's PIN: off until someone who looks after the home sets one. Then
 * it's asked for before anything is unlocked or opened. Changing it or
 * turning it off takes the PIN itself or, when it's forgotten, that person's
 * own password or two-step code. It's typed here and sent, and kept nowhere.
 */

type Way = { current?: string; proof?: string };
type Step = "rest" | "who" | "forgot" | "new" | "again";

export function PinPanel({ home }: { home: Home }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["home", "pin", home.id], queryFn: () => homeApi.pin(home.id) });
  const [step, setStep] = useState<Step>("rest");
  const [off, setOff] = useState(false); // turning it off, not changing it
  const [way, setWay] = useState<Way>({});
  const [fresh, setFresh] = useState("");
  const [sure, setSure] = useState(false);
  const [proof, setProof] = useState("");
  const [wrong, setWrong] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!data) return <Skeleton className="h-40 rounded-2xl" />;

  const start = (to: Step, turnOff = false) => {
    setStep(to);
    setOff(turnOff);
    setWay({});
    setFresh("");
    setProof("");
    setWrong(null);
    setSure(false);
  };
  const done = (words: string) => {
    start("rest");
    toast.success(words);
    void qc.invalidateQueries({ queryKey: ["home", "pin", home.id] });
    void qc.invalidateQueries({ queryKey: HOMES_KEY });
  };
  const turnOff = async (by: Way) => {
    await homeApi.pinOff(home.id, by);
    done("The PIN is off");
  };
  const shown = async (by: Way) => {
    if (off) return turnOff(by);
    setWay(by);
    setStep("new");
  };

  if (step === "who") {
    return (
      <>
        <PinPad key="who" label="Type the PIN you have now" verb={off ? "Turn it off" : "Next"} onPin={(current) => shown({ current })} onCancel={() => start("rest")} />
        {data.forgot && <button type="button" className="hm-link self-center" onClick={() => setStep("forgot")}>Forgotten it?</button>}
      </>
    );
  }
  if (step === "forgot") {
    const code = data.forgot === "code";
    return (
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!proof.trim() || busy) return;
          setBusy(true);
          setWrong(null);
          void shown({ proof: proof.trim() })
            .catch((err) => setWrong(apiErrorMessage(err, "That didn't work. Try again.")))
            .finally(() => setBusy(false));
        }}
      >
        <label className="block text-[15px]"><span className="mb-2 block">{code ? "Type the code from your two-step app instead." : "Type your own Promptly password instead."}</span>
          <input data-autofocus className="hm-field" type={code ? "text" : "password"} inputMode={code ? "numeric" : undefined} autoComplete={code ? "one-time-code" : "current-password"} value={proof} onChange={(e) => setProof(e.target.value)} />
        </label>
        {wrong && <p role="alert" className="text-[13px] text-[var(--danger)]">{wrong}</p>}
        <div className="flex gap-2">
          <button type="button" className="hm-btn hm-grow" onClick={() => start("rest")}>Cancel</button>
          <button type="submit" className="hm-btn go hm-grow" disabled={!proof.trim() || busy}>{off ? "Turn the PIN off" : "Next"}</button>
        </div>
      </form>
    );
  }
  if (step === "new") {
    return (
      <>
        {wrong && <p role="alert" className="text-center text-[15px] text-[var(--danger)]">{wrong}</p>}
        <PinPad key="new" label="Choose a PIN, 4 to 8 numbers" verb="Next" onPin={async (p) => { setFresh(p); setWrong(null); setStep("again"); }} onCancel={() => start("rest")} />
      </>
    );
  }
  if (step === "again") {
    return (
      <PinPad
        key="again"
        label="Type it once more"
        verb={data.set ? "Change it" : "Turn it on"}
        onPin={async (p) => {
          if (p !== fresh) {
            setWrong("Those weren't the same. Choose it again.");
            setStep("new");
            return;
          }
          try {
            await homeApi.setPin(home.id, { pin: p, ...way });
          } catch (e) {
            // What it was changed with was wrong (it's checked here, at the end): start from there.
            const said = apiErrorMessage(e, "That didn't work. Try again.");
            if (way.proof === undefined && way.current === undefined) throw e;
            const back = way.proof !== undefined ? "forgot" : "who";
            start(back);
            setWrong(said);
            toast.error(said);
            return;
          }
          done(data.set ? "The PIN has changed" : "The PIN is on");
        }}
        onCancel={() => start("rest")}
      />
    );
  }
  return (
    <>
      <div className="hm-door"><span className="hm-bolt"><KeyRound width={50} height={50} aria-hidden /></span></div>
      {data.set ? (
        <>
          <p className="flex items-center justify-center gap-2 text-[15px] font-medium"><Check className="h-[18px] w-[18px] text-[var(--success)]" aria-hidden />The PIN is on</p>
          <Facts />
          {sure ? (
            <div className="hm-ask" role="alertdialog" aria-label="Turn the PIN off?">
              <p><b className="font-semibold">Turn the PIN off?</b> Holding the button is then enough to unlock or open. Automations that unlock or open something stop doing it.</p>
              <div className="two">
                <button type="button" className="hm-btn" onClick={() => setSure(false)}>Keep it</button>
                <button type="button" className="hm-btn bad" onClick={() => start("who", true)}>Turn it off</button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2">
              <button type="button" className="hm-btn hm-grow" onClick={() => start("who")}>Change it</button>
              <button type="button" className="hm-btn hm-grow" onClick={() => setSure(true)}>Turn it off</button>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="text-[15px]">Unlocking and opening already take a held button. With a PIN, they always ask for it too, for everyone in the home.</p>
          <Facts />
          <button type="button" className="hm-btn go wide" onClick={() => start("new")}>Set a PIN</button>
        </>
      )}
    </>
  );
}

function Facts() {
  return (
    <ul className="hm-muted flex list-disc flex-col gap-1.5 pl-5 text-[14px]">
      <li>Locks, garage doors, gates and entrance doors, and scenes that open them.</li>
      <li>Locking and closing never ask.</li>
      <li>Nothing unlocks or opens by voice. An automation can do it from its button, at a time or from a device, once it has been allowed with the PIN; starting one by voice is a separate switch on it, and takes the PIN again.</li>
    </ul>
  );
}
