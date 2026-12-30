import { ArrowLeft, KeyRound, Lock, LockOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, IconButton } from "@/components/ui";
import { cn } from "@/lib/cn";
import "./booking.css";

/** What the shell says of the page below (`window::state`). */
export interface Strip {
  host: string;
  safe: boolean;
  title: string;
  loading: boolean;
  back: boolean;
  /** What the person is asked to do there. */
  why: string | null;
  /** They have it: Promptly waits. Otherwise they look on, and it works. */
  held: boolean;
  /** It waits for Passwords to be unlocked. */
  vault: boolean;
  /** Only when there is more than one. */
  tabs: { id: number; title: string; front: boolean }[];
}

declare global {
  interface Window {
    __PP_BOOKING__?: { ask(op: string, args?: object): Promise<unknown> };
  }
}

const ask = (op: string, args?: object) => void window.__PP_BOOKING__?.ask(op, args).catch(() => {});

/** The app's look as the person has it, also when they change it while this is open. */
function useLook() {
  useEffect(() => {
    const again = (e: StorageEvent) => {
      if (e.key === "pp.theme" || e.key === "pp.look") location.reload();
    };
    window.addEventListener("storage", again);
    return () => window.removeEventListener("storage", again);
  }, []);
}

export function BookingStrip() {
  const [now, setNow] = useState<Strip | null>(null);
  useLook();
  useEffect(() => {
    const heard = (e: Event) => setNow((e as CustomEvent<Strip>).detail);
    window.addEventListener("pp-shell:booking", heard);
    window.__PP_BOOKING__?.ask("state").then((s) => setNow((had) => had ?? (s as Strip)), () => {});
    return () => window.removeEventListener("pp-shell:booking", heard);
  }, []);

  const Safe = now?.safe ? Lock : LockOpen;
  const held = !!now?.held;
  const says = now?.why || (held ? "It's yours now. Promptly waits" : "Promptly is booking this for you");
  return (
      <header
        className="booking-strip"
        onPointerDown={(e) => {
          if (e.button === 0 && !(e.target as HTMLElement).closest("button")) ask(e.detail > 1 ? "grow" : "drag");
        }}
      >
        <IconButton label="Back" icon={<ArrowLeft />} noTooltip disabled={!held || !now?.back} onClick={() => ask("back")} />
        <div className="about">
          <p key={says} className="says" role="status" title={says}>
            {says}
          </p>
          <p className="where">
            {now?.host ? (
              <>
                <Safe aria-label={now.safe ? "Secure connection" : "Not a secure connection"} />
                <span>{now.host}</span>
              </>
            ) : (
              "Nothing is open yet"
            )}
          </p>
        </div>
        {now?.tabs.length ? (
          <div className="pages" role="group" aria-label="Pages">
            {now.tabs.map((t) => (
              <button key={t.id} type="button" aria-pressed={t.front} title={t.title} disabled={!held} className={cn("focus-ring", t.front && "on")} onClick={() => ask("tab", { id: t.id })}>
                {t.title || "New page"}
              </button>
            ))}
          </div>
        ) : null}
        <div className="does">
          {now?.vault ? (
            <Button variant="ghost" icon={<KeyRound />} onClick={() => ask("vault")}>
              Open Passwords
            </Button>
          ) : null}
          <Button variant="ghost" title="Put this window away. Promptly goes on" onClick={() => ask("hide")}>
            Hide
          </Button>
          {held ? (
            // What they were asked to do is done, and the window goes. Taken over by themselves, it stays.
            <Button variant="primary" title="Promptly goes on from here" onClick={() => ask(now?.why ? "done" : "go")}>
              Done
            </Button>
          ) : (
            <Button variant="ghost" title="Promptly waits until you say Done. A click on the page does the same" onClick={() => ask("take")}>
              Take over
            </Button>
          )}
        </div>
        <span className={cn("load", now?.loading && "on")} aria-hidden />
      </header>
  );
}
