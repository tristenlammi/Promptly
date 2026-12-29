import { useEffect, useRef } from "react";

import { Button } from "@/components/shared/Button";

import { useSecond } from "./now";
import { Coming } from "./parts";
import { lapOrReset, startStop, useClock, watchShown } from "./store";
import { tenths } from "./words";

/** The stopwatch: large numbers, and laps that slide in under them. */
export function Watch() {
  const w = useClock((s) => s.watch);
  const running = w.since !== null;
  const big = useRef<HTMLParagraphElement>(null);
  useSecond();
  useEffect(() => {
    let frame = 0;
    const step = () => {
      if (big.current) big.current.textContent = tenths(watchShown(w, Date.now()));
      if (running) frame = requestAnimationFrame(step);
    };
    step();
    return () => cancelAnimationFrame(frame);
  }, [w, running]);
  const laps = w.laps.map((at, i) => ({ n: w.laps.length - i, at, took: at - (w.laps[i + 1] ?? 0) }));
  return (
    <div className="clock-page mx-auto flex w-full max-w-[26rem] flex-col items-center px-5 pb-16 pt-[max(1.5rem,8vh)]">
      <p ref={big} role="timer" className="clock-num text-[clamp(3.5rem,19vw,5.5rem)] leading-none text-[var(--text)]" />
      <div className="flex gap-3 py-8">
        <Button size="lg" disabled={!running && !w.ran} onClick={lapOrReset}>
          {running || !w.ran ? "Lap" : "Reset"}
        </Button>
        <Button size="lg" variant="primary" onClick={startStop}>
          {running ? "Stop" : w.ran ? "Go on" : "Start"}
        </Button>
      </div>
      <div className="w-full">
        <Coming
          items={laps.slice(0, 99)}
          id={(l) => String(l.n)}
          row={(l) => (
            <div className="flex min-h-[48px] items-center border-t border-[var(--border)] text-[15px] tabular-nums">
              <span className="flex-1 text-[var(--text-muted)]">Lap {l.n}</span>
              <span className="text-[var(--text-muted)]">{tenths(l.at)}</span>
              <span className="w-24 text-right font-semibold text-[var(--text)]">{tenths(l.took)}</span>
            </div>
          )}
        />
      </div>
    </div>
  );
}
