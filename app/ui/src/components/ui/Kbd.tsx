import { cn } from "@/lib/cn";
import { formatChord } from "@/lib/keys/chords";

/**
 * A key chord drawn as keys. Pass `chord` in the registry's syntax ("mod+shift+k") to have it
 * written for this system (Ctrl on Windows and Linux), or `children` for literal text.
 */
export function Kbd({ chord, children, className }: { chord?: string; children?: string; className?: string }) {
  const parts = chord ? formatChord(chord) : children ? [children] : [];
  return (
    <span className={cn("touch-hidden inline-flex items-center gap-0.5 align-middle", className)}>
      {parts.map((p, i) => (
        <kbd
          key={i}
          className={cn(
            "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-xs",
            "bg-well px-1 font-sans text-[11px] font-medium leading-none text-fg-muted",
            // On a filled button they are written in its own colour.
            "in-data-[variant=primary]:bg-current/20 in-data-[variant=primary]:text-inherit in-data-[variant=danger]:bg-current/20 in-data-[variant=danger]:text-inherit",
          )}
        >
          {p}
        </kbd>
      ))}
    </span>
  );
}
