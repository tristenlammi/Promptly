import { Play, X } from "lucide-react";
import { useState } from "react";

import { cn } from "@/utils/cn";
import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";

import { TONES } from "./Face";
import { useSecond } from "./now";
import { Choice, Coming, Fold, NameBox, PauseMark } from "./parts";
import { addTime, isMine, isOver, leftOf, MINUTE, pause, renameTimer, resume, shareTimer, startTimer, stopTimer, useClock, type Timer } from "./store";
import { getReady } from "./sound";
import { counted, length, short } from "./words";

const JUST_ME = { id: "", name: "Just me" };

export function Timers({ timers, tones }: { timers: Timer[]; tones: Record<string, number> }) {
  const [open, setOpen] = useState<string | null>(null);
  return <Coming items={timers} id={(t) => t.id} row={(t) => <Row t={t} tone={tones[t.id]} open={open === t.id} onOpen={() => setOpen(open === t.id ? null : t.id)} />} />;
}

/** Where a timer came from, if that isn't here. */
function whose(t: Timer, over: boolean): string {
  if (over) return "Done";
  if (t.owner) return `From ${t.owner}`;
  if (t.group) return `With ${t.groupName}`;
  if (t.device === "web") return t.here ? "" : "In a browser";
  return `On ${t.deviceName || "your phone"}`;
}

function Row({ t, tone, open, onOpen }: { t: Timer; tone: number; open: boolean; onOpen: () => void }) {
  const now = useSecond();
  const groups = useClock((s) => s.groups);
  const mine = isMine(t);
  const over = isOver(t, now);
  const left = leftOf(t, now);
  const name = t.label || short(t.total);
  const from = whose(t, over);
  const words = (
    <>
      <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: TONES[tone] ?? "var(--text-muted)" }} />
      <span aria-hidden className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3.5 gap-y-1">
        <span className={cn("clock-num min-w-[5.3rem] shrink-0 text-left text-[29px] leading-none text-[var(--text)] transition-opacity", t.left !== null && "opacity-45")}>{counted(left)}</span>
        {/* Under the number where there's no room beside it. */}
        <span className="min-w-0 flex-1 basis-[4.5rem] text-left text-[15px] leading-snug text-[var(--text-muted)]">
          <span className="line-clamp-2 [overflow-wrap:anywhere]">{name}</span>
          {from && <span className="block truncate text-[13px]">{from}</span>}
        </span>
      </span>
      <span className="sr-only">
        {name}, {over ? "done" : `${length(Math.ceil(left / 1000) * 1000)} left`}
        {t.left !== null && ", paused"}
        {from && !over && `, ${from}`}
      </span>
    </>
  );
  return (
    <div className="border-t border-[var(--border)]">
      <div className="flex min-h-[68px] flex-wrap items-center gap-1 py-1">
        {mine ? (
          <button type="button" aria-expanded={open} onClick={onOpen} className="flex min-h-[52px] min-w-0 flex-1 basis-[8.25rem] items-center gap-3.5 rounded-xl transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
            {words}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 basis-[8.25rem] items-center gap-3.5">{words}</div>
        )}
        <div className="ml-auto flex items-center gap-1">
          {mine && (
            <>
              <Button className="w-12 !px-0" aria-label={`One more minute, ${name}`} title="One more minute" onClick={() => addTime(t.id, MINUTE)}>
                +1
              </Button>
              {t.left !== null ? (
                <IconButton label={`Go on, ${name}`} icon={Play} onClick={() => resume(t.id)} />
              ) : over ? null : (
                <IconButton label={`Pause ${name}`} icon={PauseMark} onClick={() => pause(t.id)} />
              )}
            </>
          )}
          <IconButton label={`${mine ? "Stop" : "Hide"} ${name}`} icon={X} onClick={() => stopTimer(t.id)} />
        </div>
      </div>
      {mine && (
        <Fold open={open}>
          <div className="flex flex-col gap-1.5 pb-4">
            <NameBox value={t.label} label="Name" onChange={(v) => renameTimer(t.id, v)} />
            {(groups.length > 0 || t.group) && (
              <Choice
                label="Who sees it"
                value={t.groupName || "Just me"}
                title="Who sees it"
                about="They see its name, how long is left and that it's yours. It still rings only for you."
                all={[JUST_ME, ...groups]}
                chosen={t.group}
                onPick={(g) => shareTimer(t.id, g.id ? g : null)}
              />
            )}
          </div>
        </Fold>
      )}
    </div>
  );
}

const USUAL = [
  { name: "Eggs", ms: 7 * MINUTE },
  { name: "Tea", ms: 4 * MINUTE },
  { name: "Rice", ms: 12 * MINUTE },
  { name: "Focus", ms: 25 * MINUTE },
  { name: "Nap", ms: 20 * MINUTE },
];

/** The ones you'd most likely want: your last few, then the usual kitchen ones. */
export function Quick() {
  const recent = useClock((s) => s.recent);
  const seen = new Set<string>();
  const all = [...recent, ...USUAL].filter((q) => !seen.has(q.name.toLowerCase()) && seen.add(q.name.toLowerCase())).slice(0, 6);
  return (
    <div className="clock-quick -mx-5 flex gap-2 overflow-x-auto px-5 py-1 [scrollbar-width:none]" role="group" aria-label="Start a timer">
      {all.map((q) => (
        <Button key={q.name} onClick={() => (getReady(), startTimer(q.ms, q.name))}>
          {q.name} {short(q.ms)}
        </Button>
      ))}
    </div>
  );
}
