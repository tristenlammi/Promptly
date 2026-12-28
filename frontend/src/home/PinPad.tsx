import { Delete } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

/**
 * The home's PIN, typed on keys of our own (or on the keyboard). Not a text
 * box: nothing offers to fill it in or save it, and it is gone as soon as it
 * has been sent.
 */

const LEAST = 4;
const MOST = 8;

export function PinPad({ label, verb, onPin, onCancel, cancel = "Cancel" }: { label: string; verb: string; /** Throws when it isn't right: the words are shown and the pad starts over. */ onPin: (pin: string) => Promise<unknown>; onCancel?: () => void; cancel?: string }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    box.current?.focus({ preventScroll: true });
    return () => {
      here.current = false;
    };
  }, []);

  const add = (n: string) => {
    if (busy) return;
    setWrong(null);
    setTyped((t) => (t.length < MOST ? t + n : t));
    navigator.vibrate?.(5);
  };
  const back = () => !busy && setTyped((t) => t.slice(0, -1));
  const send = async () => {
    if (busy || typed.length < LEAST) return;
    const pin = typed;
    setBusy(true);
    setWrong(null);
    try {
      await onPin(pin);
    } catch (e) {
      if (!here.current) return;
      setWrong(apiErrorMessage(e, "That didn't work. Try again."));
      box.current?.classList.add("hm-shake");
      window.setTimeout(() => box.current?.classList.remove("hm-shake"), 400);
    }
    if (here.current) {
      setTyped("");
      setBusy(false);
      box.current?.focus({ preventScroll: true });
    }
  };

  return (
    <div
      ref={box}
      role="group"
      aria-label={label}
      tabIndex={-1}
      className="hm-pin"
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (/^[0-9]$/.test(e.key)) add(e.key);
        else if (e.key === "Backspace") back();
        else if (e.key === "Enter" && !(e.target as HTMLElement).closest("button")) void send();
        else return;
        e.preventDefault();
      }}
    >
      <p className="text-center text-[15px] font-medium">{label}</p>
      <div className="dots" aria-hidden>
        {Array.from({ length: Math.max(LEAST, typed.length) }, (_, i) => <i key={i} className={cn(i < typed.length && "in")} />)}
      </div>
      <p role="status" className={cn("min-h-5 text-center text-[13px]", wrong ? "text-[var(--danger)]" : "sr-only")}>{wrong ?? (typed ? `${typed.length} numbers typed` : "")}</p>
      <div className="hm-keys">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((n) => <button key={n} type="button" className="hm-key" disabled={busy} onClick={() => add(n)}>{n}</button>)}
        <span />
        <button type="button" className="hm-key" disabled={busy} onClick={() => add("0")}>0</button>
        <button type="button" className="hm-key plain" aria-label="Take the last number back" disabled={busy || typed === ""} onClick={back}><Delete className="h-5 w-5" aria-hidden /></button>
      </div>
      <div className="flex w-full gap-2 pt-1">
        {onCancel && <button type="button" className="hm-btn hm-grow" onClick={onCancel}>{cancel}</button>}
        <button type="button" className="hm-btn go hm-grow" disabled={busy || typed.length < LEAST} onClick={() => void send()}>{busy ? "One moment…" : verb}</button>
      </div>
    </div>
  );
}
