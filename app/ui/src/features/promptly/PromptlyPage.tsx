import { useState, type FormEvent, type ReactNode } from "react";
import { PromptlyLogo } from "@/components/Logo";
import { Button, Field, Input, Spinner } from "@/components/ui";
import { shellError, type PpPromptlyState } from "@/lib/shell";
import { promptly } from "./store";

/**
 * What the Promptly side shows while the server's own page is not there to be seen: the
 * question which server, "opening", or that it cannot be reached. Once the page is there it
 * lies over this.
 */
export function PromptlyPage({ state }: { state: PpPromptlyState }) {
  const [other, setOther] = useState(false);
  if (state.status === "none" || other) return <Connect server={state.server} onCancel={state.status === "none" ? undefined : () => setOther(false)} onDone={() => setOther(false)} />;
  if (state.status === "unreachable") {
    return (
      <Sheet title="Can't reach your Promptly">
        <p className="text-fg-muted">
          <span className="font-medium text-fg">{state.server}</span> does not answer. It may be switched off or restarting, or this computer may be offline. It opens by itself as soon as it is back.
        </p>
        <div className="flex gap-2">
          <Button variant="primary" onClick={() => void promptly()?.reload()}>
            Try again
          </Button>
          <Button onClick={() => setOther(true)}>Use another address</Button>
        </div>
      </Sheet>
    );
  }
  return (
    <div className="flex h-full items-center justify-center gap-2 bg-canvas text-sm text-fg-subtle">
      <Spinner size="sm" label={`Opening ${state.server ?? "Promptly"}`} />
      Opening {state.server ?? "Promptly"}…
    </div>
  );
}

function Connect({ server, onCancel, onDone }: { server: string | null; onCancel?: () => void; onDone: () => void }) {
  const [address, setAddress] = useState(server ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await promptly()?.connect(address);
      onDone();
    } catch (why) {
      setError(shellError(why));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title="Open your Promptly">
      <p className="text-fg-muted">Type the address you use to open Promptly in your browser. You sign in on its own page, once.</p>
      <form className="space-y-3" onSubmit={(e) => void submit(e)}>
        <Field label="Address" htmlFor="promptly-address" error={error ?? undefined}>
          <Input id="promptly-address" autoFocus autoComplete="off" spellCheck={false} placeholder="promptly.example.com" value={address} onChange={(e) => setAddress(e.target.value)} />
        </Field>
        <div className="flex gap-2">
          <Button type="submit" variant="primary" loading={busy}>
            Open
          </Button>
          {onCancel ? <Button onClick={onCancel}>Cancel</Button> : null}
        </div>
      </form>
    </Sheet>
  );
}

function Sheet({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex h-full items-center justify-center overflow-auto bg-canvas p-6 text-fg">
      <div className="w-full max-w-sm space-y-4 text-base">
        <PromptlyLogo className="size-10" />
        <h1 className="text-lg font-semibold">{title}</h1>
        {children}
      </div>
    </main>
  );
}
