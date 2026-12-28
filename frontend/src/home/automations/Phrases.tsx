import { AudioLines, Plus, X } from "lucide-react";
import { useState } from "react";

/**
 * What you say to run it: the way most automations are started, so it is
 * drawn as what it is, words in quotes, and changed right where it's shown.
 */
export function Phrases({ value, canEdit, onChange, busy, silent }: { value: string[]; canEdit: boolean; /** It opens something, and nobody has let it be started by voice: these don't do anything yet. */ silent?: boolean; onChange: (phrases: string[]) => void; busy?: boolean }) {
  const [text, setText] = useState("");
  const add = () => {
    const one = text.trim().replace(/\s+/g, " ");
    setText("");
    if (one && !value.some((p) => p.toLowerCase() === one.toLowerCase())) onChange([...value, one]);
  };
  return (
    <div className="hm">
      {value.length > 0 && (
        <ul className="mb-2 flex flex-col gap-1.5" aria-label="Phrases">
          {value.map((p) => (
            <li key={p} className="flex min-h-12 items-center gap-2.5 rounded-2xl bg-[var(--highlight-soft)] pl-3.5 pr-1">
              <AudioLines className="h-[18px] w-[18px] shrink-0 text-[var(--text-muted)]" aria-hidden />
              <span className="hm-grow py-2 text-[15px] font-medium">“{p}”</span>
              {canEdit && <button type="button" className="hm-rb plain" aria-label={`Remove the phrase ${p}`} disabled={busy} onClick={() => onChange(value.filter((x) => x !== p))}><X className="h-4 w-4 text-[var(--text-muted)]" aria-hidden /></button>}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <label htmlFor="auto-phrase" className="sr-only">A phrase</label>
          <input id="auto-phrase" className="hm-field !w-auto min-w-0 flex-1" value={text} maxLength={80} placeholder={value.length ? "Another way to say it" : "Movie time"} autoComplete="off" onChange={(e) => setText(e.target.value)} />
          <button type="submit" className="hm-btn !min-h-12 !rounded-2xl !px-4" disabled={!text.trim() || busy}><Plus className="h-[18px] w-[18px]" aria-hidden />Add</button>
        </form>
      )}
      {!canEdit && value.length === 0 && <p className="hm-muted">Nobody has given it a phrase yet.</p>}
      {silent ? (
        <p role="note" className="mt-2 text-[13px]">{value.length > 0 ? "Saying this won't work yet. " : ""}It unlocks or opens something, so it can't be started by voice until you turn that on.</p>
      ) : (
        <p className="hm-muted mt-2 text-[13px]">Say it to the assistant, out loud or typed. Anyone in this home can.</p>
      )}
    </div>
  );
}
