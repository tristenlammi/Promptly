import { HeartPulse } from "lucide-react";

import type { ItemModule } from "@/items/types";

import { HealthPage } from "./HealthPage";
import type { HealthData } from "./types";

/*
 * Health: "How am I?" in one sentence, what to take, what they keep an eye on
 * and what's coming up (Now), and everything that's kept (Records). The
 * sentence and what counts come from fixed rules, the same here and on the
 * server: ./how.ts mirrors backend/app/items/kinds/health/how.py.
 */
const module: ItemModule<HealthData> = {
  kind: "health",
  icon: HeartPulse,
  bare: true,
  tabs: [{ id: "now", label: "Health", icon: HeartPulse, View: HealthPage }],
};

export default module;
