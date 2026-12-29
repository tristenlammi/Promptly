import { cn } from "@/utils/cn";

/**
 * How many are new or waiting: ``<Count n={3} />``, or ``<Count n />`` for
 * only a dot. Orange means "for you, now"; ``quiet`` is a plain number.
 * ``corner`` puts it on the corner of what it is in (which needs
 * ``position: relative``). Nothing is drawn for 0. It is not read out: say it
 * in the name of the button or row it belongs to.
 */
export function Count({ n, quiet, corner, className }: { n: number | true | null | undefined; quiet?: boolean; corner?: boolean; className?: string }) {
  if (!n) return null;
  return (
    <span aria-hidden data-dot={n === true || undefined} data-quiet={quiet || undefined} className={cn("ui-count", corner && "ui-corner", className)}>
      {n === true ? null : n > 99 ? "99+" : n}
    </span>
  );
}
