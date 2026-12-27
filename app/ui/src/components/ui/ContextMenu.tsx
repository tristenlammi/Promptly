import * as RC from "@radix-ui/react-context-menu";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import type { MenuEntry } from "./DropdownMenu";
import { Kbd } from "./Kbd";
import { menuContent, menuItem, menuItemDanger, menuLabel, menuSeparator } from "./menuStyles";

function Entries({ items }: { items: MenuEntry[] }) {
  return (
    <>
      {items.map((it, i) => {
        if (!it.label) return <RC.Separator key={i} className={menuSeparator} />;
        if (it.heading)
          return (
            <RC.Label key={i} className={menuLabel}>
              {it.label}
            </RC.Label>
          );
        if (it.items)
          return (
            <RC.Sub key={i}>
              <RC.SubTrigger className={menuItem}>
                {it.icon}
                <span className="flex-1 truncate">{it.label}</span>
                <span className="text-fg-subtle">›</span>
              </RC.SubTrigger>
              <RC.Portal>
                <RC.SubContent className={menuContent} sideOffset={4}>
                  <Entries items={it.items} />
                </RC.SubContent>
              </RC.Portal>
            </RC.Sub>
          );
        return (
          <RC.Item
            key={i}
            disabled={it.disabled}
            onSelect={it.onSelect}
            className={cn(menuItem, it.danger && menuItemDanger)}
          >
            {it.icon}
            <span className="flex-1 truncate">{it.label}</span>
            {it.chord ? <Kbd chord={it.chord} /> : null}
          </RC.Item>
        );
      })}
    </>
  );
}

/**
 * A right-click menu around `children`. Keyboard: the context-menu key or Shift+F10 on the
 * focused child opens it. Offer the same actions somewhere visible too.
 */
export function ContextMenu({ items, children, onOpenChange }: { items: MenuEntry[]; children: ReactNode; onOpenChange?: (open: boolean) => void }) {
  if (items.length === 0) return children;
  return (
    <RC.Root onOpenChange={onOpenChange}>
      <RC.Trigger asChild>{children}</RC.Trigger>
      <RC.Portal>
        <RC.Content className={menuContent} collisionPadding={8}>
          <Entries items={items} />
        </RC.Content>
      </RC.Portal>
    </RC.Root>
  );
}
