import { Dialog } from "@/components/shared/Dialog";
import { addDays } from "@/items/ui";

import type { Ctx } from "./ctx";
import { GROUPS, labelOf } from "./muscles";
import { enough, ENOUGH } from "./going";
import { fmtWeekRange, weeklyVolume } from "./science";
import type { WorkoutData } from "./types";

/** The numbers behind "enough": sets a week for each muscle, eight weeks back. */
export function MuscleSheet({ part, week, onClose, data, ctx }: { part: string | null; week: string; onClose: () => void; data: WorkoutData; ctx: Ctx }) {
  const muscles = ctx.lib.catalog.muscles;
  const own = GROUPS.find((g) => g.id === part)?.of.filter((m) => muscles[m]) ?? [];
  const weeks = part ? Array.from({ length: 8 }, (_, i) => addDays(week, -7 * (7 - i))) : [];
  const sets = weeks.map((w) => weeklyVolume(data, ctx.lib, w, "logged"));
  return (
    <Dialog open={!!part} onClose={onClose} title={part ? labelOf(part) : ""} description={`Sets a week, up to ${fmtWeekRange(week)}`}>
      <div className="flex flex-col gap-6">
        {own.map((m) => {
          const info = muscles[m];
          const row = sets.map((x) => Math.round((x[m] ?? 0) * 10) / 10);
          const max = Math.max(info.mrv, ...row);
          const last = row[row.length - 1] ?? 0;
          return (
            <section key={m} className="wk-muscle">
              <h3>
                <b>{info.label}</b>
                <span>
                  {last} sets, {ENOUGH[enough(info, last)]}
                </span>
              </h3>
              <div role="img" aria-label={`The last eight weeks: ${row.join(", ")} sets`}>
                {info.mev > 0 && <i style={{ bottom: `${(info.mev / max) * 100}%`, height: `${((info.mrv - info.mev) / max) * 100}%` }} />}
                {row.map((n, i) => (
                  <span key={i} style={{ height: `${(n / max) * 100}%` }} data-last={i === row.length - 1 || undefined} />
                ))}
              </div>
              <p className="ui-small">
                {info.mev > 0 ? `Enough from ${info.mev}, best around ${info.mav[0]} to ${info.mav[1]}, too much past ${info.mrv}.` : `It gets its share from other exercises. Best around ${info.mav[0]} to ${info.mav[1]}.`}
              </p>
            </section>
          );
        })}
        <p className="ui-small">Warm-ups don't count, and where a muscle only helps along a set counts as half. The grey band is what most people do well with (MEV to MRV).</p>
      </div>
    </Dialog>
  );
}
