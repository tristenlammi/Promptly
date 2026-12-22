import { ExternalLink, SquareTerminal } from "lucide-react";
import { Badge, Button } from "@/components/ui";
import { openExternal } from "@/lib/openExternal";
import type { Hint, ProviderInfo } from "@/protocol";
import { isProviderReady } from "@/stores";
import { runInTerminal, useRunWorkspace, useTerminalRunAvailable } from "./terminalRun";
import { CommandLine } from "./CommandLine";

export type ProviderState = "ready" | "needs_sign_in" | "not_installed" | "problem";

/** Where a provider stands, in one word. */
export function providerState(p: ProviderInfo): ProviderState {
  if (!p.installed) return "not_installed";
  if (p.problem) return "problem";
  if (!isProviderReady(p)) return "needs_sign_in";
  return "ready";
}

/** The name to show: the fake provider is the demo agent. */
export function providerLabel(p: ProviderInfo): string {
  return p.id === "fake" ? "Demo agent (no sign-in needed)" : p.name;
}

const STATE_BADGE: Record<ProviderState, { tone: "success" | "warning" | "danger" | "neutral"; text: string }> = {
  ready: { tone: "success", text: "Ready" },
  needs_sign_in: { tone: "warning", text: "Needs sign-in" },
  not_installed: { tone: "neutral", text: "Not installed" },
  problem: { tone: "danger", text: "Can't be used" },
};

export function ProviderStateBadge({ provider }: { provider: ProviderInfo }) {
  const b = STATE_BADGE[providerState(provider)];
  return <Badge tone={b.tone}>{b.text}</Badge>;
}

/**
 * What to do about an agent that is not ready: the sentence the engine gave, the command with
 * a copy button, a docs link, and for sign-in a button that runs the command in the app's
 * terminal (when the terminal and a project are there; otherwise copy only, and it says so).
 */
export function ProviderSetup({ provider }: { provider: ProviderInfo }) {
  const state = providerState(provider);
  if (state === "ready") return null;
  const signIn = state === "needs_sign_in";
  const hint: Hint | null | undefined = state === "not_installed" ? provider.install_hint : signIn ? provider.sign_in_hint : null;
  if (!hint) {
    if (state === "not_installed") return <p className="text-sm text-fg-muted">{provider.name} is not installed on this computer.</p>;
    if (signIn) return <p className="text-sm text-fg-muted">Sign in to {provider.name} in a terminal, the way its maker describes, then check again.</p>;
    return null;
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-fg-muted">{hint.text}</p>
      {hint.command ? <CommandLine command={hint.command} /> : null}
      <div className="flex flex-wrap items-center gap-2">
        {signIn && hint.command ? <RunInTerminal provider={provider} command={hint.command} /> : null}
        {hint.url ? (
          <Button size="sm" variant="ghost" icon={<ExternalLink />} onClick={() => openExternal(hint.url!)}>
            Documentation
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function RunInTerminal({ provider, command }: { provider: ProviderInfo; command: string }) {
  const available = useTerminalRunAvailable();
  const workspace = useRunWorkspace();
  if (!available)
    return <span className="text-xs text-fg-subtle">The terminal is not available here: copy the command and run it in your own terminal.</span>;
  if (!workspace)
    return <span className="text-xs text-fg-subtle">Open a project to run this in the app's terminal, or copy it and run it in your own.</span>;
  return (
    <Button
      size="sm"
      icon={<SquareTerminal />}
      onClick={() => runInTerminal({ workspace, command, title: `Sign in to ${provider.name}` })}
    >
      Run in terminal
    </Button>
  );
}
