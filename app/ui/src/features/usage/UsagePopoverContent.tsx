import { href } from "@/app/router";
import { useProject } from "@/stores";
import { UsageMeters } from "./UsageMeters";
import { DEFAULT_HOLD_PERCENT } from "./usage";

/** The point where the project in view holds work back (the default when it does not say). */
export function useHoldPercent(projectId: string | null | undefined, given?: number): number {
  const project = useProject(projectId ?? undefined);
  return given ?? project?.setup.usage.slow_at_percent ?? DEFAULT_HOLD_PERCENT;
}

/**
 * What a usage popover holds: every subscription window as a bar, and the point where work is
 * held back, with the way to change it when a project is in view.
 */
export function UsagePopoverContent({ projectId, holdPercent }: { projectId?: string | null; holdPercent?: number }) {
  const project = useProject(projectId ?? undefined);
  const hold = useHoldPercent(projectId, holdPercent);
  return (
    <div>
      <div className="text-sm font-medium text-fg">Your subscriptions</div>
      <UsageMeters compact holdPercent={hold} className="mt-1" />
      <p className="mt-2 border-t border-border pt-2 text-xs text-fg-muted">
        Work is held back from an agent at {hold}% used.
        {project ? (
          <>
            {" "}
            Change it in{" "}
            <a href={href({ name: "project-setup", projectId: project.id })} className="rounded-xs text-accent-text underline-offset-2 hover:underline focus-ring">
              the project's setup
            </a>
            .
          </>
        ) : null}
      </p>
    </div>
  );
}
