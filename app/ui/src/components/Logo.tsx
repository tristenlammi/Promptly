import { cn } from "@/lib/cn";

/** Projects' mark, a P with a prompt's ">" cut out of it. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 512 512" className={cn("size-7 shrink-0", className)}>
      <rect width="512" height="512" rx="119" className="fill-accent" />
      <path d="M164 92h104a122 122 0 0 1 0 244h-32v42a46 46 0 0 1-92 0V112a20 20 0 0 1 20-20z" className="fill-on-accent" />
      <path d="M236 164l50 50-50 50" fill="none" strokeWidth={46} strokeLinecap="round" strokeLinejoin="round" className="stroke-accent" />
    </svg>
  );
}

/** Promptly's own mark, "P": the drawing of its icon (`frontend/public/promptly-icon.svg`) and of this app's (`app/shell/icon.svg`). */
export function PromptlyLogo({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return (
    <svg aria-hidden viewBox="0 0 512 512" style={style} className={cn("size-7 shrink-0", className)}>
      <rect width="512" height="512" rx="119" className="fill-accent" />
      <rect x="158" y="112" width="64" height="288" rx="20" className="fill-on-accent" />
      <path fillRule="evenodd" d="M222 124h50a90 90 0 0 1 0 180h-50v-36h50a54 54 0 0 0 0-108h-50z" className="fill-on-accent" />
    </svg>
  );
}
