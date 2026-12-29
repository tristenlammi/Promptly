import { useEffect, useRef, type ReactNode } from "react";

import { Button } from "@/components/shared/Button";
import { cn } from "@/utils/cn";

import "./join.css";

/** The whole page: how far you are along the top, one thing in the middle.
 *  On a phone the buttons sit where a thumb is; on a computer everything
 *  stays together in the middle. */
export function Frame({
  filled,
  total,
  aside,
  children,
}: {
  /** How many of the pages are behind you. Left out: no bar. */
  filled?: number;
  total?: number;
  /** Top right, quiet: "Finish later". */
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className="flex min-h-[100dvh] flex-col bg-[var(--bg)] text-[var(--text)]"
      style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <div className="mx-auto flex h-14 w-full max-w-md shrink-0 items-center gap-4 px-6">
        {total ? (
          <div
            className="join-bar flex flex-1 gap-1.5"
            role="progressbar"
            aria-label="Getting set up"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={filled}
          >
            {Array.from({ length: total }, (_, i) => (
              <div key={i} className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--surface-2)]">
                <span
                  className="block h-full origin-left rounded-full bg-[var(--accent)]"
                  style={{ transform: `scaleX(${i < (filled ?? 0) ? 1 : 0})` }}
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="flex-1" />
        )}
        {aside}
      </div>
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-6 sm:flex-none sm:py-[8vh]">{children}</main>
    </div>
  );
}

/** One page: a picture, a few large words, and what to do about it. */
export function Page({
  id,
  badge,
  title,
  children,
  actions,
}: {
  id: string;
  badge?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // A new page for a screen reader too. Never from a field someone is in.
  useEffect(() => {
    if (!(document.activeElement instanceof HTMLInputElement)) heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [id]);
  return (
    <section key={id} className="flex flex-1 flex-col" data-testid="join-screen" data-screen={id}>
      <div className="join-screen flex flex-1 flex-col items-center justify-center py-6 text-center sm:flex-none">
        {badge && <div className="join-badge mb-7">{badge}</div>}
        <h1
          ref={heading}
          tabIndex={-1}
          className="text-balance text-[1.75rem] font-semibold leading-[1.15] tracking-tight outline-none [overflow-wrap:anywhere]"
        >
          {title}
        </h1>
        {children}
      </div>
      {actions && <div className="flex shrink-0 flex-col gap-2 pb-6 pt-2 sm:pt-6">{actions}</div>}
    </section>
  );
}

export function Words({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn("mt-3 max-w-[22rem] text-pretty text-[1.0625rem] leading-relaxed text-[var(--text-muted)]", className)}>
      {children}
    </p>
  );
}

/** An app's own icon, large. */
export function AppBadge({ src }: { src: string }) {
  return <img src={src} alt="" className="h-24 w-24 rounded-[1.6rem] shadow-[var(--shadow-md)]" />;
}

export function IconBadge({ children }: { children: ReactNode }) {
  return (
    <span className="flex h-24 w-24 items-center justify-center rounded-[1.6rem] bg-[var(--accent)] text-[var(--on-accent)] shadow-[var(--shadow-md)] [&_svg]:h-11 [&_svg]:w-11">
      {children}
    </span>
  );
}

export function Tick() {
  return (
    <svg viewBox="0 0 96 96" className="join-tick h-24 w-24" aria-hidden>
      <circle cx="48" cy="48" r="46" fill="var(--accent-strong)" />
      <path d="M31 50 43 62 66 37" fill="none" stroke="#fff" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const TALL = "min-h-[3.25rem] w-full rounded-2xl !text-[1.0625rem]";

export function Main({
  children,
  onClick,
  href,
  download,
  loading,
  disabled,
  type = "button",
  form,
}: {
  children: ReactNode;
  onClick?: () => void;
  href?: string;
  download?: boolean;
  loading?: boolean;
  disabled?: boolean;
  type?: "button" | "submit";
  form?: string;
}) {
  if (href) {
    return (
      <a
        href={href}
        download={download || undefined}
        onClick={onClick}
        className={cn(
          TALL,
          "inline-flex items-center justify-center gap-2 bg-[var(--accent)] px-5 font-medium text-[var(--on-accent)] transition hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]"
        )}
      >
        {children}
      </a>
    );
  }
  return (
    <Button type={type} form={form} variant="primary" onClick={onClick} loading={loading} disabled={disabled} className={TALL}>
      {children}
    </Button>
  );
}

/** The other way: "Later", "Carry on here". Always there, never loud. */
export function Quiet({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <Button variant="ghost" onClick={onClick} disabled={disabled} className={cn(TALL, "text-[var(--text-muted)]")}>
      {children}
    </Button>
  );
}

export function Trouble({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="mt-4 max-w-[22rem] text-sm leading-relaxed text-[var(--danger)]">
      {children}
    </p>
  );
}

/** What to do, in order, when it isn't one tap. */
export function Steps({ children }: { children: ReactNode[] }) {
  return (
    <ol className="mt-6 w-full max-w-[22rem] divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4 text-left shadow-[var(--shadow-sm)]">
      {children.filter(Boolean).map((c, i) => (
        <li key={i} className="flex items-start gap-3 py-3 text-[0.9375rem] leading-snug">
          <span
            aria-hidden
            className="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--surface-2)] text-xs font-semibold text-[var(--text-muted)]"
          >
            {i + 1}
          </span>
          <span className="min-w-0">{c}</span>
        </li>
      ))}
    </ol>
  );
}
