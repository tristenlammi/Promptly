import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Badge, Callout, ErrorState, Skeleton } from "@/components/ui";
import { resetsIn } from "@/lib/format";
import type { ProviderInfo } from "@/protocol";
import { useProviders, useProvidersStore, useRateLimits } from "@/stores";
import { CheckAgainButton, ProviderSetup, ProviderStateBadge, UpdateNotice, providerLabel, providerState } from "@/components/providers";
import { SectionTitle } from "./ui";

export function ProvidersSection() {
  const providers = useProviders();
  const status = useProvidersStore((s) => s.status);
  const error = useProvidersStore((s) => s.error);
  return (
    <>
      <SectionTitle title="Providers" action={<CheckAgainButton />} />
      <Callout tone="neutral" icon={<ShieldCheck />} className="mb-4">
        This app starts each agent's own program on this computer and uses the sign-in that program already has. It never sees
        or stores a password, key or token. You sign in to each agent in a terminal, the way its maker intends.
      </Callout>
      {status === "loading" || status === "idle" ? (
        <Skeleton className="h-24 w-full" />
      ) : status === "error" ? (
        <ErrorState title="Couldn't look for agents" message={error} />
      ) : providers.length === 0 ? (
        <p className="text-sm text-fg-muted">No agents were found on this computer.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {providers.map((p) => (
            <li key={p.id}>
              <ProviderCard provider={p} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2 text-xs">
      <dt className="w-16 shrink-0 text-fg-subtle">{label}</dt>
      <dd className="min-w-0 flex-1 break-words text-fg-muted">{children}</dd>
    </div>
  );
}

export function ProviderCard({ provider: p }: { provider: ProviderInfo }) {
  const state = providerState(p);
  return (
    <section aria-label={p.name} className="rounded-lg border border-border bg-surface p-3.5 shadow-xs">
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-md font-medium text-fg">{providerLabel(p)}</h2>
        <ProviderStateBadge provider={p} />
      </div>

      {p.installed ? (
        <dl className="mt-2 flex flex-col gap-1">
          {p.version ? <Fact label="Version">{p.version}</Fact> : null}
          {p.path ? (
            <Fact label="Program">
              <span className="font-mono">{p.path}</span>
            </Fact>
          ) : null}
          <Fact label="Sign-in">
            <SignIn provider={p} />
          </Fact>
        </dl>
      ) : null}

      <UpdateNotice provider={p} className="mt-2.5" />

      {p.auth.method === "api_key" && p.installed ? (
        <Callout tone="warning" className="mt-2.5">
          {p.name} is using an API key. Usage is billed to that key, not to a subscription plan.
        </Callout>
      ) : null}

      {p.problem ? (
        <Callout tone="danger" title={`${p.name} can't be used right now`} className="mt-2.5">
          {p.problem}
        </Callout>
      ) : null}

      {state !== "ready" ? (
        <div className="mt-3">
          <ProviderSetup provider={p} />
        </div>
      ) : null}

      {p.installed && p.models.length ? (
        <div className="mt-3">
          <h3 className="mb-1 text-xs font-medium text-fg-subtle">Models</h3>
          <ul className="flex flex-wrap gap-1">
            {p.models.map((m) => (
              <li key={m.id} title={m.description ?? undefined}>
                <Badge mono>
                  {m.name}
                  {m.is_default ? " (default)" : ""}
                </Badge>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {p.installed ? <Limits providerId={p.id} /> : null}
    </section>
  );
}

function SignIn({ provider: p }: { provider: ProviderInfo }) {
  const { status, account, plan, method } = p.auth;
  if (status === "signed_out") return <>Not signed in</>;
  if (status === "unknown") return <>Not checked. It shows up once you start a thread.</>;
  const how = method === "api_key" ? "API key" : method === "subscription" ? "subscription" : null;
  const parts = [account, plan, how].filter(Boolean);
  return <>Signed in{parts.length ? `: ${parts.join(", ")}` : ""}</>;
}

function Limits({ providerId }: { providerId: string }) {
  const limits = useRateLimits(providerId);
  const [now] = useState(() => Date.now());
  if (!limits || limits.windows.length === 0) return null;
  return (
    <div className="mt-3">
      <h3 className="mb-1 text-xs font-medium text-fg-subtle">Plan limits</h3>
      <ul className="flex flex-col gap-1">
        {limits.windows.map((w) => (
          <li key={w.label} className="flex items-center gap-2 text-xs text-fg-muted">
            <span className="w-40 shrink-0 truncate">{w.label}</span>
            {w.used_percent != null ? (
              <>
                <span
                  role="progressbar"
                  aria-label={`${w.label} used`}
                  aria-valuenow={Math.round(w.used_percent)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  className="h-1.5 w-28 overflow-hidden rounded-full bg-muted"
                >
                  <span
                    className={w.used_percent >= 90 ? "block h-full bg-danger" : w.used_percent >= 70 ? "block h-full bg-warning" : "block h-full bg-accent"}
                    style={{ width: `${Math.min(100, Math.max(0, w.used_percent))}%` }}
                  />
                </span>
                <span>{Math.round(w.used_percent)}% used</span>
              </>
            ) : (
              <span>{w.status ?? "status unknown"}</span>
            )}
            {w.resets_at ? <span className="text-fg-subtle">{resetsIn(w.resets_at, now)}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
