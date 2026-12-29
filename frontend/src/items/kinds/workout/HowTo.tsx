import { Dialog } from "@/components/shared/Dialog";

import type { Ctx } from "./ctx";
import { kitOf, musclesOf, nameOf, sayDay, saySets, upper } from "./say";
import { fmtW, isHard } from "./science";
import type { Exercise, Settings } from "./types";

/** What to read about how it's done: the built-in tips when they're wanted,
 *  or your own words for an exercise you made. */
export function tipsOf(ex: Exercise, s: Settings): string[] {
  if (ex.tips?.length) return s.show_tips ? ex.tips : [];
  return ex.notes ? [ex.notes] : [];
}

/** How to do it, when that's wanted; what it trains; and the last times. */
export function HowTo({ open, onClose, ex, ctx, s }: { open: boolean; onClose: () => void; ex: Exercise; ctx: Ctx; s: Settings }) {
  const hist = (ctx.hist.get(ex.id) ?? []).filter((h) => h.we.sets.some(isHard));
  const rec = ctx.records.get(ex.id);
  const best = [
    rec?.["1rm"] && ex.log === "weight_reps" ? ["Heaviest", `${fmtW(rec["1rm"].value, s)}${rec["1rm"].reps ? ` × ${rec["1rm"].reps}` : ""}`] : null,
    rec?.e1rm ? ["Could probably lift once", fmtW(Math.round(rec.e1rm.value), s)] : null,
    rec?.max_reps && ex.log === "bodyweight_reps" ? ["Most in one go", String(rec.max_reps.value)] : null,
  ].filter((x): x is [string, string] => !!x);
  const tips = tipsOf(ex, s);
  return (
    <Dialog open={open} onClose={onClose} title={nameOf(ex)} description={[kitOf(ex), ex.primary.length ? `for ${musclesOf(ex.primary)}` : ""].filter(Boolean).join(", ")}>
      {tips.length > 0 && (
        <ol className="wk-tips">
          {tips.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ol>
      )}
      {ex.secondary.length > 0 && <p className="ui-small mt-3">{upper(musclesOf(ex.secondary))} {ex.secondary.length > 1 || /s$/.test(musclesOf(ex.secondary)) ? "help" : "helps"} too.</p>}
      {hist.length > 0 && (
        <dl className="wk-facts">
          {hist.slice(-3).reverse().map((h) => (
            <div key={h.workout.id}>
              <dt>{sayDay(h.workout.date)}</dt>
              <dd>{saySets(h.we.sets, ex, s)}</dd>
            </div>
          ))}
          {best.map(([a, b]) => (
            <div key={a}>
              <dt>{a}</dt>
              <dd>{b}</dd>
            </div>
          ))}
        </dl>
      )}
    </Dialog>
  );
}
