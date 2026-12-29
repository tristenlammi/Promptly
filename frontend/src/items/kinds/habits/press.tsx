import { Check, ExternalLink, Minus, Pencil, Play, Plus } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";

import type { HabitCircleState } from "@/api/today";
import { Menu, type MenuItem } from "@/components/shared/Menu";
import { promptText } from "@/components/shared/PromptDialog";
import { toast } from "@/store/toastStore";

import { HabitCircle, type CircleData, type Piece } from "./Circle";
import { fmtN } from "./engine";
import { buzz } from "./util";

/*
 * What a press on a circle means, the same in Habits, Today and Tasks. Where
 * one tap is enough it's one tap; a full glass, minutes and something another
 * app ticks ask one short question first, in a menu at the circle.
 */

/** Writes it down: on the page in its file, elsewhere through the server. */
export interface Hands {
  /** The one tap: another glass, done, not done, on again after a rest. */
  tap: () => void;
  /** The day's number becomes this. */
  set: (value: number) => void;
  start: () => void;
  stop: () => void;
}

/** The apps a habit can follow (backend: follow.py). */
export const FOLLOW: Record<string, { app: string; url: string; how: string }> = {
  workout: { app: "Workout", url: "/apps/workout", how: "when you finish a workout" },
  entry: { app: "Journal", url: "/apps/journal", how: "when you write an entry" },
  lesson: { app: "Study", url: "/study", how: "when you finish a lesson" },
  protein: { app: "Macros", url: "/apps/meals", how: "when you reach your protein" },
  water: { app: "Macros", url: "/apps/meals", how: "when you reach your water" },
  steps: { app: "Health", url: "/apps/health", how: "when you reach your steps" },
  sleep: { app: "Health", url: "/apps/health", how: "when you sleep long enough" },
};

/** More than this and nobody taps it one by one. */
const BY_ONES = 12;

const thing = (c: CircleData) => (c.type === "duration" ? "minutes" : c.unit || "times");

/** The question at the circle, or null when a tap says enough. */
export function questionFor(c: CircleData, hands: Hands, past: boolean, open: (url: string) => void): { label: string; items: MenuItem[] } | null {
  if (c.rest || c.timer) return null;
  const has = Math.round(c.value * 10) / 10;
  const goal = fmtN(c.target);
  const some = {
    label: "Some of it…",
    icon: Pencil,
    onSelect: () =>
      void promptText({ title: c.name, label: `How many ${thing(c)}?`, initialValue: has ? fmtN(has) : "", confirmLabel: "Save", validate: (v) => (/^\d+([.,]\d+)?$/.test(v.trim()) ? null : "A number, please") }).then((v) => {
        if (v !== null) hands.set(Number(v.replace(",", ".")));
      }),
  };
  if (c.type === "count" && c.done)
    return {
      label: `${fmtN(has)} ${thing(c)}${past ? "" : " today"}`,
      items: [
        { label: "One more", icon: Plus, onSelect: hands.tap },
        { label: "Take one off", icon: Minus, onSelect: () => hands.set(Math.max(0, c.value - 1)) },
      ],
    };
  const follows = c.source && !past ? FOLLOW[c.source.rule] : undefined;
  if (!c.done && follows && !(c.type === "count" && c.target <= BY_ONES))
    return {
      label: `Ticks itself ${follows.how}`,
      items: [
        { label: `Open ${follows.app}`, icon: ExternalLink, onSelect: () => open(follows.url) },
        c.type === "duration" && { label: `Start ${goal} minutes`, icon: Play, onSelect: hands.start },
        { label: c.type === "yes_no" ? "I did it anyway" : "Count it as reached", icon: Check, onSelect: () => (c.type === "yes_no" ? hands.tap() : hands.set(c.target)) },
      ],
    };
  if (c.type === "duration" && !c.done && !past) {
    const left = Math.max(1, Math.ceil(c.target - c.value));
    return {
      label: has ? `${fmtN(has)} of ${goal} minutes` : `${goal} minutes`,
      items: [
        { label: has ? `Go on, ${left} minute${left === 1 ? "" : "s"} left` : `Start ${goal} minutes`, icon: Play, onSelect: hands.start },
        { label: "Already done", icon: Check, onSelect: hands.tap },
        some,
      ],
    };
  }
  if (c.type === "count" && c.target > BY_ONES) return { label: `${fmtN(has)} of ${goal} ${thing(c)}`, items: [{ label: `All ${goal}`, icon: Check, onSelect: () => hands.set(c.target) }, some] };
  return null;
}

/** The words under a circle, and what's read out. */
export function captionOf(c: CircleData, pieces?: Piece[] | null, opts: { past?: boolean; when?: string } = {}): string {
  if (c.rest) return opts.past ? "Rest day" : "Resting today";
  if (c.timer) return "Tap to stop";
  if (pieces && pieces.length > 1 && !opts.past) {
    const did = pieces.filter((p) => p.today);
    if (did.length === pieces.length) return pieces.length === 2 ? "You both have" : "Everyone has";
    if (!did.length) return `0 of ${pieces.length} so far`;
    const names = did.map((p) => (p.you ? "You" : p.name.split(" ")[0]));
    return names.length < 3 ? names.join(" and ") : `${names.length} of ${pieces.length} so far`;
  }
  if (c.type === "count" || c.type === "duration") return `${fmtN(Math.round(c.value * 10) / 10)} of ${fmtN(c.target)} ${c.type === "duration" ? "min" : c.unit || "times"}`;
  if (c.type === "avoid") return c.done ? "A good day" : opts.past ? "Not that day" : "Tick it tonight";
  if (c.done) return "Done";
  return opts.past ? "Not that day" : opts.when ?? "Not yet";
}

export function piecesOf(circles: HabitCircleState[] | undefined, c: Pick<CircleData, "circle_id" | "done">, mineToo = true): Piece[] | null {
  const circle = c.circle_id ? circles?.find((x) => x.id === c.circle_id) : undefined;
  if (!circle) return null;
  // My own piece follows my tap at once; the others come from the server.
  return circle.people.filter((p) => p.joined).map((p) => ({ name: p.name, you: p.you, today: p.you && mineToo ? c.done : p.today }));
}

/** A circle that can be pressed, with its question when it has one. */
export function PressCircle({ c, pieces, hands, past = false, disabled, wave, onMenu, className }: { c: CircleData; pieces?: Piece[] | null; hands: Hands; past?: boolean; disabled?: boolean; wave?: number | null; onMenu?: (el: HTMLElement) => void; className?: string }) {
  const [ask, setAsk] = useState<{ at: HTMLElement; label: string; items: MenuItem[] } | null>(null);
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const press = (el: HTMLElement) => {
    if (c.timer) return hands.stop();
    const q = questionFor(c, hands, past, (url) => navigate(url));
    if (!q) return hands.tap();
    setAsk({ at: el, ...q });
    setOpen(true);
  };
  return (
    <>
      <HabitCircle c={c} pieces={past ? null : pieces} label={`${c.name}. ${captionOf(c, pieces, { past })}`} onPress={press} onMenu={onMenu} disabled={disabled} wave={wave} className={className} />
      <Menu open={open} onClose={() => setOpen(false)} anchor={ask?.at ?? null} label={ask?.label} items={ask ? [{ type: "label", label: ask.label }, ...ask.items] : []} />
    </>
  );
}

let shown: string | null = null;

/** One toast for the circles, never a pile of them: the last thing, with Undo. */
export function sayIt(text: string, undo?: () => void): void {
  if (shown) toast.dismiss(shown);
  shown = toast.success(text, undo ? { action: { label: "Undo", onClick: undo } } : undefined);
}

/** "Read: done", "Drink water: 4 of 8 glasses", "Read: not done". */
export function saidOf(c: Pick<CircleData, "name" | "type" | "target" | "unit">, value: number, done: boolean): string {
  if (c.type === "count" || c.type === "duration") {
    const n = fmtN(Math.round(value * 10) / 10);
    return done && c.type === "duration" ? `${c.name}: done` : `${c.name}: ${n} of ${fmtN(c.target)} ${c.type === "duration" ? "minutes" : c.unit || "times"}`;
  }
  return done ? `${c.name}: done` : `${c.name}: not done`;
}

/** A longer buzz for the last piece. */
export const buzzFull = () => buzz([12, 60, 18, 60, 26]);

/** "Noah has too. That's all four of you." */
export function closingWords(pieces: Piece[], last: string | null): string {
  const n = ["", "", "both", "all three", "all four", "all five", "all six"][pieces.length] ?? `all ${pieces.length}`;
  return last ? `${last} has too. That's ${n} of you.` : `That's ${n} of you.`;
}
