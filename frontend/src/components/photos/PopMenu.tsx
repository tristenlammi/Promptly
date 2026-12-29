import { type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { Popover } from "@/components/shared/Popover";
import { cn } from "@/utils/cn";

/** Over the photo viewer it is dark in the light theme too. */
const NIGHT = "[--over:#262523] [--border:rgb(255_255_255/0.14)] [--hover:rgb(255_255_255/0.1)] [--active:rgb(255_255_255/0.16)] [--text:#f4f2ef] [--text-muted:rgb(255_255_255/0.7)] [--danger-ink:#ff9b90]";

/**
 * The menu under a button in Photos, on the shared Popover. The rows are
 * children, because some are links with an icon of their own; the arrow keys
 * move through them. For a plain list of actions use ``MenuButton``.
 */
export function PopMenu({
  open,
  anchor,
  onClose,
  label,
  children,
  dark = false,
}: {
  open: boolean;
  /** The button it hangs from. */
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  label: string;
  children: ReactNode;
  /** Over the photo viewer: always dark. */
  dark?: boolean;
}) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'));
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: (at + 1) % all.length, ArrowUp: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined || !all.length) return;
    e.preventDefault();
    e.stopPropagation();
    all[to].focus();
  };
  return (
    <Popover open={open} onClose={onClose} anchor={anchor.current} placement="bottom-end" role="menu" aria-label={label} className={cn("ui-menu", dark && NIGHT)}>
      {/* The first row has the focus as soon as it is there. */}
      <div onKeyDown={onKeyDown} ref={(el) => void el?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus({ preventScroll: true })}>
        {children}
      </div>
    </Popover>
  );
}

/** One row of a PopMenu: as high as every menu's. */
export function PopMenuItem({
  icon,
  children,
  onSelect,
  danger = false,
  current = false,
  disabled = false,
}: {
  icon?: ReactNode;
  children: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  /** The page you are on. */
  current?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      aria-current={current ? "page" : undefined}
      onClick={onSelect}
      className={cn(
        "ui-menu-row",
        danger && "text-[var(--danger-ink)]",
        current && "font-medium",
      )}
    >
      {icon && (
        <span className={cn("flex h-4 w-4 shrink-0 items-center justify-center", !danger && "text-[var(--text-muted)]")}>
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </button>
  );
}
