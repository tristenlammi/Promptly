import { SCALE_WORDS } from "./metrics";

/* Five faces with one line, for how somebody feels, slept, or has energy. */

const MOUTH = ["M8 16.5s1.5-3 4-3 4 3 4 3", "M8.5 16s1.2-1.6 3.5-1.6 3.5 1.6 3.5 1.6", "M8.5 15h7", "M8 14s1.5 2 4 2 4-2 4-2", "M7.5 13.5s1 4 4.5 4 4.5-4 4.5-4z"];

export function Face({ value, size = 32 }: { value: number; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="10" />
      <path d={`${MOUTH[Math.min(5, Math.max(1, Math.round(value))) - 1]}M9 9.2h.01M15 9.2h.01`} />
    </svg>
  );
}

export function Faces({ value, onChange, label, words = SCALE_WORDS }: { value: number | null; onChange: (v: number) => void; label: string; words?: string[] }) {
  return (
    <div role="group" aria-label={label} className="he-faces">
      {MOUTH.map((_, i) => (
        <button key={i} type="button" aria-pressed={value === i + 1} onClick={() => onChange(i + 1)}>
          <Face value={i + 1} />
          {words[i]}
        </button>
      ))}
    </div>
  );
}
