import { useLayoutEffect, useRef, type ReactNode } from "react";

import { useIsMobile } from "@/hooks/useIsMobile";
import { cn } from "@/utils/cn";

import { BoardLead } from "@/components/frame/dockState";
import { BackContext } from "./PageHeader";

/**
 * A list, and beside it the one that is open: mail, notes, people, chats.
 * On a phone the list comes first, and the open one lies over it with Back.
 *
 *   <ListDetail label="People" open={!!person} onBack={() => go("/contacts")}
 *     list={<>{people.map((p) => <ListRow … selected={p.id === person?.id} onClick={…} />)}</>}
 *     detail={person ? <PersonPage person={person} /> : null}
 *     empty={<EmptyState title="Choose somebody" />} />
 *
 * Let the address say which one is open (``/contacts/42``): then the phone's
 * own back gesture closes it too. ``onBack`` is what the arrow does; a
 * ``PageHeader`` inside ``detail`` shows it by itself.
 *
 * On a phone, opening moves the keyboard and the screen reader to the detail,
 * and going back returns to the row it came from. The list keeps its place.
 */
export function ListDetail({
  list,
  detail,
  open,
  onBack,
  label,
  detailLabel = "Details",
  empty,
  listWidth,
  className,
}: {
  list: ReactNode;
  detail: ReactNode;
  open: boolean;
  onBack: () => void;
  /** What the list is of. */
  label: string;
  detailLabel?: string;
  /** Beside the list on a computer, while nothing is open. */
  empty?: ReactNode;
  /** A CSS width for the list, "300px". Default: between 240 and 320. */
  listWidth?: string;
  className?: string;
}) {
  const phone = useIsMobile();
  const over = phone && open;
  const listEl = useRef<HTMLDivElement>(null);
  const detailEl = useRef<HTMLDivElement>(null);
  const scroll = useRef(0);
  const from = useRef<HTMLElement | null>(null);
  const was = useRef(over);
  // Before the row is hidden with the list: where the keyboard was.
  if (over && !was.current && typeof document !== "undefined") from.current = document.activeElement as HTMLElement | null;

  useLayoutEffect(() => {
    if (was.current === over) return;
    was.current = over;
    if (over) detailEl.current?.focus({ preventScroll: true });
    else {
      if (listEl.current) listEl.current.scrollTop = scroll.current;
      if (from.current?.isConnected) from.current.focus({ preventScroll: true });
      from.current = null;
    }
  }, [over]);

  return (
    <div className={cn("ui-ld", className)} data-both={phone ? undefined : ""} style={listWidth ? ({ "--ld-list": listWidth } as React.CSSProperties) : undefined}>
      <div
        ref={listEl}
        role="region"
        aria-label={label}
        hidden={over}
        onScroll={(e) => {
          if (!over) scroll.current = e.currentTarget.scrollTop;
        }}
        className={cn("ui-ld-list promptly-scroll", phone && was.current && !over && "motion-fade-in")}
      >
        {list}
      </div>
      {(!phone || open) && (
        <div ref={detailEl} role="region" aria-label={detailLabel} tabIndex={-1} className={cn("ui-ld-detail promptly-scroll", phone && "motion-panel-in")}>
          {/* Beside its list, the list's head has the way back to the board. */}
          <BoardLead.Provider value={phone}>
            <BackContext.Provider value={phone ? onBack : null}>{open ? detail : empty}</BackContext.Provider>
          </BoardLead.Provider>
        </div>
      )}
    </div>
  );
}
