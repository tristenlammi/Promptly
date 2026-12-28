import type { CSSProperties, ReactNode } from "react";

import { kelvin } from "./colour";

/** Before there's anything to show: the house, what to do, and nothing else. Its windows come on once the home is there. */
export function FirstRun({ title, say, lit, children }: { title: string; say: ReactNode; /** How many of its windows are on. */ lit: number; children?: ReactNode }) {
  const at: [number, number, number][] = [[106, 40, 3000], [62, 40, 2400], [150, 40, 2300], [62, 92, 2700], [150, 92, 3500]];
  return (
    <div className="hm-first">
      <svg className="hm-house" viewBox="0 0 232 160" aria-hidden>
        <path className="wall" d="M34 152V56L116 4l82 52v96z" />
        {at.map(([x, y, k], i) => (
          <g key={i} style={{ "--c": kelvin(k), "--o": i < lit ? 1 : 0 } as CSSProperties}>
            <rect className="halo" x={x - 8} y={y + 10} width="48" height="48" rx="14" style={{ transitionDelay: `${i * 140}ms` }} />
            <rect className="win" x={x} y={y + 18} width="32" height="32" rx="7" />
            <rect className="lamp" x={x} y={y + 18} width="32" height="32" rx="7" style={{ transitionDelay: `${i * 140}ms` }} />
          </g>
        ))}
        <path d="M102 152v-38a6 6 0 0 1 6-6h16a6 6 0 0 1 6 6v38" fill="var(--surface-2)" />
        <path d="M14 152h204" stroke="var(--highlight)" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <h2>{title}</h2>
      <div className="say">{say}</div>
      {children}
    </div>
  );
}
