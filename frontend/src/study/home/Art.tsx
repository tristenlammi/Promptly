import type { Art as Kind } from "@/api/study";

/* The picture on the first page: what sort of thing today's lesson is, drawn
   from the same pieces the lesson uses. Never its question or its answer. */

const row = <T,>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));

export function Art({ kind }: { kind: Kind | "sheet" }) {
  switch (kind) {
    case "notes":
      return (
        <div className="sh-notes">
          {["C", "D", "E", "F", "G", "A", "B"].map((n, i) => (
            <span key={n} className="st-note" data-on={i % 2 === 0 && i < 5 ? "" : undefined}>
              {n}
            </span>
          ))}
        </div>
      );
    case "bars":
      return (
        <div className="sh-bars">
          {[
            [4, 3, "var(--st-one)"],
            [6, 4, "var(--st-two)"],
            [12, 7, "var(--st-try)"],
          ].map(([n, k, tone], r) => (
            <span key={r} className="sh-bar">
              {row(n as number, (i) => (
                <i key={i} style={i < (k as number) ? { background: tone as string } : undefined} />
              ))}
            </span>
          ))}
        </div>
      );
    case "line":
      return (
        <svg className="sh-svg" viewBox="0 0 360 160" fill="none" stroke="var(--text)" strokeLinecap="round">
          <path d="M20 92H340" strokeWidth="3" />
          {row(13, (i) => (
            <path key={i} d={`M${30 + i * 25} ${i % 4 ? 84 : 76}V${i % 4 ? 100 : 108}`} strokeWidth={i % 4 ? 1.5 : 3} opacity={i % 4 ? 0.4 : 1} />
          ))}
          <path d="M30 92H205" stroke="var(--accent)" strokeWidth="4" />
          <circle cx="205" cy="92" r="17" fill="var(--accent)" stroke="var(--surface)" strokeWidth="5" />
          {[0, 1, 2, 3].map((n) => (
            <text key={n} x={30 + n * 100} y="142" textAnchor="middle" fontSize="20" fontWeight="600" fill="var(--text)" stroke="none">
              {n}
            </text>
          ))}
        </svg>
      );
    case "number":
      return (
        <div className="sh-keys">
          {["7", "8", "9", "4", "5", "6", "1", "2", "3"].map((n) => (
            <span key={n} data-on={n === "5" ? "" : undefined}>
              {n}
            </span>
          ))}
        </div>
      );
    case "words":
      return (
        <svg className="sh-svg" viewBox="0 0 360 180" fill="none">
          <path d="M62 34h150a24 24 0 0 1 24 24v26a24 24 0 0 1-24 24H98l-24 20v-20H62a24 24 0 0 1-24-24V58a24 24 0 0 1 24-24Z" fill="var(--surface)" stroke="var(--border)" strokeWidth="1.5" />
          <path d="M176 82h120a24 24 0 0 1 24 24v22a24 24 0 0 1-24 24h-10v18l-22-18h-88a24 24 0 0 1-24-24v-22a24 24 0 0 1 24-24Z" fill="var(--accent)" />
          <g strokeWidth="9" strokeLinecap="round">
            <path d="M68 62h70M154 62h44M68 82h52" stroke="var(--active)" />
            <path d="M182 108h52M250 108h38M182 127h76" stroke="var(--on-accent)" opacity="0.75" />
          </g>
        </svg>
      );
    case "code":
      return (
        <svg className="sh-svg" viewBox="0 0 360 180" fill="none" strokeLinecap="round" strokeWidth="10">
          <rect x="50" y="18" width="260" height="190" rx="18" fill="var(--surface)" stroke="var(--border)" strokeWidth="1.5" />
          <g stroke="var(--active)">
            <path d="M78 52h58M156 52h92M98 80h84M98 136h112M78 164h34" />
          </g>
          <path d="M98 108h48M166 108h76" stroke="var(--accent)" />
        </svg>
      );
    case "sheet":
      return (
        <div className="sh-paper">
          {[88, 64, 76, 52].map((w, i) => (
            <span key={i}>
              <b>{i + 1}</b>
              <i style={{ width: `${w}%` }} />
            </span>
          ))}
        </div>
      );
    default:
      // Small steps, and the one to take now.
      return (
        <svg className="sh-svg" viewBox="0 0 360 180" fill="none">
          {[
            [40, 112],
            [112, 84],
            [184, 56],
            [256, 28],
          ].map(([x, y], i) => (
            <rect key={i} x={x} y={y} width="64" height={200 - y} rx="14" fill={i === 1 ? "var(--accent)" : "var(--surface)"} stroke={i === 1 ? "none" : "var(--border)"} strokeWidth="1.5" />
          ))}
          <path d="m66 132 5 5 9-10" stroke="var(--text-muted)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
  }
}
