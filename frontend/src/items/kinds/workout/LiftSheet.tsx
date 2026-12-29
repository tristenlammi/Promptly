import { useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Segmented } from "@/components/shared/Segmented";
import { addDays, todayISO } from "@/items/ui";

import type { Ctx } from "./ctx";
import { Chart, type Dot } from "./Line";
import { strength } from "./going";
import { kitOf, musclesOf, nameOf, sayDay, saySets, sayTime, sayFar } from "./say";
import { fmtRecord, fmtW, isHard, nextLoad, PR_LABEL, sessionStats, type RecordKind } from "./science";
import type { WorkoutData } from "./types";

type Metric = "best" | "top" | "volume";

/** One exercise over time: where it stands, and one tap further the numbers. */
export function LiftSheet({ id, onClose, data, ctx, onWorkout, onAsk }: { id: string | null; onClose: () => void; data: WorkoutData; ctx: Ctx; onWorkout: (id: string) => void; onAsk?: (text: string) => void }) {
  const [months, setMonths] = useState<"3" | "12" | "all">("3");
  const [metric, setMetric] = useState<Metric>("top");
  const [more, setMore] = useState(false);
  const s = data.settings;
  const ex = id ? ctx.lib.get(id) : null;
  const all = useMemo(() => (id ? (ctx.hist.get(id) ?? []).filter((h) => h.we.sets.some(isHard)) : []), [ctx, id]);
  if (!ex) return <Dialog open={false} onClose={onClose} />;
  const from = months === "all" ? "" : addDays(todayISO(), months === "3" ? -91 : -365);
  const inside = all.filter((h) => h.workout.date >= from);
  const list = inside.length >= 2 ? inside : all;
  const lifted = ex.log === "weight_reps";
  const show = (y: number) => (lifted ? fmtW(Math.round(y * 10) / 10, s) : ex.log === "duration" ? sayTime(Math.round(y)) : ex.log === "distance" ? sayFar(y) : `${y} reps`);
  const dots = list
    .map((h): Dot => {
      const st = sessionStats(h.we, ex, s);
      return { day: h.workout.date, say: `${sayDay(h.workout.date)}: ${saySets(h.we.sets, ex, s)}`, y: (lifted && metric === "top" ? st.topKg : lifted && metric === "volume" ? st.volume : strength(h, ex, s)) ?? 0 };
    })
    .filter((d) => d.y > 0);
  const rec = ctx.records.get(ex.id) ?? {};
  const rx = all.at(-1)?.we.rx;
  const next = lifted && all.length ? nextLoad(ex, rx?.reps_min ?? 6, rx?.reps_max ?? 10, all, s, false).kg : null;
  const heaviest = Math.max(0, ...all.flatMap((h) => h.we.sets.filter(isHard).map((x) => x.kg ?? 0)));
  const facts = (
    lifted
      ? [
          ["Heaviest", heaviest ? fmtW(heaviest, s) : ""],
          ["Could probably lift once", rec.e1rm ? fmtW(Math.round(rec.e1rm.value), s) : ""],
          ["Next time", next ? fmtW(next, s) : ""],
        ]
      : [["Best so far", dots.length ? show(Math.max(...all.map((h) => strength(h, ex, s)))) : ""]]
  ).filter(([, v]) => v);
  return (
    <Dialog open={!!id} onClose={onClose} title={nameOf(ex)} description={[kitOf(ex), ex.primary.length ? `for ${musclesOf(ex.primary)}` : ""].filter(Boolean).join(", ")} size="lg">
      <div className="flex flex-col gap-5">
        {all.length > 1 && (
          <Segmented
            label="How far back"
            value={months}
            onChange={setMonths}
            options={[
              { value: "3", label: "3 months" },
              { value: "12", label: "A year" },
              { value: "all", label: "All" },
            ]}
            className="w-full"
          />
        )}
        {dots.length > 1 ? <Chart dots={dots} show={show} label={`${nameOf(ex)}, ${dots.length} times`} /> : <p className="text-[var(--text-muted)]">{all.length ? "Done once so far. From the second time on there's a line here." : "Not done yet."}</p>}
        {lifted && dots.length > 1 && <p className="ui-small -mt-3">{{ top: "The heaviest you lifted, each time.", best: "What you could probably lift once, from what you lifted each time.", volume: "All the weight you moved, each time." }[metric]}</p>}
        <dl className="wk-facts wk-facts-top">
          {facts.map(([a, b]) => (
            <div key={a}>
              <dt>{a}</dt>
              <dd>{b}</dd>
            </div>
          ))}
        </dl>
        {s.show_tips && (ex.tips?.length ?? 0) > 0 && (
          <section>
            <h3 className="wk-h">How to do it</h3>
            <ol className="wk-tips">
              {ex.tips!.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ol>
          </section>
        )}
        <div className="flex flex-wrap gap-2">
          <Button aria-expanded={more} onClick={() => (setMore(!more), setMetric("top"))}>
            {more ? "Fewer numbers" : "All the numbers"}
          </Button>
          {onAsk && (
            <Button variant="ghost" onClick={() => onAsk(`How is my ${nameOf(ex).toLowerCase()} going?`)}>
              Ask about it
            </Button>
          )}
        </div>
        {more && (
          <>
            {lifted && (
              <Segmented
                label="What the line shows"
                value={metric}
                onChange={setMetric}
                options={[
                  { value: "top", label: "Heaviest" },
                  { value: "best", label: "Estimated 1RM" },
                  { value: "volume", label: "Volume" },
                ]}
                className="w-full"
              />
            )}
            <dl className="wk-facts wk-facts-top">
              {(Object.keys(rec) as RecordKind[]).map((k) => (
                <div key={k}>
                  <dt>
                    {PR_LABEL[k]}, {sayDay(rec[k]!.date)}
                  </dt>
                  <dd>{fmtRecord(k, rec[k]!.value, s)}</dd>
                </div>
              ))}
            </dl>
            <section>
              <h3 className="wk-h">Each time</h3>
              <ul className="wk-list">
                {[...all]
                  .reverse()
                  .slice(0, 40)
                  .map((h) => (
                    <li key={h.workout.id + h.we.id}>
                      <div>
                        <button type="button" onClick={() => onWorkout(h.workout.id)}>
                          <span className="min-w-0 flex-1">
                            <b>{saySets(h.we.sets, ex, s)}</b>
                            <span>{sayDay(h.workout.date)}</span>
                          </span>
                          {lifted && <span className="wk-w">{fmtW(Math.round((sessionStats(h.we, ex, s).e1rm ?? 0) * 10) / 10, s)}</span>}
                        </button>
                      </div>
                    </li>
                  ))}
              </ul>
            </section>
          </>
        )}
      </div>
    </Dialog>
  );
}
