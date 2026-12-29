import { forwardRef, type ButtonHTMLAttributes, type ComponentType } from "react";

import { cn } from "@/utils/cn";

import { Count } from "./Count";
import { Tooltip } from "./Tooltip";

/**
 * A button that is only an icon. ``label`` names it for a screen reader and
 * is what the tooltip says, so it is not optional.
 *
 *   <IconButton label="Search" icon={Search} onClick={…} />
 *
 * active   it is on, or what it opens is open (grey, never orange).
 * count    a number at its corner; ``true`` for only a dot.
 * counted  what the number counts, for a screen reader ("missed"); "new" if left out.
 * danger   red under the pointer's grey: Delete, in a toolbar.
 * tooltip  false where the icon stands beside its own words.
 */
export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> {
  label: string;
  icon: ComponentType<{ className?: string }>;
  active?: boolean;
  count?: number | true;
  counted?: string;
  danger?: boolean;
  shortcut?: string;
  tooltip?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon: Icon, active, count, counted = "new", danger, shortcut, tooltip = true, className, ...rest },
  ref,
) {
  const name = typeof count === "number" && count > 0 ? `${label}, ${count} ${counted}` : count === true ? `${label}, something new` : label;
  const button = (
    <button ref={ref} type="button" aria-label={name} data-on={active || undefined} data-danger={danger || undefined} className={cn("ui-ib ui-reach", className)} {...rest}>
      <Icon className="h-[18px] w-[18px]" />
      {(count === true || !!count) && <Count n={count} corner />}
    </button>
  );
  return tooltip ? (
    <Tooltip label={label} shortcut={shortcut}>
      {button}
    </Tooltip>
  ) : (
    button
  );
});
