import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { BookOpen, ChefHat, CircleCheckBig, Contact, Dices, Dumbbell, HeartPulse, Layers, LayoutGrid, ListTodo, Plane, Salad, Wallet, type LucideIcon } from "lucide-react";

import { timeLabel } from "@/calendar/dates";
import { Count } from "@/components/shared/Count";
import { Mark } from "@/components/shared/Mark";
import { APP_COLOURS } from "@/items/appColours";
import { BUILT_IN_APPS, CORE_APPS } from "@/items/builtInApps";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

/** What the tiles of the board are made of (board.css). */

/** "14:30" in your time format (Settings, Units & time). */
export function hhmm(t: string): string {
  const [h, m] = t.split(":").map(Number);
  return timeLabel(new Date(2000, 0, 1, h, m));
}

export function dayName(day: string, today: string): string {
  const d = new Date(`${day}T12:00:00`);
  const diff = Math.round((d.getTime() - new Date(`${today}T12:00:00`).getTime()) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  return d.toLocaleDateString([], diff < 7 ? { weekday: "long" } : { weekday: "short", day: "numeric", month: "short" });
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const GLYPHS: Record<string, LucideIcon> = {
  tasks: ListTodo,
  habits: CircleCheckBig,
  health: HeartPulse,
  meals: Salad,
  macros: Salad,
  mealplan: ChefHat,
  recipes: ChefHat,
  budget: Wallet,
  contacts: Contact,
  trip: Plane,
  journal: BookOpen,
  flashcards: Layers,
  workout: Dumbbell,
  boardgames: Dices,
  ...Object.fromEntries([...BUILT_IN_APPS, ...CORE_APPS].map((a) => [a.id, a.glyph])),
};

export const appIcon = (app: string): LucideIcon => GLYPHS[app] ?? LayoutGrid;

/** The app an address belongs to: "/apps/tasks/3f…" is "tasks". */
export const appAt = (url: string) => /^\/(?:apps\/)?([a-z_-]+)/.exec(url)?.[1] ?? "";

/** An app's mark at the head of its tile. */
export function AppMark({ app }: { app: string }) {
  return <Mark icon={GLYPHS[app] ?? LayoutGrid} colour={APP_COLOURS[app]} size={22} />;
}

/** One line that opens something. */
export function Line({ to, icon: Icon, lead, title, second, end, count, done, colour, onClick, strong }: { to?: string; icon?: LucideIcon; lead?: ReactNode; title: ReactNode; second?: ReactNode; end?: ReactNode; count?: number; done?: boolean; colour?: string | null; onClick?: () => void; strong?: boolean }) {
  const inside = (
    <>
      {lead}
      {Icon && <Icon aria-hidden />}
      {colour !== undefined && <span aria-hidden className="tl-bar" style={colour ? ({ "--c": colour } as React.CSSProperties) : undefined} />}
      <span className="tl-words">
        <span className={cn(strong && "font-medium")}>{title}</span>
        {second && <span className="tl-second">{second}</span>}
      </span>
      {end !== undefined && end !== null && end !== "" && <span className="tl-end">{end}</span>}
      {!!count && (
        <>
          <Count n={count} />
          <span className="sr-only">{count} new</span>
        </>
      )}
    </>
  );
  if (to)
    return (
      <Link to={to} state={{ from: "/today" }} onClick={onClick} className="tl" data-done={done || undefined}>
        {inside}
      </Link>
    );
  return (
    <div className="tl" data-done={done || undefined}>
      {inside}
    </div>
  );
}

/** Lines under one another, or in two columns where the tile is wide. */
export function Lines({ two, label, children }: { two?: boolean; label?: string; children: ReactNode }) {
  return (
    <div className="tl-lines" data-two={two || undefined} role={label ? "group" : undefined} aria-label={label}>
      {children}
    </div>
  );
}

/** Does something in an app from here, and looks at the day again. */
export function useRun() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<unknown>, done?: string): Promise<boolean> => {
    setBusy(key);
    try {
      await fn();
      if (done) toast.success(done);
      await qc.invalidateQueries({ queryKey: ["today"] });
      return true;
    } catch (err) {
      toast.error(apiErrorMessage(err, "That didn't work. Try again."));
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { busy, run };
}

/** A small trend line: gaps stay gaps, the latest point is marked. */
export function Sparkline({ values, className, label }: { values: (number | null)[]; className?: string; label?: string }) {
  const known = values.filter((v): v is number => v !== null);
  if (known.length < 2) return null;
  const W = 100;
  const H = 28;
  const lo = Math.min(...known);
  const span = Math.max(...known) - lo || 1;
  const x = (i: number) => (i / Math.max(1, values.length - 1)) * W;
  const y = (v: number) => H - 3 - ((v - lo) / span) * (H - 6);
  const segments: string[] = [];
  let run: string[] = [];
  values.forEach((v, i) => {
    if (v !== null) return run.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`);
    if (run.length) segments.push(run.join(" "));
    run = [];
  });
  if (run.length) segments.push(run.join(" "));
  const lastAt = values.reduce<number>((at, v, i) => (v !== null ? i : at), 0);
  return (
    <span className={cn("relative block h-7 w-full", className)}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label ?? "Trend"} className="block h-full w-full overflow-visible">
        {segments.map((pts, i) => (
          <polyline key={i} points={pts} fill="none" stroke="var(--text-muted)" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      <span aria-hidden className="absolute h-[7px] w-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--accent)]" style={{ left: `${x(lastAt)}%`, top: `${(y(values[lastAt] as number) / H) * 100}%` }} />
    </span>
  );
}

/** Bars for daily amounts, with a line where they are meant to come; today is the solid one. */
export function DayBars({ values, target, className, label }: { values: (number | null)[]; target?: number | null; className?: string; label?: string }) {
  const known = values.filter((v): v is number => v !== null);
  if (!known.some((v) => v > 0)) return null;
  const top = Math.max(...known, target ?? 0) || 1;
  return (
    <span role="img" aria-label={label ?? "Last two weeks"} className={cn("relative flex h-9 items-end gap-[2px]", className)}>
      {target ? <span className="absolute inset-x-0 border-t border-dashed border-[var(--highlight)]" style={{ bottom: `${(target / top) * 100}%` }} /> : null}
      {values.map((v, i) => (
        <span key={i} className={cn("min-w-0 flex-1 rounded-sm", v === null ? "bg-[var(--well)]" : i === values.length - 1 ? "bg-[var(--accent)]" : "bg-[var(--highlight)]")} style={{ height: v === null ? "2px" : `${Math.max(6, (v / top) * 100)}%` }} />
      ))}
    </span>
  );
}
