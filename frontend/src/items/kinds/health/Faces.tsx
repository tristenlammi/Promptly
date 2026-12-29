import { Face, MOUTH } from "./Face";
import { SCALE_WORDS } from "./metrics";

/* Five faces with one line, for how somebody feels, slept, or has energy. */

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
