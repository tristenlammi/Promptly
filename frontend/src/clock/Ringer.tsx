/**
 * Rings the timers that were started in this browser, on whatever page of
 * Promptly is open. On every page (``App.tsx``), and does nothing at all
 * until one is running. The person's phones ring as well, so a closed laptop
 * never means burnt bread.
 */
import { BellRing } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/shared/Button";

import "./clock.css";
import { useClockLive } from "./live";
import { ring, softly } from "./sound";
import { theAppBuzzes } from "./softly";
import { addTime, isOver, MINUTE, SOFT_FOR, stopTimer, sync, tidy, unsent, useClock, type Timer } from "./store";
import { short } from "./words";

/** It rings this long; after that the list just says "Done". */
const RINGS_FOR = 5 * MINUTE;

export default function Ringer() {
  const timers = useClock((s) => s.timers);
  const here = timers.filter((t) => t.here && t.left === null);
  const [, look] = useState(0);
  const now = Date.now();
  const ringing = here.filter((t) => !t.soft && isOver(t, now) && now - t.ends < RINGS_FOR);
  const next = Math.min(...here.map((t) => (t.ends > now ? t.ends : t.ends + (t.soft ? SOFT_FOR : RINGS_FOR))).filter((at) => at > now));
  useClockLive(here.length > 0);

  // A rest is over: said once, in one tab, unless this very phone's Clock says it.
  const over = here.filter((t) => t.soft && isOver(t, now));
  const last = over.at(-1);
  useEffect(() => {
    if (last && Date.now() - last.ends < SOFT_FOR && !theAppBuzzes(last) && firstToSay(last.id)) softly();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last?.id, last?.ends]);
  useEffect(() => {
    if (over.length) tidy();
  });

  // Left over from a time without a connection.
  useEffect(() => {
    if (unsent(useClock.getState())) void sync();
  }, []);

  // A worker wakes us: a hidden page's own timers run late.
  const waker = useRef<Worker | null>(null);
  useEffect(() => {
    const again = () => look((n) => n + 1);
    waker.current = new Worker(new URL("./wake.ts", import.meta.url), { type: "module" });
    waker.current.onmessage = again;
    // The computer was asleep: see at once.
    document.addEventListener("visibilitychange", again);
    return () => {
      waker.current?.terminate();
      document.removeEventListener("visibilitychange", again);
    };
  }, []);
  useEffect(() => waker.current?.postMessage(Number.isFinite(next) ? next : null), [next]);

  return ringing.length > 0 ? <Bar timers={ringing} /> : null;
}

const name = (t: Timer) => t.label || `Your ${short(t.total)} timer`;

function Bar({ timers }: { timers: Timer[] }) {
  const names = timers.map(name);
  const all = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

  useSound();
  useEffect(() => {
    const was = document.title;
    document.title = `Done: ${all}`;
    return () => {
      if (document.title === `Done: ${all}`) document.title = was;
    };
  }, [all]);

  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[100] flex justify-center px-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
      <div role="alert" className="clock-ring pointer-events-auto flex w-full max-w-[28rem] flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 pl-4 shadow-[var(--shadow-lg)]">
        <BellRing className="clock-bell h-6 w-6 shrink-0 text-[var(--accent)]" aria-hidden />
        <p className="min-w-0 flex-1 basis-32 leading-snug [overflow-wrap:anywhere]">
          <span className="line-clamp-2 text-[17px] font-semibold text-[var(--text)]">{all}</span>
          <span className="block text-[15px] text-[var(--text-muted)]">Done</span>
        </p>
        <div className="ml-auto flex gap-2">
          {timers.length === 1 && (
            <Button aria-label="One more minute" onClick={() => addTime(timers[0].id, MINUTE)}>
              +1 min
            </Button>
          )}
          <Button variant="primary" onClick={() => timers.forEach((t) => stopTimer(t.id))}>
            Stop
          </Button>
        </div>
      </div>
    </div>
  );
}

function firstToSay(id: string): boolean {
  try {
    if (localStorage.getItem(SAID) === id) return false;
    localStorage.setItem(SAID, id);
  } catch {
    /* storage blocked: say it anyway */
  }
  return true;
}
const SAID = "promptly.clock-said";

/** One tab of this browser makes the sound; the others only show the words. */
const CLAIM = "promptly.clock-ringing";
function useSound() {
  useEffect(() => {
    const me = Math.random().toString(36).slice(2);
    let stop: (() => void) | null = null;
    const claim = () => {
      try {
        const [who, when] = (localStorage.getItem(CLAIM) ?? "").split(" ");
        if (who && who !== me && Date.now() - +when < 2500) return;
        localStorage.setItem(CLAIM, `${me} ${Date.now()}`);
      } catch {
        /* storage blocked: ring anyway */
      }
      stop ??= ring();
    };
    claim();
    const t = setInterval(claim, 1000);
    return () => {
      clearInterval(t);
      stop?.();
      try {
        if (stop) localStorage.removeItem(CLAIM);
      } catch {
        /* nothing to give back */
      }
    };
  }, []);
}
