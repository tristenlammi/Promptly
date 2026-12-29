import { useEffect, useState } from "react";

import { type Strength, strengthOf } from "../core/strength";

const COLOUR = ["var(--danger)", "var(--danger)", "var(--warning)", "var(--success-fill)", "var(--success-fill)"];

export function StrengthMeter({ password, inputs }: { password: string; inputs?: string[] }) {
  const [s, setS] = useState<Strength | null>(null);
  useEffect(() => {
    let live = true;
    if (!password) {
      setS(null);
      return;
    }
    void strengthOf(password, inputs).then((r) => live && setS(r));
    return () => {
      live = false;
    };
  }, [password, inputs]);
  if (!s) return null;
  return (
    <div className="grid gap-1.5" data-testid="strength">
      <div className="pw-strength" aria-hidden>
        <span style={{ transform: `scaleX(${Math.max(1, s.score) / 4})`, background: COLOUR[s.score] }} />
      </div>
      <p className="ui-small">
        {s.label}
        {s.crackTime ? `. Guessing it would take about ${s.crackTime}.` : ""} {s.warning}
      </p>
    </div>
  );
}
