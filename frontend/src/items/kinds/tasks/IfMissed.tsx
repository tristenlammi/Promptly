import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Segmented } from "@/components/shared/Segmented";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import type { Repeat, Task } from "./types";

/** Which repeats a habit knows too (backend: habits/swap.py). */
export function canBeHabit(rep: Repeat | null, task: Pick<Task, "repeat">): boolean {
  if (!rep || !task.repeat) return false;
  if (rep.freq === "daily") return true;
  if (rep.freq === "weekly") return rep.interval === 1 || (rep.weekdays.length <= 1 && rep.interval <= 52);
  return rep.freq === "monthly" && rep.interval === 1;
}

/** The one choice between a repeating task and a habit: what a miss does. */
export function IfMissed({ title, fresh, back }: { title: string; fresh: () => Promise<{ file_id: string; habit: string; days: number }>; back: (fileId: string, habit: string) => Promise<void> }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const h = await fresh();
      void qc.invalidateQueries({ queryKey: ["today"] });
      toast.success(`${title} is a habit now${h.days ? `, with the ${h.days === 1 ? "day" : `${h.days} days`} you've ticked` : ""}`, {
        action: {
          label: "Undo",
          onClick: () =>
            void back(h.file_id, h.habit).then(
              () => qc.invalidateQueries({ queryKey: ["today"] }),
              (e) => toast.error(apiErrorMessage(e, "That didn't work. Try again.")),
            ),
        },
      });
    } catch (e) {
      toast.error(apiErrorMessage(e, "That didn't work. Try again."));
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm text-[var(--text)]">If I miss it</span>
      <Segmented
        label="If I miss it"
        className="w-full"
        value={busy ? "fresh" : "wait"}
        onChange={(v) => v === "fresh" && void run()}
        options={[
          { value: "wait", label: "Keep it waiting" },
          { value: "fresh", label: "Start fresh next time" },
        ]}
      />
      <span className="text-xs text-[var(--text-muted)]">Starting fresh makes it a habit: a circle above your tasks, with the days you've already ticked.</span>
    </div>
  );
}
