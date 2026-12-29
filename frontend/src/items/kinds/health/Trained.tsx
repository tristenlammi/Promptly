import { useQuery } from "@tanstack/react-query";
import { Dumbbell } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { workoutApi } from "@/items/kinds/workout/api";
import { Card } from "@/items/ui";

/** What the person trained today, from Workout. It lives there: take the
 *  workout out and it's gone from here too. */
export function Trained({ day }: { day: string }) {
  const navigate = useNavigate();
  const { data } = useQuery({ queryKey: ["workout", "lately", day], queryFn: () => workoutApi.lately(1), staleTime: 30_000, retry: false });
  const today = data?.workouts.filter((w) => w.date === day) ?? [];
  if (!data?.file_id || !today.length) return null;
  return (
    <Card onClick={() => navigate(`/apps/workout/${data.file_id}?tab=progress`)} className="flex items-center gap-3">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[color-mix(in_srgb,var(--item-accent)_14%,transparent)] text-[var(--item-accent)]">
        <Dumbbell className="h-5 w-5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-[var(--text)]">{today.map((w) => w.name).join(", ")}</p>
        <p className="truncate text-xs text-[var(--text-muted)]">{today.length === 1 ? today[0].short : `${today.length} times today`}</p>
      </div>
    </Card>
  );
}
