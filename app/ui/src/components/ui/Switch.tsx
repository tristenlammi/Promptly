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
  return (
    <RSw.Root checked={checked} onCheckedChange={onChange} data-size={size} className={cn("ui-toggle touch-reach focus-ring", className)} {...rest}>
      <RSw.Thumb />
    </RSw.Root>
  );
}
