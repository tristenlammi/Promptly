// The bar at the bottom that answers: what was copied, a ring that shows when it will be gone, and
// the next thing you need.
import { Check, CircleAlert, ClipboardX } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { ClipState } from "../core/clip";
import { type Offer, useModals } from "./kit";
import { Ring, useSecond } from "./parts";

export type Say = { id: number; text: string; kind: "ok" | "err"; offer?: Offer };

function ClipRing({ from, until }: { from: number; until: number }) {
  const second = useSecond();
  const left = Math.max(0, until / 1000 - second);
  return <Ring left={left / ((until - from) / 1000)} label={`Cleared in ${Math.ceil(left)} seconds`} />;
}

export function Pill({ say, clip, offer, onClear, onDone, above }: { say: Say | null; clip: ClipState | null; offer?: Offer; onClear: () => void; onDone: () => void; /** Room for a bar at the bottom of the window. */ above: boolean }) {
  const covered = useModals();
  const phone = typeof matchMedia !== "undefined" && matchMedia("(max-width: 768px)").matches;
  // On a phone it moves to the top while a sheet is open, over its title. What was said about the
  // screen behind has been read by then.
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (covered && phone) done.current();
  }, [covered, phone]);
  let icon: ReactNode = null;
  let text = "";
  let button: Offer | undefined;
  let key = "";
  if (say) {
    key = `s${say.id}`;
    text = say.text;
    button = say.offer;
    icon = say.kind === "err" ? <CircleAlert className="h-[19px] w-[19px] shrink-0" /> : <Check className="h-[19px] w-[19px] shrink-0" />;
  } else if (clip?.step === "held") {
    key = `c${clip.at}`;
    text = `${clip.what} copied`;
    button = offer;
    icon = clip.until ? <ClipRing key={clip.at} from={clip.at} until={clip.until} /> : <Check className="h-[19px] w-[19px] shrink-0" />;
  } else if (clip?.step === "cleared") {
    key = "gone";
    text = "Clipboard cleared";
    icon = <Check className="h-[19px] w-[19px] shrink-0" />;
  } else if (clip?.step === "stuck") {
    key = "stuck";
    text = "What you copied is still on the clipboard";
    icon = <ClipboardX className="h-[19px] w-[19px] shrink-0" />;
    button = { label: "Clear it now", run: onClear };
  }
  // It stays a moment to leave.
  const [last, setLast] = useState<{ icon: ReactNode; text: string; button?: Offer } | null>(null);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (text) {
      setLast({ icon, text, button });
      setLeaving(false);
      return;
    }
    if (!last) return;
    setLeaving(true);
    const t = setTimeout(() => setLast(null), 200);
    return () => clearTimeout(t);
    // Drawn again only when it's something else that's said.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const shown = text ? { icon, text, button } : last;
  // Once it's been read only the ring stays: it mustn't lie over what they're doing for a minute.
  const [small, setSmall] = useState(false);
  useEffect(() => {
    setSmall(false);
    if (!key.startsWith("c")) return;
    const t = setTimeout(() => setSmall(true), 7000);
    return () => clearTimeout(t);
  }, [key]);
  return createPortal(
    <div className="pw-pillbox" data-top={(covered && phone) || undefined} data-above={above || undefined}>
      <div role="status" aria-live="polite" className="flex min-w-0 max-w-full justify-center">
        {shown && small && text ? (
          <button type="button" className="pw-pill" data-small="" data-testid="pill" aria-label={shown.text} onClick={() => setSmall(false)}>{shown.icon}</button>
        ) : shown && (
          <div className="pw-pill" data-out={(!text && leaving) || undefined} data-alone={!shown.button || undefined} data-testid="pill">
            {shown.icon}
            <span className="pw-pill-words"><span key={key}>{shown.text}</span></span>
            {shown.button && (
              <button
                type="button"
                onClick={() => {
                  const run = shown.button!.run;
                  if (say) onDone();
                  run();
                }}
              >
                {shown.button.label}
              </button>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
