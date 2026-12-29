import * as RT from "@radix-ui/react-tooltip";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { useChord } from "@/lib/keys";
import { Kbd } from "./Kbd";

/** Put once near the root. */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <RT.Provider delayDuration={450} skipDelayDuration={200}>
      {children}
    </RT.Provider>
  );
}

export interface TooltipProps {
  content: ReactNode;
  /** A shortcut action id: its current chord is shown after the text. */
  shortcut?: string | undefined;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  /** One focusable element (a button). */
  children: ReactNode;
}

/** A short hint on hover and on keyboard focus. Not for anything the person must read. */
export function Tooltip({ content, shortcut, side = "bottom", align = "center", children }: TooltipProps) {
  return (
    <RT.Root>
      <RT.Trigger asChild>{children}</RT.Trigger>
      <RT.Portal>
        <RT.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          className={cn(
            "z-50 flex max-w-xs items-center gap-2 rounded-row border border-border bg-overlay px-2.5 py-1.5",
            "text-xs text-fg shadow-md animate-fade-in",
          )}
        >
          <span>{content}</span>
          {shortcut ? <ShortcutHint action={shortcut} /> : null}
        </RT.Content>
      </RT.Portal>
    </RT.Root>
  );
}

function ShortcutHint({ action }: { action: string }) {
  const chord = useChord(action);
  return chord ? <Kbd chord={chord} /> : null;
}
