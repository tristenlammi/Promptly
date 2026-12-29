import type { ReactNode } from "react";

import type { HomeAction, HomeEntity } from "@/api/home";
import { cn } from "@/utils/cn";

/** The small pieces every device's sheet is made of. */

export type Go = (action: HomeAction, value?: unknown, on?: HomeEntity) => void;

/** A switch for a row. The button is the finger-sized target; the track inside it is what you see. */
export function Toggle({ on, label, disabled, onFlip }: { on: boolean; label: string; disabled?: boolean; onFlip: () => void }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onFlip} className="ui-toggle ui-reach"><span className="ui-toggle-track" /></button>;
}

/** One of a few choices. */
export function Seg({ label, options, value, disabled, onPick }: { label: string; options: { value: string; label: string }[]; value: string; disabled?: boolean; onPick: (v: string) => void }) {
  return (
    <div className={cn("hm-seg", options.length > 5 && "many")} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} disabled={disabled} onClick={() => o.value !== value && onPick(o.value)}>
          <span className="hm-cut">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

export function Row({ name, note, lead, onOpen, children, className }: { name: ReactNode; note?: ReactNode; lead?: ReactNode; onOpen?: () => void; children?: ReactNode; className?: string }) {
  const words = (
    <>
      <span className="nm">{name}</span>
      {note && <span className="st">{note}</span>}
    </>
  );
  return (
    <div className={cn("hm-li", className)}>
      {lead}
      {onOpen ? <button type="button" className="hm-grow min-h-11 rounded-lg text-left" onClick={onOpen}>{words}</button> : <div className="hm-grow">{words}</div>}
      {children}
    </div>
  );
}

export function PowerRow({ e, on, dead, label = "Power", note, go }: { e: HomeEntity; on: boolean; dead: boolean; label?: string; note?: string; go: Go }) {
  return (
    <div className="hm-list">
      <Row name={label} note={note}><Toggle on={on} label={e.name} disabled={dead} onFlip={() => go(on ? "turn_off" : "turn_on")} /></Row>
    </div>
  );
}
