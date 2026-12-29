import { Bot, FolderPlus } from "lucide-react";
import { useState } from "react";
import { Button, Callout, Field, Input } from "@/components/ui";
import { addProject } from "@/features/sidebar/ops";
import { errorMessage } from "@/lib/engine/types";
import { CheckAgainButton, ProviderSetup, ProviderStateBadge, ProviderSetupCallout, providerLabel, providerState } from "@/components/providers";
import { getShell } from "@/lib/shell";
import { isProviderReady, useProviders, useProvidersStore } from "@/stores";
import type { ProviderInfo } from "@/protocol";

export { ProviderSetupCallout };

/*
 * The first minute: what the app is, which agents it found, and a folder to open.
 */

export function Welcome() {
  const providers = useProviders();
  const status = useProvidersStore((s) => s.status);
  const elsewhere = useProvidersStore((s) => s.elsewhere);
  const anyReady = providers.some(isProviderReady);
  const shell = getShell();

  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = async (folder: string) => {
    setBusy(true);
    setError(null);
    try {
      // The same way in as the sidebar's: a folder that is a project already just opens.
      await addProject(folder);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const choose = async () => {
    if (!shell) return;
    setBusy(true);
    setError(null);
    try {
      const folder = await shell.pickFolder();
      if (folder) await open(folder);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-8 px-6 py-12">
        <header>
          <h1 className="text-2xl font-semibold text-fg">Welcome</h1>
          <p className="mt-1.5 text-md text-fg-muted">
            A calm place to work with the coding agents already on this computer, side by side, using your own sign-ins.
          </p>
        </header>

        <section aria-labelledby="welcome-agents">
          <div className="mb-2 flex items-center gap-2">
            <h2 id="welcome-agents" className="flex-1 text-sm font-medium text-fg">
              Your agents
            </h2>
            <CheckAgainButton size="sm" />
          </div>
          {status === "ready" && providers.length > 0 && !anyReady ? (
            <Callout tone="warning" className="mb-3" title="You need at least one agent to get started">
              Install one of the agents below, or sign in to one you already have, then press Check again. You sign in in a
              terminal; this app never sees your password.
            </Callout>
          ) : null}
          {status === "ready" && providers.length === 0 ? (
            <Callout tone="warning" className="mb-3" title="No agents were found on this computer">
              Install a coding agent such as Claude Code or Codex, sign in to it in a terminal, then press Check again.
            </Callout>
          ) : null}
          {!anyReady
            ? elsewhere.map((p) => (
                <Callout key={p.id} tone="info" className="mb-3" title={p.name}>
                  It already answers in the browser's chat here. To work on the files of this computer, an agent has to be on this
                  computer. To work on the projects over there, open Projects in Promptly, on the Promptly side.
                </Callout>
              ))
            : null}
          <ul className="flex flex-col divide-y divide-border-subtle rounded-card border border-border bg-surface">
            {providers.map((p) => (
              <AgentRow key={p.id} provider={p} />
            ))}
          </ul>
        </section>

        <section aria-labelledby="welcome-project">
          <h2 id="welcome-project" className="mb-2 text-sm font-medium text-fg">
            Open a project
          </h2>
          {shell ? (
            <Button variant="primary" size="lg" icon={<FolderPlus />} loading={busy} autoFocus onClick={() => void choose()}>
              Choose a folder…
            </Button>
          ) : (
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (path.trim() && !busy) void open(path.trim());
              }}
            >
              <Field
                label="Folder path"
                htmlFor="welcome-path"
                className="flex-1"
                hint="The full path of a folder on the computer the engine runs on."
              >
                <Input
                  id="welcome-path"
                  autoFocus
                  placeholder="/home/you/code/my-app"
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                />
              </Field>
              <Button type="submit" variant="primary" icon={<FolderPlus />} loading={busy} disabled={!path.trim()} className="mb-[1.375rem]">
                Open project
              </Button>
            </form>
          )}
          {error ? (
            <p role="alert" className="mt-2 text-sm text-danger-text">
              {error}
            </p>
          ) : null}
        </section>
      </div>
    </div>
  );
}

function AgentRow({ provider: p }: { provider: ProviderInfo }) {
  const state = providerState(p);
  return (
    <li className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <Bot className="size-4 shrink-0 text-fg-subtle" />
        <span className="min-w-0 flex-1 truncate text-sm text-fg">{providerLabel(p)}</span>
        <ProviderStateBadge provider={p} />
      </div>
      {p.problem ? <p className="pl-6 text-sm text-danger-text">{p.problem}</p> : null}
      {state === "needs_sign_in" || state === "not_installed" ? (
        <div className="pl-6">
          <ProviderSetup provider={p} />
        </div>
      ) : null}
    </li>
  );
}
