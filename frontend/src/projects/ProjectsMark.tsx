import { cn } from "@/utils/cn";

/** Projects' mark, a prompt's ">_": the drawing of its icon. */
export function ProjectsMark({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 512 512" className={cn("shrink-0", className)}>
      <rect width="512" height="512" rx="119" fill="#D97757" />
      <path d="M136 152l104 104-104 104M280 368h96" fill="none" stroke="#fff" strokeWidth={48} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
