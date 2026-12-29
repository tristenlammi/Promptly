import * as RM from "@radix-ui/react-dropdown-menu";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Kbd } from "./Kbd";
import { menuContent, menuItem, menuItemDanger, menuLabel, menuSeparator } from "./menuStyles";

export interface MenuEntry {
  /** Omit for a separator. */
  label?: ReactNode;
  icon?: ReactNode;
  /** A chord to show at the right ("mod+c"). */
  chord?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
  /** A heading instead of an item. */
  heading?: boolean;
  /** Something of its own in place of an item, such as buttons. The menu stays open. */
  row?: ReactNode;
  /** Nested items. */
  items?: MenuEntry[];
}

function Entries({ items, kind }: { items: MenuEntry[]; kind: "dropdown" }) {
  return (
    <>
      {items.map((it, i) => {
        if (it.row)
          return (
            <div key={i} className={menuItem}>
              {it.row}
            </div>
          );
        if (!it.label) return <RM.Separator key={i} className={menuSeparator} />;
        if (it.heading)
          return (
            <RM.Label key={i} className={menuLabel}>
              {it.label}
            </RM.Label>
          );
        if (it.items)
          return (
            <RM.Sub key={i}>
              <RM.SubTrigger className={menuItem}>
                {it.icon}
                <span className="flex-1 truncate">{it.label}</span>
                <span className="text-fg-subtle">›</span>
              </RM.SubTrigger>
              <RM.Portal>
                <RM.SubContent className={menuContent} sideOffset={4}>
                  <Entries items={it.items} kind={kind} />
                </RM.SubContent>
              </RM.Portal>
            </RM.Sub>
          );
        return (
          <RM.Item
            key={i}
            disabled={it.disabled}
            onSelect={it.onSelect}
            className={cn(menuItem, it.danger && menuItemDanger)}
          >
            {it.icon}
            <span className="flex-1 truncate">{it.label}</span>
            {it.chord ? <Kbd chord={it.chord} /> : null}
          </RM.Item>
        );
      })}
    </>
  );
}

export interface DropdownMenuProps {
  /** One focusable element (an IconButton). */
  trigger: ReactNode;
  items: MenuEntry[];
  align?: "start" | "center" | "end";
  side?: "top" | "bottom" | "left" | "right";
  /** How far from the button, in pixels. */
  offset?: number;
  /** Only when something else opens it too, such as a shortcut. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** A menu opened from a button. Arrow keys move, typing jumps, Esc closes. */
export function DropdownMenu({ trigger, items, align = "end", side = "bottom", offset = 4, open, onOpenChange }: DropdownMenuProps) {
  return (
    <RM.Root open={open} onOpenChange={onOpenChange}>
      <RM.Trigger asChild>{trigger}</RM.Trigger>
      <RM.Portal>
        <RM.Content align={align} side={side} sideOffset={offset} collisionPadding={8} className={menuContent}>
          <Entries items={items} kind="dropdown" />
        </RM.Content>
      </RM.Portal>
    </RM.Root>
  );
}
