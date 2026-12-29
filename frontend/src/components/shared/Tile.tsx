import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import { cn } from "@/utils/cn";

/**
 * A tile on the board: one app, or one thing from it, at a glance. Its name
 * opens the app, and the whole tile answers to that; buttons and ticks inside
 * keep their own. Put it in a grid: ``wide`` and ``tall`` take two cells.
 *
 *   <Tile mark={<Mark icon={ListChecks} colour={red} size={22} />} title="Tasks" aside={2} tall onOpen={open}>
 *     <CheckRow … />
 *   </Tile>
 *
 * mark      an app's Mark, 22 px. Leave it out for the weather or a sentence.
 * aside     a word at the right of the name: a day, a time, how many.
 * foot      quiet words at the bottom; ``actions`` are buttons there.
 * picture   fills the tile; the name lies on it, below.
 * bare      no card at all, for the day in words.
 */
export function Tile({
  title,
  mark,
  aside,
  children,
  foot,
  actions,
  picture,
  wide,
  tall,
  bare,
  onOpen,
  to,
  label,
  className,
}: {
  title?: ReactNode;
  mark?: ReactNode;
  aside?: ReactNode;
  children?: ReactNode;
  foot?: ReactNode;
  actions?: ReactNode;
  picture?: string;
  wide?: boolean;
  tall?: boolean;
  bare?: boolean;
  onOpen?: () => void;
  to?: string;
  /** What a screen reader calls it, when the title isn't enough. */
  label?: string;
  className?: string;
}) {
  const go = !!(onOpen || to);
  const name = to ? (
    <Link to={to} onClick={onOpen} aria-label={label} className="ui-tile-open">
      {title}
    </Link>
  ) : onOpen ? (
    <button type="button" onClick={onOpen} aria-label={label} className="ui-tile-open">
      {title}
    </button>
  ) : (
    <span className="min-w-0 truncate">{title}</span>
  );
  return (
    <section aria-label={label ?? (typeof title === "string" ? title : undefined)} data-go={go || undefined} data-wide={wide || undefined} data-tall={tall || undefined} data-bare={bare || undefined} data-pic={picture ? "" : undefined} className={cn("ui-tile", className)}>
      {picture && (
        <>
          <img src={picture} alt="" className="ui-tile-pic" />
          <span aria-hidden className="ui-tile-shade" />
        </>
      )}
      {(title || mark || aside) && (
        <div className="ui-tile-cap">
          {mark}
          {title && (typeof title === "string" ? <h2 className="ui-tile-name">{name}</h2> : name)}
          {aside !== undefined && aside !== null && <span className="ui-row-second ml-auto shrink-0 pl-2">{aside}</span>}
        </div>
      )}
      {children}
      {foot && <div className="ui-tile-foot">{foot}</div>}
      {actions && <div className={cn("flex flex-wrap items-center gap-2 pt-2.5", !foot && "mt-auto")}>{actions}</div>}
    </section>
  );
}
