import { ChevronRight, CornerRightDown, Dumbbell, PersonStanding, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";

import type { Ctx } from "./ctx";
import { swaps } from "./fit";
import { groupOf } from "./muscles";
import { PickList } from "./Pick";
import { kitOf, lower, nameOf, saySets } from "./say";
import { fmtW, lastSession, prefill } from "./science";
import type { CustomExercise, Exercise, WorkoutData } from "./types";

/** The bench is taken: later, or another one for the same muscles. */
export function SwapSheet({ open, onClose, data, ctx, ex, inIt, next, onLater, onSwap, onMake, plan }: { open: boolean; onClose: () => void; data: WorkoutData; ctx: Ctx; ex: Exercise; inIt: string[]; next: string | null; onLater?: () => void; onSwap: (to: Exercise, always: boolean) => void; onMake?: (c: CustomExercise) => void; plan?: boolean }) {
  const [all, setAll] = useState(false);
  useEffect(() => {
    if (open) setAll(false);
  }, [open]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const others = useMemo(() => (open ? swaps(data, ctx.lib, ex.id, { notThese: inIt, most: 4 }) : []), [open]);
  const s = data.settings;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={all ? "Something else" : plan ? `Instead of ${lower(nameOf(ex))}` : `${nameOf(ex)} is taken?`}
      description={all ? undefined : others.length ? "These work the same muscles." : "Nothing here works the same muscles."}
      footer={all ? <Button variant="ghost" onClick={() => setAll(false)}>Back</Button> : undefined}
    >
      {all ? (
        <PickList ctx={ctx} s={s} workouts={data.workouts} not={inIt} start={groupOf(ex)} onPick={(x) => onSwap(x, false)} onMake={onMake} />
      ) : (
        <ul className="wk-opts">
          {onLater && (
            <li>
              <button type="button" onClick={onLater}>
                <i aria-hidden>
                  <CornerRightDown />
                </i>
                <span>
                  <b>Do it later</b>
                  <span>{next ? `First ${lower(next)}` : "Goes to the end"}</span>
                </span>
              </button>
            </li>
          )}
          {others.map((x) => {
            const last = lastSession(ctx.hist.get(x.id));
            const kg = prefill(x, null, ctx.hist.get(x.id), s, false, false);
            return (
              <li key={x.id}>
                <button type="button" onClick={() => onSwap(x, false)}>
                  <i aria-hidden>{["bodyweight", "pullup_bar", "dip_station", "rings", "band"].includes(x.equipment) ? <PersonStanding /> : <Dumbbell />}</i>
                  <span>
                    <b>{nameOf(x)}</b>
                    <span>{last ? `Last time ${saySets(last.we.sets, x, s)}` : `${kitOf(x)}, new to you`}</span>
                  </span>
                  {!!kg && <em>{fmtW(kg, s)}</em>}
                </button>
              </li>
            );
          })}
          <li>
            <button type="button" onClick={() => setAll(true)}>
              <i aria-hidden>
                <Search />
              </i>
              <span>
                <b>Something else</b>
              </span>
              <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" aria-hidden />
            </button>
          </li>
        </ul>
      )}
    </Dialog>
  );
}
