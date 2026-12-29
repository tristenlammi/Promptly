import { ChefHat, Sparkles } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";

import { ItemButton, TextInput, fmtNum } from "@/items/ui";
import { cn } from "@/utils/cn";

import { MICROS, energy, } from "./lib";
import type { Food, Nutrients, Settings } from "./types";

/* Shared bits for the Meals & Macros views. */

type DayTargets = { kcal: number; protein: number; carbs: number; fat: number; fibre: number; sodium: number; sugar: number | null; water_ml: number };

const noon = (d: string) => new Date(`${d}T12:00:00`);

/** Daily intake as bars against a dashed target line — reads better than a
 *  wiggly line for "did I hit it each day" (MacroFactor's intake chart).
 *  Calorie bars turn amber when >10% over; unlogged days leave a gap. */
export function IntakeBars({
  rows,
  height = 180,
  unit,
  color = "var(--item-accent)",
}: {
  rows: { d: string; v: number | null; target: number }[];
  height?: number;
  unit: string;
  color?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...rows.map((r) => Math.max(r.v ?? 0, r.target))) * 1.08;
  const n = rows.length || 1;
  const bw = 100 / n;
  const ticks = niceTicks(max);
  const labelEvery = Math.ceil(n / 7);
  const h = hover !== null ? rows[hover] : null;
  const y = (v: number) => 100 - (v / max) * 100;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex gap-2" style={{ height }}>
        <div className="relative w-8 shrink-0 text-right text-[10px] tabular-nums text-[var(--text-muted)]">
          {ticks.map((t) => (
            <span key={t} className="absolute right-0 -translate-y-1/2" style={{ top: `${y(t)}%` }}>
              {t >= 1000 ? `${(t / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })}k` : t}
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1" onMouseLeave={() => setHover(null)}>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>
            {ticks.map((t) => (
              <line key={t} x1={0} x2={100} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            ))}
            {rows.map((r, i) =>
              r.v ? (
                <rect
                  key={r.d}
                  x={i * bw + bw * 0.17}
                  width={bw * 0.66}
                  y={y(r.v)}
                  height={100 - y(r.v)}
                  fill={color}
                  opacity={hover === null || hover === i ? 0.9 : 0.4}
                />
              ) : null,
            )}
            <polyline
              points={rows.map((r, i) => `${i * bw + bw / 2},${y(r.target)}`).join(" ")}
              fill="none"
              stroke="var(--text)"
              strokeOpacity={0.55}
              strokeWidth={1.5}
              strokeDasharray="5 4"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <div className="absolute inset-0 flex">
            {rows.map((r, i) => (
              <button key={r.d} type="button" tabIndex={-1} aria-hidden className="h-full flex-1" onMouseEnter={() => setHover(i)} onClick={() => setHover(hover === i ? null : i)} />
            ))}
          </div>
          {h && (
            <div
              className="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs shadow-[var(--shadow-md)]"
              style={{ left: `${Math.min(82, Math.max(18, ((hover! + 0.5) / n) * 100))}%` }}
            >
              <div className="text-[var(--text-muted)]">{noon(h.d).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}</div>
              <div className="font-semibold tabular-nums text-[var(--text)]">
                {h.v ? `${Math.round(h.v).toLocaleString()} ${unit}` : "Not logged"}
                <span className="font-normal text-[var(--text-muted)]"> / {Math.round(h.target).toLocaleString()}</span>
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="ml-10 flex text-[10px] tabular-nums text-[var(--text-muted)]">
        {rows.map((r, i) => (
          <span key={r.d} className="flex-1 text-center">
            {(n - 1 - i) % labelEvery === 0 ? (n <= 7 ? noon(r.d).toLocaleDateString(undefined, { weekday: "short" }) : Number(r.d.slice(8))) : ""}
          </span>
        ))}
      </div>
    </div>
  );
}

function niceTicks(max: number): number[] {
  const raw = max / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((x) => x >= raw) ?? raw;
  const out: number[] = [];
  for (let t = 0; t <= max; t += step) out.push(Math.round(t));
  return out;
}

/** A nutrition-label style breakdown with % of target / daily value. */
export function NutrientTable({
  n,
  tgt,
  settings,
  showMicros = true,
  coverage,
}: {
  n: Nutrients;
  tgt?: DayTargets;
  settings: Settings;
  showMicros?: boolean;
  /** For a day: how many foods carried vitamin/mineral data. */
  coverage?: { withMicros: number; of: number };
}) {
  const row = (label: ReactNode, value: string, ratio: number | null, opts: { sub?: boolean; limit?: boolean } = {}) => (
    <div className={cn("flex items-center gap-3 py-1.5", opts.sub && "pl-4")}>
      <span className={cn("min-w-0 flex-1 truncate text-sm", opts.sub ? "text-[var(--text-muted)]" : "font-medium text-[var(--text)]")}>{label}</span>
      <span className="text-sm tabular-nums text-[var(--text)]">{value}</span>
      <span
        className={cn(
          "w-12 text-right text-xs tabular-nums",
          "text-[var(--text-muted)]",
        )}
      >
        {ratio === null ? "" : `${Math.round(ratio * 100)}%`}
      </span>
    </div>
  );
  const micros = Object.entries(MICROS).filter(([k]) => (n.micros?.[k] ?? 0) > 0);
  const partial = coverage && coverage.of > 0 && coverage.withMicros < coverage.of;
  return (
    <div className="divide-y divide-[var(--border)]">
      {row("Energy", `${fmtNum(Math.round(energy(n.kcal, settings)))} ${settings.energy_unit}`, tgt ? n.kcal / (tgt.kcal || 1) : null)}
      {row("Protein", `${fmtNum(n.protein, 1)} g`, tgt ? n.protein / (tgt.protein || 1) : null)}
      {row("Carbohydrate", `${fmtNum(n.carbs, 1)} g`, tgt ? n.carbs / (tgt.carbs || 1) : null)}
      {row("Sugars", `${fmtNum(n.sugar, 1)} g`, tgt?.sugar ? n.sugar / tgt.sugar : null, { sub: true, limit: true })}
      {row("Fibre", `${fmtNum(n.fibre, 1)} g`, tgt ? n.fibre / (tgt.fibre || 1) : null, { sub: true })}
      {row("Fat", `${fmtNum(n.fat, 1)} g`, tgt ? n.fat / (tgt.fat || 1) : null)}
      {row("Saturated", `${fmtNum(n.sat_fat, 1)} g`, tgt ? n.sat_fat / Math.max(1, (tgt.kcal * 0.1) / 9) : null, { sub: true, limit: true })}
      {row("Sodium", `${fmtNum(n.sodium)} mg`, tgt ? n.sodium / (tgt.sodium || 2300) : null, { limit: true })}
      {showMicros && partial && micros.length > 0 && (
        <p className="py-2 text-xs text-[var(--text-muted)]" role="note">
          Vitamins & minerals below are from {coverage.withMicros} of {coverage.of} foods — the rest didn't list them, so the real totals are higher.
        </p>
      )}
      {showMicros &&
        micros.map(([k, m]) => row(m.label, `${fmtNum(n.micros[k], m.unit === "g" ? 1 : 0)} ${m.unit}`, m.dv && tgt ? n.micros[k] / m.dv : null, { limit: m.limit }))}
      {showMicros && micros.length === 0 && (
        <p className="py-2 text-xs text-[var(--text-muted)]">
          {coverage && coverage.of > 0 ? "None of these foods list vitamins or minerals" : "No micronutrient data yet"} — built-in foods carry the main ones; packaged foods only what their label gives.
        </p>
      )}
    </div>
  );
}

export function EstBadge() {
  return (
    <span
      title="Estimated nutrition"
      className="shrink-0 rounded-md bg-[var(--surface-2)] px-1.5 py-px text-[11px] font-medium text-[var(--text-muted)]"
    >
      a guess
    </span>
  );
}

/** Marks a food that's one of the person's recipes. */
export function RecipeBadge() {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--surface-2)] px-1.5 py-px text-[11px] font-medium text-[var(--text-muted)]">
      <ChefHat className="h-3 w-3" aria-hidden /> Recipe
    </span>
  );
}

/** A recipe with no nutrition saved: say so, and offer to work it out in
 *  Recipes, where it's kept with the recipe. */
export function RecipeUnknown({ food }: { food: Food }) {
  const navigate = useNavigate();
  const r = food.recipe!;
  return (
    <div className="flex flex-col items-start gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <p className="text-sm text-[var(--text)]">
        This recipe has no nutrition saved, so it can't be logged with real numbers yet.
        {r.can_edit ? " Ask can estimate it from the ingredients and save it with the recipe." : " Whoever shared it can add it."}
      </p>
      <div className="flex flex-wrap gap-2">
        {r.can_edit && (
          <ItemButton variant="primary" size="sm" icon={<Sparkles className="h-4 w-4" />} onClick={() => navigate(r.href, { state: { estimateNutrition: true } })}>
            Estimate nutrition
          </ItemButton>
        )}
        <ItemButton size="sm" onClick={() => navigate(r.href)}>
          Open recipe
        </ItemButton>
      </div>
    </div>
  );
}

/** A number input that lets you type freely (commas, a trailing dot). */
export function NumberInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  className,
  allowEmpty,
  suffix,
}: {
  value: number | null | undefined;
  onChange: (v: number | null) => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  allowEmpty?: boolean;
  suffix?: string;
}) {
  const [text, setText] = useState(value === null || value === undefined ? "" : String(value));
  useEffect(() => {
    const parsed = parseFloat(text.replace(",", "."));
    if ((value ?? null) !== (Number.isFinite(parsed) ? parsed : null)) setText(value === null || value === undefined ? "" : String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <div className={cn("relative", className)}>
      <TextInput
        inputMode="decimal"
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={text}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          const t = e.target.value.replace(/[^\d.,-]/g, "");
          setText(t);
          const n = parseFloat(t.replace(",", "."));
          if (Number.isFinite(n)) onChange(n);
          else if (t === "" && allowEmpty) onChange(null);
        }}
        className={cn("tabular-nums", suffix && "pr-12")}
      />
      {suffix && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[var(--text-muted)]">{suffix}</span>}
    </div>
  );
}
