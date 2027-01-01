import { CalendarSearch, Check } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/shared/Button";
import { Field, TextInput } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { Popover } from "@/components/shared/Popover";

import { customRange, PRESETS, type DateRange } from "./dates";

/** Only the chats of a certain time: one of a few, or from and to. */
export function DateFilter({ value, onChange }: { value: DateRange | null; onChange: (range: DateRange | null) => void }) {
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const own = (a: string, b: string) => {
    setFrom(a);
    setTo(b);
    onChange(customRange(a, b));
  };
  const pick = (range: DateRange | null) => {
    setFrom("");
    setTo("");
    onChange(range);
    setOpen(false);
  };
  return (
    <>
      <IconButton ref={setButton} label="Your chats by date" icon={CalendarSearch} active={!!value} aria-expanded={open} onClick={() => setOpen((o) => !o)} />
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} placement="top-end" className="w-60 p-1.5" role="dialog" aria-label="Your chats by date">
        {PRESETS.map((p) => (
          <button key={p.key} type="button" className="ui-menu-row w-full" onClick={() => pick(p.build())}>
            <span className="flex-1">{p.label}</span>
            {value?.label === p.label && <Check className="h-4 w-4" aria-hidden />}
          </button>
        ))}
        <div className="grid grid-cols-2 gap-2 px-2 pb-2 pt-1.5">
          <Field label="From">
            <TextInput type="date" value={from} max={to || undefined} onChange={(e) => own(e.target.value, to)} className="!px-2" />
          </Field>
          <Field label="To">
            <TextInput type="date" value={to} min={from || undefined} onChange={(e) => own(from, e.target.value)} className="!px-2" />
          </Field>
        </div>
        {value && (
          <Button size="sm" variant="ghost" onClick={() => pick(null)}>
            Any time
          </Button>
        )}
      </Popover>
    </>
  );
}
