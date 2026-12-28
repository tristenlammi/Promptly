import { DoorOpen, LockOpen } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { HomeEntity } from "@/api/home";
import { Sheet } from "@/components/shared/Sheet";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { isBlindDoor } from "./kinds";
import { PinPad } from "./PinPad";

/**
 * Before anything is unlocked or opened: hold until it fills. A plain tap
 * (or the keyboard) asks in words instead. In a home with a PIN, either one
 * leads to the PIN. The server insists on both; this is only how it feels.
 */

export const HOLD_MS = 900;
/** Let go sooner than this and it was a tap. */
const TAP_MS = 260;

export interface CarefulAsk {
  title: string;
  /** What it means, in a sentence. */
  say: string;
  /** "Unlock", "Open": the button that does it. */
  verb: string;
  hold: string;
  /** Allowed with the PIN already, when it was made (an automation): only "are you sure?". */
  allowed?: boolean;
  /** Someone is already sure (they pressed Save): straight to the PIN. */
  sure?: boolean;
  /** Throws if it didn't work. ``pin`` in a home with one. */
  run: (pin?: string) => Promise<unknown>;
}

export function carefulWords(e: HomeEntity): Pick<CarefulAsk, "title" | "say" | "verb" | "hold"> {
  if (isBlindDoor(e)) return { title: e.name, say: "It starts, whichever way it goes. Check nothing is in the way.", verb: "Open or close", hold: "Hold to open or close" };
  return e.domain === "lock"
    ? { title: e.name, say: "Anyone outside can walk in.", verb: "Unlock", hold: "Hold to unlock" }
    : { title: e.name, say: "Check nothing is in the way.", verb: "Open", hold: "Hold to open" };
}

export function Careful({ ask, pin: locked, disabled, icon, onDone }: { ask: CarefulAsk; /** The home has a PIN. */ pin: boolean; disabled?: boolean; icon?: ReactNode; onDone?: () => void }) {
  const pin = locked && !ask.allowed;
  const [step, setStep] = useState<"hold" | "ask" | "pin">(ask.sure ? "pin" : "hold");
  const [holding, setHolding] = useState(false);
  const [busy, setBusy] = useState(false);
  const since = useRef(0);
  const timer = useRef(0);
  const ate = useRef(false);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const done = () => {
    setStep("hold");
    onDone?.();
  };
  const go = async () => {
    if (pin) return setStep("pin");
    setBusy(true);
    try {
      await ask.run();
      done();
    } catch (e) {
      // Someone set a PIN a moment ago: ask for it.
      if ((e as { response?: { status?: number } }).response?.status === 428) setStep("pin");
      else {
        toast.error(apiErrorMessage(e, "That didn't work. Try again."));
        setStep("hold");
      }
    } finally {
      setBusy(false);
    }
  };
  const letGo = (hint: boolean) => {
    window.clearTimeout(timer.current);
    if (!since.current) return;
    const held = performance.now() - since.current;
    since.current = 0;
    setHolding(false);
    if (hint && held > TAP_MS) {
      ate.current = true;
      toast.info("Keep holding until it fills.");
    }
  };

  if (step === "pin") {
    return <PinPad label={ask.sure ? "Type the home's PIN" : `Type the home's PIN to ${ask.verb.charAt(0).toLowerCase()}${ask.verb.slice(1)}`} verb={ask.verb} onPin={async (p) => { await ask.run(p); done(); }} onCancel={() => (ask.sure ? onDone?.() : setStep("hold"))} />;
  }
  if (step === "ask") {
    return (
      <div className="hm-ask" role="alertdialog" aria-label={`${ask.verb}?`}>
        <p><b className="font-semibold">{ask.verb} {ask.title}?</b> {ask.say}</p>
        <div className="two">
          <button type="button" className="hm-btn" onClick={() => setStep("hold")}>Cancel</button>
          <button type="button" className="hm-btn go" disabled={busy} onClick={() => void go()}>{ask.verb}</button>
        </div>
      </div>
    );
  }
  return (
    <button
      type="button"
      className={cn("hm-hold", holding && "holding")}
      disabled={disabled || busy}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        ate.current = false;
        since.current = performance.now();
        setHolding(true);
        timer.current = window.setTimeout(() => {
          since.current = 0;
          ate.current = true;
          setHolding(false);
          navigator.vibrate?.(20);
          void go();
        }, HOLD_MS);
      }}
      onPointerUp={() => letGo(true)}
      onPointerLeave={() => letGo(false)}
      onPointerCancel={() => letGo(false)}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        if (ate.current) {
          ate.current = false;
          return;
        }
        if (pin) setStep("pin");
        else setStep("ask");
      }}
    >
      {icon ?? (ask.verb === "Unlock" ? <LockOpen className="h-[18px] w-[18px]" aria-hidden /> : <DoorOpen className="h-[18px] w-[18px]" aria-hidden />)}
      <span>{ask.hold}</span>
    </button>
  );
}

/** The same, for something that has no sheet of its own (a scene in the row). */
export function CarefulSheet({ ask, pin, onClose }: { ask: CarefulAsk | null; pin: boolean; onClose: () => void }) {
  return (
    <Sheet open={ask !== null} onClose={onClose} title={ask?.title} size="sm">
      {ask && (
        <div className="hm hm-stack pb-2">
          <p className="text-[15px]">{ask.say}</p>
          <Careful ask={ask} pin={pin} onDone={onClose} icon={<span />} />
        </div>
      )}
    </Sheet>
  );
}
