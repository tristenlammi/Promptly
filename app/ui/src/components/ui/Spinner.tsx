import { cn } from "@/lib/cn";

const sizes = { xs: "size-3", sm: "size-3.5", md: "size-4", lg: "size-6" };

/** Something is under way. Give it a `label` when nothing else on screen says what. */
export function Spinner({
  size = "md",
  className,
  label = "Loading",
}: {
  size?: keyof typeof sizes;
  className?: string;
  label?: string;
}) {
  return (
    <svg
      role="status"
      aria-label={label}
      viewBox="0 0 16 16"
      fill="none"
      className={cn("shrink-0 animate-spin text-current", sizes[size], className)}
    >
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2" />
      <path d="M14.5 8A6.5 6.5 0 0 0 8 1.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
