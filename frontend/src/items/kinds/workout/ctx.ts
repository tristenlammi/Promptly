import { useMemo } from "react";

import type { ItemHandle } from "@/items/useItem";

import { useCatalog, useLibrary, type Library } from "./catalog";
import { historyIndex, recordBook, type Pr, type Records, type Session } from "./science";
import type { WorkoutData } from "./types";

/** What every screen reads: the exercises, what was done of each, and records. */
export interface Ctx {
  lib: Library;
  hist: Map<string, Session[]>;
  records: Map<string, Records>;
  prs: Map<string, Pr[]>;
}

/** Worked out anew only when a finished workout changes, not with every set:
 *  with five years in it that is a lot to read. */
export function useWorkoutCtx(item: ItemHandle<WorkoutData>): Ctx {
  const { data } = item;
  const lib = useLibrary(data, useCatalog());
  const { workouts, planned } = data;
  const formula = data.settings.e1rm_formula;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const hist = useMemo(() => historyIndex(data), [workouts, planned]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const book = useMemo(() => recordBook(data, lib), [workouts, formula, lib]);
  return useMemo(() => ({ lib, hist, records: book.records, prs: book.prs }), [lib, hist, book]);
}

/** Exercise ids they've done, the last one first. */
export const recentIds = (ctx: Ctx, max = 40): string[] =>
  [...ctx.hist.entries()]
    .map(([id, sessions]) => ({ id, last: sessions[sessions.length - 1]?.workout.date ?? "" }))
    .sort((a, b) => b.last.localeCompare(a.last))
    .slice(0, max)
    .map((x) => x.id);
