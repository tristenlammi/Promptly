import type { AskPage } from "@/components/ask/context";
import { addDays, todayISO } from "@/items/ui";

import { weekday } from "./say";
import type { WorkoutData } from "./types";

/** What Workout tells the Ask panel. The ideas fit the moment: in the gym,
 *  before it, after it, or with nothing planned yet. */
export function askWorkout(fileId: string, data: WorkoutData): AskPage {
  const today = todayISO();
  const planned = data.planned.filter((p) => p.status === "planned");
  const next = planned.find((p) => p.date > today);
  const missed = planned.find((p) => p.date < today && p.date >= addDays(today, -6));
  const did = data.workouts.some((w) => w.date === today);
  const ideas = data.active
    ? ["I've got 20 minutes left", "My shoulder hurts", "What can I do instead of this one?"]
    : !planned.length
      ? ["Plan my week", data.workouts.length ? "How am I doing?" : "I've never trained before", "Three days, 45 minutes each"]
      : missed
        ? [`I missed ${weekday(missed.date)}`, "I've got half an hour", "My shoulder hurts"]
        : did
          ? ["How did that go?", next ? `I can't do ${weekday(next.date)}` : "What's next?", "How am I doing?"]
          : ["I've got half an hour", "My shoulder hurts", next ? `I can't do ${weekday(next.date)}` : "Make it easier today"];
  return { app: "workout", open: { name: "Workout", ref: { kind: "item", id: fileId } }, ideas };
}
