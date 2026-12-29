import { CircleCheckBig } from "lucide-react";

import type { ItemModule } from "@/items/types";

import { HabitsPage } from "./HabitsPage";
import type { HabitsData } from "./types";

/*
 * Habits: one page of circles, with the last five weeks underneath. Days and
 * what counts are worked out by ./engine (a mirror of the backend's). The same
 * circles are in Today and Tasks (./Strip).
 */
const module: ItemModule<HabitsData> = {
  kind: "habits",
  icon: CircleCheckBig,
  bare: true,
  tabs: [{ id: "today", label: "Habits", icon: CircleCheckBig, View: HabitsPage }],
};

export default module;
