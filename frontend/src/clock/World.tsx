/** Everyone's day beside each other: pull any strip and they all move, or
 *  ask for an hour that suits everyone. */
import { Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { cn } from "@/utils/cn";
import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";

import { dayShift, find, hourIn, light, mood, QUARTER, suits } from "./cities";
import { useMinute } from "./now";
import { Coming, Fold, NameBox } from "./parts";
import { setCities, useClock } from "./store";
import { clockTime, parts } from "./times";
import { cap, short } from "./words";

const DAY = 86_400_000;

export function World({ adding, onAdded }: { adding: boolean; onAdded: () => void }) {
  const cities = useClock((s) => s.cities);
  const now = useMinute();
  const [open, setOpen] = useState<string | null>(null);
  // How far from now the strips have been pulled.
  const [moved, setMoved] = useState(0);
  const shift = Math.round(moved / QUARTER) * QUARTER;
  // Ahead, only on the quarter: nobody plans a call for 8:04.
  const at = shift === 0 ? now : Math.round((now + moved) / QUARTER) * QUARTER;
  const best = useMemo(() => suits([null, ...cities.map((c) => c.zone)], now), [cities, now]);

  const gliding = useRef(0);
  const glide = (to: number) => {
    cancelAnimationFrame(gliding.current);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return setMoved(to);
    const [from, start] = [moved, performance.now()];
    const step = (t: number) => {
      const x = Math.min(1, (t - start) / 700);
      setMoved(from + (to - from) * (1 - (1 - x) ** 3));
      if (x < 1) gliding.current = requestAnimationFrame(step);
    };
    gliding.current = requestAnimationFrame(step);
  };
  useEffect(() => () => cancelAnimationFrame(gliding.current), []);
  const pull = (ms: number | null) => {
    cancelAnimationFrame(gliding.current);
    setMoved(ms === null ? shift : Math.min(3 * DAY, Math.max(-3 * DAY, ms)));
  };
  const found = !!best && shift !== 0 && best.at === at;

  return (
    <div className="clock-page mx-auto w-full max-w-[40rem] px-5 pb-16 pt-2">
      <Fold open={adding || cities.length === 0}>
        <Finder focus={adding} onPick={(p) => (setCities((c) => [...c, { ...p, who: "" }]), onAdded())} />
      </Fold>
      {cities.length > 0 && best && (
        <>
          <div className="flex min-h-[48px] flex-wrap items-center justify-between gap-x-4 gap-y-2 pb-1">
            <p className="text-[15px] text-[var(--text-muted)]">{shift === 0 ? "Pull a strip to look ahead" : shift > 0 ? `In ${short(shift)}` : `${short(-shift)} ago`}</p>
            {shift !== 0 ? <Button onClick={() => glide(0)}>Now</Button> : <Button onClick={() => glide(best.at - now)}>{best.everyone ? "Find an hour for everyone" : "Find the best hour"}</Button>}
          </div>
          <Fold open={found}>
            <p role="status" className="pb-3 text-[15px] font-medium text-[var(--text)]">
              {cap(clockTime(at))} here {best.everyone ? "suits everyone." : "is the closest there is: nobody has it too bad."}
            </p>
          </Fold>
        </>
      )}
      {cities.length > 0 && (
        <>
          <Zone name="Here" zone={null} at={at} moved={moved} shift={shift} onPull={pull} />
          <Coming
            items={cities}
            id={(c) => c.zone + c.name}
            row={(c) => {
              const id = c.zone + c.name;
              return (
                <div className="border-t border-[var(--border)]">
                  <Zone name={c.who || c.name} place={c.who ? c.name : ""} zone={c.zone} at={at} moved={moved} shift={shift} onPull={pull} open={open === id} onOpen={() => setOpen(open === id ? null : id)} />
                  <Fold open={open === id}>
                    <div className="flex items-center gap-2 pb-4">
                      <NameBox value={c.who} label="Whose time is it?" onChange={(who) => setCities((l) => l.map((x) => (x.zone + x.name === id ? { ...x, who } : x)))} />
                      <IconButton label={`Remove ${c.name}`} icon={Trash2} onClick={() => setCities((l) => l.filter((x) => x.zone + x.name !== id))} />
                    </div>
                  </Fold>
                </div>
              );
            }}
          />
        </>
      )}
    </div>
  );
}

function Zone({ name, place, zone, at, moved, shift, onPull, open, onOpen }: {
  name: string; place?: string; zone: string | null; at: number; moved: number; shift: number;
  /** Null: let go. */
  onPull: (ms: number | null) => void;
  open?: boolean; onOpen?: () => void;
}) {
  const hour = hourIn(zone, at);
  const day = dayShift(zone, at);
  const under = [place, mood(hour), day > 0 ? "the next day" : day < 0 ? "the day before" : ""].filter(Boolean).join(", ");
  const [time, half] = parts(Math.floor(hour), Math.round((hour % 1) * 60));
  const from = useRef<{ x: number; moved: number } | null>(null);
  const stops = Array.from({ length: 25 }, (_x, i) => `color-mix(in srgb, var(--strip-day) ${Math.round(light(hour - 12 + i) * 100)}%, var(--strip-night)) ${((i / 24) * 100).toFixed(1)}%`);
  const head = (
    <>
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-[17px] font-semibold text-[var(--text)]">{name}</span>
        <span className="block text-[15px] text-[var(--text-muted)]">{under}</span>
      </span>
      <span className="flex shrink-0 items-baseline gap-1.5">
        <span className="clock-num text-[33px] leading-tight text-[var(--text)]">{time}</span>
        <span className="text-[15px] text-[var(--text-muted)]">{half}</span>
      </span>
    </>
  );
  return (
    <div className="py-3.5">
      {onOpen ? (
        <button type="button" aria-expanded={open} onClick={onOpen} className="flex min-h-[52px] w-full items-center gap-3 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
          {head}
        </button>
      ) : (
        <div className="flex min-h-[52px] items-center gap-3">{head}</div>
      )}
      <div
        role="slider"
        tabIndex={0}
        aria-label={`Move the time, ${name}`}
        aria-valuemin={-72}
        aria-valuemax={72}
        aria-valuenow={shift / 3_600_000}
        aria-valuetext={`${time} ${half}, ${under}`}
        className={cn("clock-strip relative mt-2 h-10 cursor-grab touch-pan-y rounded-xl active:cursor-grabbing focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]")}
        style={{ background: `linear-gradient(to right, ${stops.join(", ")})` }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          from.current = { x: e.clientX, moved };
        }}
        onPointerMove={(e) => from.current && onPull(from.current.moved - ((e.clientX - from.current.x) / e.currentTarget.clientWidth) * DAY)}
        onPointerUp={() => ((from.current = null), onPull(null))}
        onPointerCancel={() => ((from.current = null), onPull(null))}
        onKeyDown={(e) => {
          const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 4, PageDown: -4 }[e.key];
          if (!by) return;
          e.preventDefault();
          onPull(shift + by * QUARTER);
        }}
      >
        <span aria-hidden className="absolute inset-y-[5px] left-1/2 w-[3px] -translate-x-1/2 rounded-full bg-[var(--accent)] ring-[1.5px] ring-[var(--bg)]" />
      </div>
    </div>
  );
}

function Finder({ focus, onPick }: { focus: boolean; onPick: (p: { zone: string; name: string }) => void }) {
  const [q, setQ] = useState("");
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus) box.current?.focus();
  }, [focus]);
  const found = useMemo(() => find(q), [q]);
  const now = Date.now();
  return (
    <div className="pb-4">
      <input
        ref={box}
        inputMode="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && found[0] && onPick(found[0])}
        placeholder="City"
        aria-label="Find a city"
        maxLength={60}
        className="h-12 w-full rounded-xl border border-transparent bg-[var(--surface-1)] px-4 text-[16px] text-[var(--text)] outline-none transition placeholder:text-[var(--text-muted)] focus:border-[var(--highlight)]"
      />
      <ul className="pt-1">
        {found.map((p) => (
          <li key={p.zone + p.name}>
            <button type="button" onClick={() => onPick(p)} className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-4 text-left text-[15px] transition hover:bg-[var(--hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
              <span className="min-w-0 flex-1 truncate text-[var(--text)]">{p.name}</span>
              <span className="shrink-0 tabular-nums text-[var(--text-muted)]">{clockTime(now, p.zone)}</span>
            </button>
          </li>
        ))}
      </ul>
      {q.trim() && !found.length && <p className="px-4 py-3 text-[15px] text-[var(--text-muted)]">No city called that. Try a bigger one nearby.</p>}
    </div>
  );
}
