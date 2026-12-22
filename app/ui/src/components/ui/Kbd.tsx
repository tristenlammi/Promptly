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
            "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-xs border border-border",
            "bg-subtle px-1 font-sans text-2xs font-medium text-fg-muted shadow-[inset_0_-1px_0_var(--border)]",
          )}
        >
          {p}
        </kbd>
      ))}
    </span>
  );
}
