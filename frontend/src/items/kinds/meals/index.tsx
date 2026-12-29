import { Apple } from "lucide-react";

import type { ItemModule } from "@/items/types";

import { MacrosPage } from "./MacrosPage";
import type { MealsData } from "./types";

/*
 * Macros: what you ate, as one calm line of the day. Three pages (Today,
 * Meals, Progress) in one view, so what's written in the box and the day you
 * look at stay when you go between them. The last four are the addresses the
 * app had before; the page sends each to where its things are now.
 */
const at = (id: string, label: string) => ({ id, label, icon: Apple, View: MacrosPage });

const module: ItemModule<MealsData> = {
  kind: "meals",
  icon: Apple,
  bare: true,
  tabs: [at("today", "Today"), at("meals", "Meals"), at("progress", "Progress"), at("diary", "Today"), at("trends", "Progress"), at("foods", "Your foods"), at("targets", "Targets")],
};

export default module;
