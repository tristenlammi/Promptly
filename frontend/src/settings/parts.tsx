import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties, type InputHTMLAttributes, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { Select, TextInput } from "@/components/shared/Field";
import { List } from "@/components/shared/ListRow";
import { Section } from "@/components/shared/Section";
import { Segmented, type Segment } from "@/components/shared/Segmented";
import { ToggleRow } from "@/components/shared/Toggle";
import { cn } from "@/utils/cn";

import "./settings.css";

/*
 * What every page of Settings is built from. ``at`` is the setting's name in
 * ``all.ts``: the search leads to it, and ``settings.test.ts`` checks that each
 * one named there stands on a page.
 */

export const anchor = (at: string) => `set-${at}`;

/** Settings that belong together: a name, and rows on one card. */
export function Rows({ title, hint, action, children, className }: { title?: string; hint?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Section title={title} hint={hint} action={action} className={className}>
      <List label={title}>{children}</List>
    </Section>
  );
}

/** One setting: its name, a line when it needs one, and its control at the
 *  end (below, where there is no room, or with ``under``). */
export function Row({ at, title, detail, leading, under, children, className }: { at?: string; title: ReactNode; detail?: ReactNode; leading?: ReactNode; under?: boolean; children?: ReactNode; className?: string }) {
  return (
    <div id={at && anchor(at)} data-two={detail ? "" : undefined} data-under={under ? "" : undefined} className={cn("ui-row set-row", className)}>
      {leading && <span className="flex shrink-0 items-center text-[var(--text-muted)]">{leading}</span>}
      <span className="set-words">
        <span className="ui-row-title block">{title}</span>
        {detail && <span className="ui-row-second block">{detail}</span>}
      </span>
      {children}
    </div>
  );
}

/** On or off. */
export function Switch({ at, ...rest }: { at?: string; title: string; detail?: ReactNode; leading?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div id={at && anchor(at)}>
      <ToggleRow {...rest} />
    </div>
  );
}

/** One of a few. */
export function Choice<V extends string>({ at, title, detail, value, onChange, options, under }: { at?: string; title: string; detail?: ReactNode; value: V; onChange: (v: V) => void; options: Segment<V>[]; under?: boolean }) {
  return (
    <Row at={at} title={title} detail={detail} under={under}>
      <Segmented label={title} value={value} onChange={onChange} options={options} />
    </Row>
  );
}

/** Leads to another page. */
export function Go({ at, to, title, detail, leading, value, onClick }: { at?: string; to?: string; title: ReactNode; detail?: ReactNode; leading?: ReactNode; value?: ReactNode; onClick?: () => void }) {
  const inside = (
    <>
      {leading && <span className="flex shrink-0 items-center text-[var(--text-muted)]">{leading}</span>}
      <span className="min-w-0 flex-1">
        <span className="ui-row-title block">{title}</span>
        {detail && <span className="ui-row-second block">{detail}</span>}
      </span>
      {value && <span className="ui-row-right">{value}</span>}
      <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-subtle)]" aria-hidden />
    </>
  );
  const own = { id: at && anchor(at), className: "ui-row", "data-two": detail ? "" : undefined };
  return to ? (
    <Link to={to} {...own} onClick={onClick}>
      {inside}
    </Link>
  ) : (
    <button type="button" {...own} onClick={onClick}>
      {inside}
    </button>
  );
}

/** What nobody has to set. Closed until asked for, or until the search leads
 *  to something in it. */
export function More({ children, label = "More" }: { children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div data-more={open ? "open" : "closed"} className="flex flex-col gap-4">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className="set-more">
        {label}
        <ChevronDown className="h-4 w-4" aria-hidden />
      </button>
      <div id={id} hidden={!open} className={cn("flex-col gap-7", open ? "motion-fade-in flex" : "hidden")}>
        {children}
      </div>
    </div>
  );
}

/** One of many: a list that drops down. */
export function Pick({ at, title, detail, value, onChange, disabled, children, under }: { at?: string; title: string; detail?: ReactNode; value: string; onChange: (v: string) => void; disabled?: boolean; children: ReactNode; under?: boolean }) {
  return (
    <Row at={at} title={title} detail={detail} under={under}>
      <Select aria-label={title} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {children}
      </Select>
    </Row>
  );
}

/** Words or a number, saved when you leave the field or press Enter. */
export function Words({
  at,
  title,
  detail,
  value,
  onSave,
  wide,
  ...input
}: {
  at?: string;
  title: string;
  detail?: ReactNode;
  value: string;
  /** ``false`` puts back what was there. */
  onSave: (v: string) => Promise<boolean | void> | boolean | void;
  /** The field below the name, over the whole width. */
  wide?: boolean;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "title">) {
  const [now, setNow] = useState(value);
  const [saved, setSaved] = useState(false);
  const was = useRef(value);
  useEffect(() => {
    was.current = value;
    setNow(value);
  }, [value]);
  useEffect(() => {
    if (!saved) return;
    const t = window.setTimeout(() => setSaved(false), 1800);
    return () => window.clearTimeout(t);
  }, [saved]);
  const save = async () => {
    const next = now.trim();
    if (next === was.current) return setNow(next);
    const before = was.current;
    was.current = next;
    if ((await onSave(next)) === false) {
      was.current = before;
      setNow(before);
    } else setSaved(true);
  };
  return (
    <Row at={at} title={title} detail={detail} under={wide}>
      <span className={cn("relative flex items-center", wide ? "w-full" : "set-input")}>
        <TextInput
          {...input}
          aria-label={title}
          value={now}
          onChange={(e) => setNow(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape" && now !== was.current) {
              e.stopPropagation();
              setNow(was.current);
            }
          }}
        />
        {saved && <Check aria-hidden className="motion-fade-in pointer-events-none absolute right-2.5 h-4 w-4 text-[var(--text-muted)]" />}
        <span role="status" className="sr-only">{saved ? "Saved" : ""}</span>
      </span>
    </Row>
  );
}

/** Somewhere between little and much. */
export function Slide({ at, title, detail, value, min, max, step = 1, unit = "", show, onChange, onDone, disabled }: { at?: string; title: string; detail?: ReactNode; value: number; min: number; max: number; step?: number; unit?: string; show?: (v: number) => string; onChange: (v: number) => void; onDone?: () => void; disabled?: boolean }) {
  const words = show ? show(value) : `${value}${unit}`;
  return (
    <Row at={at} title={title} detail={detail}>
      <span className="set-slide">
        <input type="range" style={{ "--at": `${((value - min) / (max - min)) * 100}%` } as CSSProperties} aria-label={title} aria-valuetext={words} min={min} max={max} step={step} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} onPointerUp={onDone} onKeyUp={onDone} />
        <span className="ui-small w-14 shrink-0 text-right tabular-nums">{words}</span>
      </span>
    </Row>
  );
}
