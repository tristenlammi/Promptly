import * as RS from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface SelectOption<V extends string = string> {
  value: V;
  label: ReactNode;
  /** A second line, smaller. */
  description?: ReactNode;
  disabled?: boolean;
}

export interface SelectProps<V extends string = string> {
  value: V | undefined;
  onChange: (value: V) => void;
  options: SelectOption<V>[];
  placeholder?: string;
  /** Accessible name when no visible label points at it. */
  "aria-label"?: string;
  id?: string;
  size?: "sm" | "md";
  disabled?: boolean;
  className?: string;
  /** Draw it as plain text with a chevron (for toolbars). */
  variant?: "field" | "ghost";
}

/** Pick one of a few. For many (models, branches), use a Popover with a searchable list. */
export function Select<V extends string = string>({
  value,
  onChange,
  options,
  placeholder = "Choose…",
  size = "md",
  variant = "field",
  disabled,
  className,
  id,
  ...aria
}: SelectProps<V>) {
  return (
    <RS.Root value={value} onValueChange={(v) => onChange(v as V)} disabled={disabled}>
      <RS.Trigger
        id={id}
        aria-label={aria["aria-label"]}
        className={cn(
          "inline-flex min-w-0 items-center justify-between gap-1.5 text-left transition-colors focus-ring",
          "disabled:opacity-50 data-[placeholder]:text-fg-subtle",
          size === "sm" ? "h-small rounded-row px-2.5 text-xs" : "h-control rounded-btn px-3 text-base",
          variant === "field" ? "bg-well text-fg hover:bg-active data-[state=open]:bg-active" : "text-fg-muted hover:bg-hover hover:text-fg",
          className,
        )}
      >
        <span className="truncate">
          <RS.Value placeholder={placeholder} />
        </span>
        <RS.Icon className="text-fg-subtle">
          <ChevronDown className="size-3.5" />
        </RS.Icon>
      </RS.Trigger>
      <RS.Portal>
        <RS.Content
          position="popper"
          sideOffset={4}
          className={cn(
            "z-50 max-h-[var(--radix-select-content-available-height)] min-w-[var(--radix-select-trigger-width)]",
            "ui-pop overflow-hidden p-1 animate-pop-in",
          )}
        >
          <RS.Viewport>
            {options.map((o) => (
              <RS.Item
                key={o.value}
                value={o.value}
                disabled={o.disabled}
                className={cn(
                  "relative flex cursor-default select-none flex-col rounded-btn py-1.5 pl-8 pr-3 text-base leading-5 text-fg outline-none",
                  "data-[highlighted]:bg-hover data-[disabled]:opacity-50",
                )}
              >
                <RS.ItemIndicator className="absolute left-2.5 top-2 text-accent-text">
                  <Check className="size-4" />
                </RS.ItemIndicator>
                <RS.ItemText>{o.label}</RS.ItemText>
                {o.description ? <span className="text-xs text-fg-muted">{o.description}</span> : null}
              </RS.Item>
            ))}
          </RS.Viewport>
        </RS.Content>
      </RS.Portal>
    </RS.Root>
  );
}
