import * as RC from "@radix-ui/react-checkbox";
import { Check, Minus } from "lucide-react";
import { useId, type ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface CheckboxProps {
  checked: boolean | "indeterminate";
  onChange: (checked: boolean) => void;
  /** A label beside it, clickable. */
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
  className?: string;
}

export function Checkbox({ checked, onChange, label, description, disabled, id, className, ...aria }: CheckboxProps) {
  const auto = useId();
  const cid = id ?? auto;
  const box = (
    <RC.Root
      id={cid}
      checked={checked}
      disabled={disabled}
      aria-label={aria["aria-label"]}
      onCheckedChange={(c) => onChange(c === true)}
      className={cn(
        "flex size-[17px] shrink-0 items-center justify-center rounded-[5px] border-[1.5px] border-highlight bg-surface",
        "transition-colors focus-ring disabled:opacity-50",
        "data-[state=checked]:border-accent data-[state=checked]:bg-accent data-[state=checked]:text-on-accent",
        "data-[state=indeterminate]:border-accent data-[state=indeterminate]:bg-accent data-[state=indeterminate]:text-on-accent",
        !label && className,
      )}
    >
      <RC.Indicator>
        {checked === "indeterminate" ? <Minus className="size-3" strokeWidth={3} /> : <Check className="size-3" strokeWidth={3} />}
      </RC.Indicator>
    </RC.Root>
  );
  if (!label) return box;
  return (
    <div className={cn("flex items-start gap-2.5", className)}>
      <div className="pt-px">{box}</div>
      <label htmlFor={cid} className={cn("text-sm text-fg", disabled && "opacity-50")}>
        {label}
        {description ? <span className="block text-xs text-fg-muted">{description}</span> : null}
      </label>
    </div>
  );
}
