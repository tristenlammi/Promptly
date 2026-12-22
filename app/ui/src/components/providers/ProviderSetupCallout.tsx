import { Callout } from "@/components/ui";
import { href } from "@/app/router";
import { isProviderReady, useProviders, useProvidersStore } from "@/stores";

/**
 * One line and a button, for any place that wants to say "no agent is ready yet". Renders
 * nothing while agents are loading or when at least one is ready.
 */
export function ProviderSetupCallout({ className, onNavigate }: { className?: string; onNavigate?: () => void }) {
  const providers = useProviders();
  const status = useProvidersStore((s) => s.status);
  if (status !== "ready" || providers.some(isProviderReady)) return null;
  return (
    <Callout
      tone="warning"
      className={className}
      action={
        <a
          href={href({ name: "settings", section: "providers" })}
          onClick={onNavigate}
          className="inline-flex h-6 items-center rounded-md border border-border bg-surface px-2 text-xs font-medium text-fg shadow-xs hover:bg-subtle focus-ring"
        >
          Set up an agent
        </a>
      }
    >
      No coding agent is ready yet. Install one, or sign in to one you have.
    </Callout>
  );
}
