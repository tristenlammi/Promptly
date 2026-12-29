import { CalendarDays, Dumbbell, LineChart } from "lucide-react";

import type { ItemModule } from "@/items/types";

import { Onboarding } from "./Onboarding";
import type { WorkoutData } from "./types";
import { WorkoutPage } from "./WorkoutPage";

/*
 * Workout: one set at a time in the gym, planned or made up as it goes. Works
 * without a connection: the exercises come along with the app
 * (catalogData.ts), the history is in the file, and what is ticked is on the
 * phone in the same breath (live.ts, useGym.ts). The rules for weights, time
 * and places are in science.ts and fit.ts, the same as the server's.
 */
const module: ItemModule<WorkoutData> = {
  kind: "workout",
  icon: Dumbbell,
  bare: true,
  tabs: [
    { id: "today", label: "Today", icon: Dumbbell, View: WorkoutPage },
    { id: "plan", label: "Plan", icon: CalendarDays, View: WorkoutPage },
    { id: "progress", label: "Progress", icon: LineChart, View: WorkoutPage },
  ],
  needsOnboarding: (d) => !d.settings?.onboarded && !d.workouts?.length && !d.planned?.length && !d.active,
  Onboarding,
};

export default module;
