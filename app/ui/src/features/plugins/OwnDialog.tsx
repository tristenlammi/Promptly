import { useState } from "react";
import { Button, Dialog, Field, Input, SegmentedControl, Textarea } from "@/components/ui";
import { parsePairs, splitCommand } from "@/features/settings/McpSection";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";

/** A connector the app does not know: an address, or a program with what it is given. */
export function OwnDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (id: string) => void }) {
  const [kind, setKind] = useState<"address" | "program">("address");
  const [name, setName] = useState("");
  const [at, setAt] = useState("");
  const [extra, setExtra] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const program = kind === "program";
  const { pairs, bad } = parsePairs(extra, program ? "=" : ":");
  const ready = !!name.trim() && !!at.trim() && !bad.length && !busy;

  const add = async () => {
    setBusy(true);
    setError(null);
    const [command = "", ...args] = splitCommand(at);
    try {
      const p = await call("plugins.add", { name, server: program ? { type: "program", command, args } : { type: "address", url: at.trim() }, values: pairs });
      onAdded(p.id);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Add your own" description="Any MCP server works. Its page says which address or command to use.">
      <form
        className="flex flex-col gap-4 pb-3 pt-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void add();
        }}
      >
        <SegmentedControl
          aria-label="Kind of plugin"
          className="self-start"
          value={kind}
          onChange={(k) => {
            setKind(k);
            setError(null);
          }}
          segments={[
            { value: "address", label: "Web address" },
            { value: "program", label: "Program on this computer" },
          ]}
        />
        <Field label="Name" htmlFor="own-name">
          <Input id="own-name" autoFocus autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={program ? "Command" : "Address"} htmlFor="own-at" hint={program ? "It runs on this computer as you, so only add one you trust." : "If it wants you to sign in, you do that next, in your browser."}>
          <Input id="own-at" className="font-mono" autoComplete="off" spellCheck={false} placeholder={program ? "npx -y some-server" : "https://example.com/mcp"} value={at} onChange={(e) => setAt(e.target.value)} />
        </Field>
        <Field
          label={program ? "Keys and settings (optional)" : "Headers (optional)"}
          htmlFor="own-extra"
          error={bad.length ? `Write each as ${program ? "NAME=value" : "Name: value"}: ${bad.join(", ")}` : undefined}
          hint={`One on each line, as ${program ? "NAME=value" : "Name: value"}. Kept locked on this computer; agents never see them.`}
        >
          <Textarea id="own-extra" className="font-mono text-xs" rows={2} spellCheck={false} placeholder={program ? "API_KEY=…" : "Authorization: Bearer …"} value={extra} onChange={(e) => setExtra(e.target.value)} />
        </Field>
        {error ? (
          <p role="alert" className="text-sm text-danger-text">
            {error}
          </p>
        ) : null}
        <Button type="submit" variant="primary" size="lg" className="self-end" loading={busy} disabled={!ready}>
          Connect
        </Button>
      </form>
    </Dialog>
  );
}
