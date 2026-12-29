import { useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import type { ItemHandle } from "@/items/useItem";
import { addDays, parseDay } from "@/items/ui";

import { useTrends } from "./api";
import { energy, fmtEnergy, fmtWeight, meals, weightOut } from "./lib";
import { NumberRow } from "./Sheets";
import { WeighInSheet } from "./Trends";
import type { MealsData, WeighIn } from "./types";
import { weekOf, weekWords, type Week } from "./week";

/** Seven days as bars, the target a dashed line across. A bar opens its day. */
function WeekBars({ w, item, today, onDay }: { w: Week; item: ItemHandle<MealsData>; today: string; onDay: (d: string) => void }) {
  const s = meals(item.data).settings;
  const top = Math.max(...w.days.map((d) => Math.max(d.kcal ?? 0, d.target)), 1) * 1.06;
  return (
    <div className="mc-week">
      {w.days.map((d) => {
        const name = parseDay(d.d).toLocaleDateString(undefined, { weekday: "long" });
        return (
          <button key={d.d} type="button" onClick={() => onDay(d.d)} aria-label={`${name}: ${d.kcal === null ? "nothing written down" : `${fmtEnergy(d.kcal, s)} of ${fmtEnergy(d.target, s)}`}`}>
            <span className="mc-week-n">{d.kcal === null ? "" : fmtEnergy(d.kcal, s)}</span>
            <span className="mc-week-bar">
              <i style={{ height: `${((d.kcal ?? 0) / top) * 100}%` }} data-today={d.d === today || undefined} />
              <u style={{ bottom: `${(d.target / top) * 100}%` }} />
            </span>
            <span>{parseDay(d.d).toLocaleDateString(undefined, { weekday: "short" })}</span>
          </button>
        );
      })}
    </div>
  );
}

function WeightLine({ points }: { points: WeighIn[] }) {
  const W = 600;
  const H = 110;
  const t = points.map((p) => parseDay(p.date).getTime());
  const kg = points.map((p) => p.kg);
  const [t0, t1] = [t[0], t[t.length - 1]];
  const lo = Math.min(...kg);
  const span = Math.max(Math.max(...kg) - lo, 0.8);
  const xy = points.map((_, i) => [((t[i] - t0) / Math.max(1, t1 - t0)) * (W - 10) + 2, H - 10 - ((kg[i] - lo) / span) * (H - 22)] as const);
  const last = xy[xy.length - 1];
  return (
    <svg className="mc-weight" viewBox={`0 0 ${W} ${H}`} aria-hidden>
      <polyline points={xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")} fill="none" stroke="var(--text-muted)" strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={last[0]} cy={last[1]} r={5} fill="var(--accent)" />
    </svg>
  );
}

/** One sentence about the week, then what it's made of. */
export function Progress({ item, today, onDay, onMore, onTargets }: { item: ItemHandle<MealsData>; today: string; onDay: (d: string) => void; onMore: () => void; onTargets: () => void }) {
  const data = meals(item.data);
  const { settings: s, targets: t } = data;
  const [weighing, setWeighing] = useState(false);
  const w = useMemo(() => weekOf(item.data, today), [item.data, today]);
  const words = weekWords(w, item.data);
  const trends = useTrends(item.fileId, item.revision, 90).data;

  const weight = useMemo(() => {
    const from = addDays(today, -60);
    const line = (trends?.trend ?? []).filter((x) => x.date >= from);
    if (line.length < 2) return null;
    const by = Math.round((weightOut(line[line.length - 1].kg, s) - weightOut(line[0].kg, s)) * 10) / 10;
    const since = parseDay(line[0].date).toLocaleDateString(undefined, { day: "numeric", month: "long" });
    return { line, says: Math.abs(by) < 0.3 ? `the same as on ${since}` : `${by < 0 ? "down" : "up"} ${Math.abs(by).toLocaleString()} since ${since}` };
  }, [trends, today, s]);
  const now = trends?.weights[trends.weights.length - 1];
  const uses = trends?.tdee.adaptive_tdee ? `Your weight and what you eat say you use about ${fmtEnergy(Math.round(trends.tdee.adaptive_tdee / 10) * 10, s)} a day.` : "";

  return (
    <div className="mc-scroll promptly-scroll">
      <div className="mc-page">
        <div className="mc-hd">
          <h1>This week</h1>
        </div>
        <p className="mc-lead">
          <b>{words.first}</b> {words.rest}
        </p>
        {words.care && <p className="mc-kind">{words.care}</p>}
        <WeekBars w={w} item={item} today={today} onDay={onDay} />
        {w.avg && (
          <section>
            <h2>On an average day</h2>
            <NumberRow name="Protein" m="protein" value={w.avg.protein} of={w.of.protein} unit="g" />
            <NumberRow name="Carbs" m="carbs" value={w.avg.carbs} of={w.of.carbs} unit="g" />
            <NumberRow name="Fat" m="fat" value={w.avg.fat} of={w.of.fat} unit="g" />
          </section>
        )}
        <section>
          <div className="mc-own-head">
            <h2>Weight</h2>
            {item.canEdit && (
              <Button size="sm" variant="ghost" onClick={() => setWeighing(true)}>
                Weigh in
              </Button>
            )}
          </div>
          {now ? (
            <p className="mc-sub">
              <b>{fmtWeight(now.kg, s)}</b>
              {weight ? ` ${weight.says}` : ""}
              {trends?.health_item ? `${weight ? "," : ""} from Body and Health` : ""}
            </p>
          ) : (
            <p className="mc-sub">Weigh in now and then, here or in Body and Health, and its line shows up.</p>
          )}
          {weight && <WeightLine points={weight.line} />}
        </section>
        <section>
          <div className="mc-own-head">
            <h2>Targets</h2>
            {item.canEdit && (
              <Button size="sm" variant="ghost" onClick={onTargets}>
                Change
              </Button>
            )}
          </div>
          <p className="mc-sub">
            {Math.round(energy(t.kcal, s)).toLocaleString()} {s.energy_unit === "kJ" ? "kilojoules" : "calories"}, with {Math.round(t.protein)} g protein, {Math.round(t.carbs)} g carbs and {Math.round(t.fat)} g fat. {uses}
          </p>
        </section>
        <Button variant="ghost" className="-ml-3 mt-6" onClick={onMore}>
          All the numbers
        </Button>
      </div>
      <WeighInSheet open={weighing} onClose={() => setWeighing(false)} item={item} />
    </div>
  );
}
