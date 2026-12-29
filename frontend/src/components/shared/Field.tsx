import { Search, X } from "lucide-react";
import { forwardRef, useRef, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";

import { cn } from "@/utils/cn";

/*
 * Where something is typed or picked: grey, softly rounded, a grey edge when
 * you are in it. 16 px letters on a phone, or iOS zooms in.
 *
 *   <Field label="Name" hint="As it is on the card"><TextInput value=… /></Field>
 *
 * Something wrong: ``error`` on the Field, ``aria-invalid`` on the input.
 */

export function Field({ label, hint, error, children, className }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cn("flex flex-col gap-1", className)}>
      <span className="ui-small font-medium">{label}</span>
      {children}
      {error ? (
        <span role="alert" className="ui-small !text-[var(--danger-ink)]">
          {error}
        </span>
      ) : (
        hint && <span className="ui-small">{hint}</span>
      )}
    </label>
  );
}

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function TextInput({ className, ...rest }, ref) {
  return <input ref={ref} {...rest} className={cn("ui-field", className)} />;
});

export const TextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function TextArea({ className, ...rest }, ref) {
  return <textarea ref={ref} {...rest} className={cn("ui-field", className)} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...rest }, ref) {
  return (
    <select ref={ref} {...rest} className={cn("ui-field", className)}>
      {children}
    </select>
  );
});

/** Search in what is on this page. Escape empties it first. */
export const SearchField = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & { value: string; onChange: (v: string) => void; label?: string }>(function SearchField(
  { value, onChange, label = "Search", placeholder = label, className, onKeyDown, ...rest },
  ref,
) {
  const own = useRef<HTMLInputElement | null>(null);
  return (
    // The whole box puts you in the input.
    <label className={cn("ui-field ui-fieldbox", className)}>
      <Search aria-hidden className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
      <input
        {...rest}
        ref={(el) => {
          own.current = el;
          if (typeof ref === "function") ref(el);
          else if (ref) ref.current = el;
        }}
        type="text"
        role="searchbox"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          onKeyDown?.(e);
          if (e.key !== "Escape" || !value || e.defaultPrevented) return;
          e.preventDefault();
          e.stopPropagation();
          onChange("");
        }}
      />
      {value && (
        <button
          type="button"
          aria-label="Clear"
          onClick={(e) => {
            e.preventDefault();
            onChange("");
            own.current?.focus();
          }}
          className="ui-reach relative grid h-5 w-5 shrink-0 place-items-center rounded-full text-[var(--text-muted)] hover:text-[var(--text)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </label>
  );
});
