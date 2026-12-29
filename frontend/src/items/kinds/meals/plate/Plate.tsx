import { memo, useMemo } from "react";

import { cn } from "@/utils/cn";

import type { Portion } from "../types";
import { compose, type PlateFood } from "./compose";
import "./plate.css";

/** How many of it lie on the plate: "2 × 1 slice", "3 eggs". */
export function countOf(p: Pick<Portion, "amount" | "unit" | "serving_label">): number {
  if (p.unit !== "serving") return 1;
  const lead = /^(\d+(?:\.\d+)?)\s/.exec(p.serving_label || "");
  return p.amount * (lead ? Number(lead[1]) : 1);
}

export const onPlate = (items: Portion[]): PlateFood[] => items.map((p) => ({ name: p.name, count: countOf(p), n: p.n }));

/** A meal, drawn from its foods. Below 56 px it shows the four that matter. */
export const Plate = memo(function Plate({ foods, size = 48, className }: { foods: PlateFood[]; size?: number; className?: string }) {
  const art = useMemo(() => compose(foods, size < 56 ? 4 : 6), [foods, size]);
  // Drawings of our own (art.ts); nothing typed is in there.
  return <svg className={cn("mc-plate", className)} width={size} height={size} viewBox="0 0 100 100" aria-hidden dangerouslySetInnerHTML={{ __html: art }} />;
});
