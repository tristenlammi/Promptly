import { cn } from "@/lib/cn";

/** The app's mark, "P>": the same drawing as its icon (`app/shell/icon.svg`). */
export function Logo({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="64 64 896 896" fill="none" strokeWidth={100} strokeLinecap="round" strokeLinejoin="round" className={cn("size-7 shrink-0", className)}>
      <rect x="64" y="64" width="896" height="896" rx="208" className="fill-accent" />
      <path d="M258 720 V304 h104 a126 126 0 0 1 0 252 h-104" className="stroke-on-accent" />
      <path d="M638 386 L768 512 L638 638" className="stroke-logo-chevron" />
    </svg>
  );
}

/** Promptly's own mark, "P": the drawing of its icon (`frontend/public/promptly-icon.svg`), with round corners. */
export function PromptlyLogo({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return (
    <svg aria-hidden viewBox="0 0 512 512" style={style} className={cn("size-7 shrink-0", className)}>
      <rect width="512" height="512" rx="119" className="fill-accent" />
      <rect x="158" y="112" width="64" height="288" rx="20" className="fill-on-accent" />
      <path fillRule="evenodd" d="M222 124h50a90 90 0 0 1 0 180h-50v-36h50a54 54 0 0 0 0-108h-50z" className="fill-on-accent" />
    </svg>
  );
}
