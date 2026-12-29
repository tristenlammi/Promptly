import { Minus, Plus } from "lucide-react";
import { useEffect, useState } from "react";

/** A small number with − and +, to type in as well. It saves when you leave
 *  it, not with every key: a cleared box isn't the smallest number. */
export function Few({ label, value, onChange, min = 1, max = 99, step = 1, disabled, quiet }: { label: string; value: number | null; onChange: (v: number | null) => void; min?: number; max?: number; step?: number; disabled?: boolean; /** What an empty one means; else it can't be empty. */ quiet?: string }) {
  const [text, setText] = useState(value == null ? "" : String(value));
  useEffect(() => setText(value == null ? "" : String(value)), [value]);
  const to = (n: number) => onChange(Math.min(max, Math.max(min, +n.toFixed(2))));
  const leave = () => {
    const n = parseFloat(text.replace(",", "."));
    if (!text.trim() && quiet !== undefined) return value !== null && onChange(null);
    if (Number.isFinite(n) && n !== value) to(n);
    setText(value == null ? "" : String(value));
  };
  return (
    <div className="wk-few">
      <span>{label}</span>
      <div>
        <button type="button" aria-label={`${label}: less`} disabled={disabled || (value ?? min) <= min} onClick={() => to((value ?? min) - step)}>
          <Minus />
        </button>
        <input aria-label={label} inputMode="decimal" disabled={disabled} value={text} placeholder={quiet} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} onBlur={leave} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
        <button type="button" aria-label={`${label}: more`} disabled={disabled || (value ?? min) >= max} onClick={() => to((value ?? min) + step)}>
          <Plus />
        </button>
      </div>
    </div>
  );
}
