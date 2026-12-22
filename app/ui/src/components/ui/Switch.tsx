import * as RSw from "@radix-ui/react-switch";
import { cn } from "@/lib/cn";

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
  size?: "sm" | "md";
  className?: string;
}

/** On or off, taking effect at once. For a choice confirmed later, use Checkbox. */
export function Switch({ checked, onChange, size = "md", className, ...rest }: SwitchProps) {
  const sm = size === "sm";
  return (
    <RSw.Root
      checked={checked}
      onCheckedChange={onChange}
      className={cn(
        "relative inline-flex shrink-0 items-center rounded-full border border-transparent transition-colors focus-ring",
        "bg-muted data-[state=checked]:bg-accent disabled:opacity-50",
        sm ? "h-3.5 w-6" : "h-4 w-7",
        className,
      )}
      {...rest}
    >
      <RSw.Thumb
        className={cn(
          "block rounded-full bg-white shadow-sm transition-transform duration-150",
          sm ? "size-2.5 translate-x-0.5 data-[state=checked]:translate-x-3" : "size-3 translate-x-0.5 data-[state=checked]:translate-x-3.5",
        )}
      />
    </RSw.Root>
  );
}
