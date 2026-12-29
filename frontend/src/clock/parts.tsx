/** The Clock's own small parts, thin on purpose: Promptly's shared buttons,
 *  sheets and headers take their place (docs: the "same everywhere" work). */
import { Check, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";

import { Sheet } from "@/components/shared/Sheet";
import { cn } from "@/utils/cn";

/** Not to be reached while it isn't shown. (React 18 passes the attribute on as it is.) */
const off = (yes: boolean) => (yes ? { inert: "" } : {}) as object;

const FOCUS = "focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]";

/** A button with words. ``main``: the one thing to do here. */
export function Soft({ main, big, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { main?: boolean; big?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      className={cn(
        "inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-xl text-[15px] font-medium transition active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40",
        FOCUS,
        big ? "h-14 min-w-[8rem] px-6 text-[17px]" : "h-11 px-4",
        main ? "bg-[var(--accent-strong)] text-white hover:bg-[var(--accent-strong-hover)]" : "bg-[var(--surface-2)] text-[var(--text)] hover:bg-[var(--surface-2)] hover:brightness-[0.97] dark:hover:brightness-110",
        className,
      )}
    />
  );
}

/** A button with only a picture; ``label`` is what it's called. */
export function Icon({ label, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={cn("inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[var(--text)] transition hover:bg-[var(--hover)] active:scale-95 disabled:pointer-events-none disabled:opacity-35 [&_svg]:h-5 [&_svg]:w-5", FOCUS, className)}
    >
      {children}
    </button>
  );
}

export const PauseMark = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
    <path d="M9 6v12M15 6v12" />
  </svg>
);

export function Toggle({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} className={cn("-mr-1 flex h-11 w-14 shrink-0 items-center justify-center rounded-xl", FOCUS)}>
      <span className={cn("flex h-7 w-[46px] items-center rounded-full p-[3px] transition-colors duration-200", on ? "bg-[var(--text)]" : "bg-[var(--hover-strong)] ring-1 ring-inset ring-[var(--border)]")}>
        <span className={cn("h-[22px] w-[22px] rounded-full shadow-sm transition-transform duration-200", on ? "translate-x-[18px] bg-[var(--bg)]" : "bg-white dark:bg-[var(--text-muted)]")} />
      </span>
    </button>
  );
}

export const Head = ({ children, id }: { children: ReactNode; id?: string }) => (
  <h2 id={id} className="py-2.5 text-[17px] font-semibold text-[var(--text)]">
    {children}
  </h2>
);

/** "Sound   Chimes ›": opens a sheet with one thing to choose. */
export function Choice<T extends { id: string; name: string }>({ label, value, title, about, all, chosen, onPick, onClose, load }: {
  label: string; value: string; title: string; about: string; all: T[]; chosen: string; onPick: (x: T) => void;
  onClose?: () => void;
  /** Asked for when it's opened. */
  load?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const shut = () => {
    setOpen(false);
    onClose?.();
  };
  return (
    <>
      <button type="button" aria-haspopup="dialog" onClick={() => (load?.(), setOpen(true))} className={cn("flex min-h-[48px] w-full items-center gap-3 rounded-xl px-1 text-left text-[15px] transition hover:bg-[var(--hover)]", FOCUS)}>
        <span className="text-[var(--text)]">{label}</span>
        <span className="ml-auto truncate text-[var(--text-muted)]">{value}</span>
        <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden />
      </button>
      <Sheet open={open} onClose={shut} title={title} size="sm">
        <div role="radiogroup" aria-label={title} className="flex flex-col pb-2">
          {all.map((x) => (
            <button key={x.id} type="button" role="radio" aria-checked={x.id === chosen} onClick={() => onPick(x)} className={cn("flex min-h-[48px] items-center gap-3 rounded-xl px-3 text-left text-[15px] text-[var(--text)] transition hover:bg-[var(--hover)]", FOCUS, x.id === chosen && "font-semibold")}>
              <span className="min-w-0 flex-1 truncate">{x.name}</span>
              {x.id === chosen && <Check className="h-5 w-5" aria-hidden />}
            </button>
          ))}
          <p className="px-3 pt-3 text-sm text-[var(--text-muted)]">{about}</p>
        </div>
      </Sheet>
    </>
  );
}

/** A name, kept when you leave the field or press Enter. */
export function NameBox({ value, label, onChange, className }: { value: string; label: string; onChange: (v: string) => void; className?: string }) {
  const [text, setText] = useState(value);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (document.activeElement !== box.current) setText(value);
  }, [value]);
  const keep = () => text.trim() !== value && onChange(text.trim());
  // Closed while you were typing: kept as well.
  const last = useRef(keep);
  last.current = keep;
  useEffect(() => () => void last.current(), []);
  return (
    <input
      ref={box}
      value={text}
      maxLength={60}
      placeholder={label}
      aria-label={label}
      enterKeyHint="done"
      onChange={(e) => setText(e.target.value)}
      onBlur={keep}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      className={cn("h-11 w-full min-w-0 rounded-xl border border-transparent bg-[var(--surface-1)] px-3.5 text-[16px] text-[var(--text)] outline-none transition placeholder:text-[var(--text-muted)] focus:border-[var(--highlight)] sm:text-[15px]", className)}
    />
  );
}

/** Something that unfolds under a row, and folds up again. */
export function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  const [kept, setKept] = useState(open);
  if (open && !kept) setKept(true);
  useEffect(() => {
    if (open) return;
    const t = setTimeout(() => setKept(false), 320);
    return () => clearTimeout(t);
  }, [open]);
  return (
    <div className="clock-fold" data-open={open || undefined} {...off(!open)}>
      <div>{(open || kept) && children}</div>
    </div>
  );
}

/** A list whose rows slide in when they're new and close up when they go. */
export function Coming<T>({ items, id, row }: { items: T[]; id: (x: T) => string; row: (x: T) => ReactNode }) {
  const [shown, setShown] = useState(items);
  const first = useRef(new Set(items.map(id)));
  const here = new Set(items.map(id));
  const leaving = shown.filter((x) => !here.has(id(x)));
  const all = [...items];
  for (const x of leaving) all.splice(Math.min(shown.indexOf(x), all.length), 0, x);
  const gone = leaving.length > 0;
  useEffect(() => {
    if (!gone) {
      setShown(items);
      return;
    }
    const t = setTimeout(() => setShown(items), 280);
    return () => clearTimeout(t);
  }, [items, gone]);
  return (
    <ul>
      {all.map((x) => (
        <li key={id(x)} className="clock-row" data-new={!first.current.has(id(x)) || undefined} data-gone={!here.has(id(x)) || undefined} {...off(!here.has(id(x)))}>
          <div>{row(x)}</div>
        </li>
      ))}
    </ul>
  );
}
