import * as RT from "@radix-ui/react-tabs";
import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface TabDef<V extends string = string> {
  value: V;
  label: ReactNode;
  icon?: ReactNode;
  /** A count or dot after the label. */
  badge?: ReactNode;
  disabled?: boolean;
}

export interface TabsProps<V extends string = string> {
  value: V;
  onChange: (value: V) => void;
  tabs: TabDef<V>[];
  /** Panels, as <TabPanel value="..."> children. */
  children?: ReactNode;
  /** Something at the right end of the tab row. */
  actions?: ReactNode;
  className?: string;
  listClassName?: string;
  "aria-label"?: string;
}

/** A row of tabs with an underline, and their panels. Arrow keys move between tabs. */
export function Tabs<V extends string = string>({
  value,
  onChange,
  tabs,
  children,
  actions,
  className,
  listClassName,
  ...aria
}: TabsProps<V>) {
  const list = useRef<HTMLDivElement>(null);
  // With more tabs than fit, the one that is opened comes into view.
  useEffect(() => {
    list.current?.querySelector('[role="tab"][data-state="active"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [value]);
  return (
    <RT.Root value={value} onValueChange={(v) => onChange(v as V)} className={cn("flex min-h-0 flex-col", className)}>
      <div className={cn("flex h-9 shrink-0 items-center gap-1 border-b border-border px-2", listClassName)}>
        <RT.List ref={list} aria-label={aria["aria-label"]} className="flex h-full min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overflow-y-hidden [scrollbar-width:none]">
          {tabs.map((t) => (
            <RT.Trigger
              key={t.value}
              value={t.value}
              disabled={t.disabled}
              className={cn(
                "relative inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm text-fg-muted",
                "transition-colors hover:bg-hover hover:text-fg focus-ring disabled:opacity-40",
                "data-[state=active]:text-fg",
                "after:absolute after:inset-x-2 after:-bottom-[3px] after:h-0.5 after:rounded-full after:bg-transparent",
                "data-[state=active]:after:bg-accent [&_svg]:size-3.5",
              )}
            >
              {t.icon}
              {t.label}
              {t.badge}
            </RT.Trigger>
          ))}
        </RT.List>
        {actions ? <div className="flex shrink-0 items-center gap-0.5">{actions}</div> : null}
      </div>
      {children}
    </RT.Root>
  );
}

export function TabPanel({ value, children, className }: { value: string; children: ReactNode; className?: string }) {
  return (
    <RT.Content value={value} className={cn("min-h-0 flex-1 focus-visible:outline-none", className)}>
      {children}
    </RT.Content>
  );
}
