import { cn } from "@/lib/cn";

/** Projects' mark, a prompt: ">_". Also in `app/shell/projects.svg`. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 512 512" className={cn("size-7 shrink-0", className)}>
      <rect width="512" height="512" rx="119" className="fill-accent" />
      <path d="M136 152l104 104-104 104M280 368h96" fill="none" strokeWidth={48} strokeLinecap="round" strokeLinejoin="round" className="stroke-on-accent" />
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

/** The browser's mark, a globe. Its lines lie on whole pixels at the switch's size; also in `app/shell/browser.svg`. */
export function BrowserLogo({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 512 512" className={cn("size-7 shrink-0", className)}>
      <rect width="512" height="512" rx="119" className="fill-accent" />
      <g fill="none" strokeWidth={32} className="stroke-on-accent">
        <circle cx="256" cy="256" r="144" />
        <ellipse cx="256" cy="256" rx="64" ry="144" />
        <path d="M120.2 208h271.6M120.2 304h271.6" />
      </g>
    </svg>
  );
}
