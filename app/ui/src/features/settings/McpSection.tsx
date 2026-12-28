import { Plug, Plus, RotateCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Badge, Button, Callout, ConfirmDialog, EmptyState, IconButton, Input, SegmentedControl, Select, Spinner, toast, type Tone } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { McpScope, McpServer, McpServerSpec, McpStatus } from "@/protocol";
import { useProjects, useProviders } from "@/stores";
import { href } from "@/app/router";
import { SectionTitle } from "./ui";

const EVERY_PROJECT = "*";

const STATUS: Record<McpStatus, { label: string; tone: Tone }> = {
  connected: { label: "Connected", tone: "success" },
  needs_sign_in: { label: "Needs sign-in", tone: "warning" },
  failed: { label: "Not answering", tone: "danger" },
  pending: { label: "Waiting for your yes", tone: "warning" },
  not_configured: { label: "Not set up", tone: "neutral" },
  unknown: { label: "Unknown", tone: "neutral" },
};

const ORIGIN_NOTE: Record<McpServer["origin"], string | null> = {
  own: null,
  plugin: "From a plugin",
  account: "From your account",
};

/** `KEY=value` lines (or `Name: value` for headers) as a map; lines that are neither are named. */
export function parsePairs(text: string, separator: "=" | ":"): { pairs: Record<string, string>; bad: string[] } {
  const pairs: Record<string, string> = {};
  const bad: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const at = line.indexOf(separator);
    const key = at > 0 ? line.slice(0, at).trim() : "";
    if (!key || /\s/.test(key)) {
      bad.push(line.length > 24 ? `${line.slice(0, 24)}…` : line);
      continue;
    }
    pairs[key] = line.slice(at + 1).trim();
  }
  return { pairs, bad };
}

/** A command line split into its words; "double" and 'single' quotes keep spaces together. */
export function splitCommand(text: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1] ?? m[2] ?? m[3] ?? "");
  return out;
}

/**
 * The MCP servers of an agent: the tools other programs give it. The agent's own program
 * lists, adds and removes them, so what is here is what the agent uses, in this app and in
 * its terminal alike. Nothing a server signs in with is kept by this app.
 */
export function McpSection() {
  const providers = useProviders();
  const able = useMemo(() => providers.filter((p) => p.installed && p.capabilities.mcp_settings), [providers]);
  const { projects } = useProjects();
  const [providerId, setProviderId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState(EVERY_PROJECT);
  const provider = able.find((p) => p.id === providerId) ?? able[0] ?? null;

  const [servers, setServers] = useState<McpServer[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<McpServer | null>(null);
  const round = useRef(0);

  const load = useCallback(async () => {
    if (!provider) return;
    const mine = ++round.current;
    setLoading(true);
    setError(null);
    try {
      const got = await call("mcp.list", { provider_id: provider.id, project_id: projectId === EVERY_PROJECT ? null : projectId });
      if (mine === round.current) setServers(got.servers);
    } catch (e) {
      if (mine === round.current) {
        setError(errorMessage(e));
        setServers(null);
      }
    } finally {
      if (mine === round.current) setLoading(false);
    }
  }, [provider, projectId]);

  useEffect(() => {
    setServers(null);
    void load();
  }, [load]);

  if (!able.length) {
    return (
      <section aria-labelledby="mcp-title">
        <SectionTitle title="MCP servers" intro="Tools that other programs give your agents: a database, a browser, your issue tracker." />
        <EmptyState
          compact
          icon={<Plug />}
          title="No agent here can have its servers managed yet"
          description="Claude Code can, once it is installed. For other agents, use the agent's own program."
        />
      </section>
    );
  }

  const project = projects.find((p) => p.id === projectId) ?? null;

  return (
    <section>
      <SectionTitle
        title="MCP servers"
        intro={
          <>
            Tools that other programs give your agents: a database, a browser, your issue tracker. {provider?.name} keeps these itself, so a server added
            here also works in its terminal. New threads use it; a thread already open picks it up when its agent next starts. To give one to every agent,
            use{" "}
            <a href={href({ name: "plugins" })} className="text-fg underline underline-offset-2 focus-ring">
              Plugins
            </a>
            .
          </>
        }
        action={
          <>
            <IconButton size="sm" label="Check the servers again" icon={<RotateCw />} disabled={loading} onClick={() => void load()} />
            <Button size="sm" variant="primary" icon={<Plus />} onClick={() => setAdding(true)}>
              Add a server
            </Button>
          </>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        {able.length > 1 ? (
          <Select
            size="sm"
            aria-label="Agent"
            value={provider?.id ?? ""}
            onChange={(v) => setProviderId(v)}
            options={able.map((p) => ({ value: p.id, label: p.name }))}
          />
        ) : null}
        <Select
          size="sm"
          aria-label="Project"
          value={projectId}
          onChange={setProjectId}
          options={[{ value: EVERY_PROJECT, label: "Every project (your own servers)" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
        />
        {loading ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-fg-muted">
            <Spinner size="sm" label="Checking the servers" /> {provider?.name} is checking each server…
          </span>
        ) : null}
      </div>

      {adding && provider ? (
        <AddServer
          providerId={provider.id}
          providerName={provider.name}
          project={project}
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            void load();
          }}
        />
      ) : null}

      {error ? (
        <Callout tone="danger" title="The servers couldn't be listed" action={<Button size="sm" onClick={() => void load()}>Try again</Button>}>
          {error}
        </Callout>
      ) : servers && servers.length === 0 ? (
        <EmptyState
          compact
          icon={<Plug />}
          title={project ? `No servers for ${project.name} yet` : "No servers yet"}
          description="Add one to give the agent a new set of tools."
        />
      ) : servers ? (
        <ul className="divide-y divide-border-subtle rounded-lg border border-border" aria-label="MCP servers">
          {servers.map((s) => {
            const st = STATUS[s.status];
            const note = ORIGIN_NOTE[s.origin];
            return (
              <li key={s.name} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm font-medium text-fg">{s.name}</span>
                    {s.transport ? <span className="shrink-0 text-2xs uppercase tracking-wide text-fg-subtle">{s.transport}</span> : null}
                    {note ? <span className="shrink-0 text-xs text-fg-subtle">{note}</span> : null}
                  </div>
                  {s.target ? (
                    <div className="truncate font-mono text-xs text-fg-muted" title={s.target}>
                      {s.target}
                    </div>
                  ) : null}
                </div>
                <span title={s.status_text}>
                  <Badge tone={st.tone}>{st.label}</Badge>
                </span>
                {s.origin === "own" ? (
                  <IconButton size="sm" label={`Remove ${s.name}`} icon={<Trash2 />} onClick={() => setRemoving(s)} />
                ) : (
                  <span className="size-7 shrink-0" aria-hidden />
                )}
              </li>
            );
          })}
        </ul>
      ) : null}

      {servers?.some((s) => s.status === "needs_sign_in" || s.status === "pending") ? (
        <p className="mt-2 text-xs text-fg-subtle">
          A server that needs a sign-in or your yes is finished in {provider?.name} itself: run it in a terminal and type /mcp.
        </p>
      ) : null}

      <ConfirmDialog
        open={!!removing}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing?.name ?? "this server"}?`}
        description={`${provider?.name ?? "The agent"} forgets it, here and in its terminal. It can be added again.`}
        confirmLabel="Remove"
        destructive
        onConfirm={async () => {
          if (!removing || !provider) return;
          await call("mcp.remove", { provider_id: provider.id, project_id: projectId === EVERY_PROJECT ? null : projectId, name: removing.name });
          toast.success(`${removing.name} removed`);
          setRemoving(null);
          void load();
        }}
      />
    </section>
  );
}

type Kind = "stdio" | "http" | "sse";

function AddServer({
  providerId,
  providerName,
  project,
  onClose,
  onAdded,
}: {
  providerId: string;
  providerName: string;
  project: { id: string; name: string } | null;
  onClose: () => void;
  onAdded: () => void;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Kind>("stdio");
  const [command, setCommand] = useState("");
  const [url, setUrl] = useState("");
  const [extra, setExtra] = useState("");
  const [scope, setScope] = useState<McpScope>(project ? "local" : "user");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nameOk = /^[A-Za-z0-9_-]{1,64}$/.test(name) && !name.startsWith("-");
  const words = splitCommand(command);
  const { pairs, bad } = parsePairs(extra, kind === "stdio" ? "=" : ":");
  const targetOk = kind === "stdio" ? words.length > 0 : /^https?:\/\/\S+$/.test(url.trim());
  const ready = nameOk && targetOk && bad.length === 0 && !busy;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    const server: McpServerSpec =
      kind === "stdio"
        ? { type: "stdio", command: words[0]!, args: words.slice(1), env: pairs }
        : { type: kind, url: url.trim(), headers: pairs };
    setBusy(true);
    setError(null);
    try {
      await call("mcp.add", { provider_id: providerId, project_id: scope === "user" ? null : (project?.id ?? null), scope, name, server });
      toast.success(`${name} added`);
      onAdded();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} aria-label="Add a server" className="mb-4 rounded-lg border border-border bg-surface p-3">
      <h2 className="mb-2 text-sm font-medium text-fg">Add a server to {providerName}</h2>
      <div className="flex flex-wrap gap-3">
        <label className="block min-w-40 flex-1 text-xs text-fg-muted">
          Name
          <Input
            size="sm"
            className="mt-1"
            aria-label="Server name"
            placeholder="github"
            value={name}
            invalid={name !== "" && !nameOk}
            onChange={(e) => setName(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            autoFocus
          />
          <span className="mt-1 block text-fg-subtle">Letters, digits, - and _.</span>
        </label>
        <div className="text-xs text-fg-muted">
          Kind
          <div className="mt-1">
            <SegmentedControl<Kind>
              size="sm"
              aria-label="Kind of server"
              value={kind}
              onChange={setKind}
              segments={[
                { value: "stdio", label: "Program" },
                { value: "http", label: "Address" },
                { value: "sse", label: "Address (SSE)" },
              ]}
            />
          </div>
        </div>
      </div>

      {kind === "stdio" ? (
        <label className="mt-3 block text-xs text-fg-muted">
          Command
          <Input
            size="sm"
            className="mt-1 font-mono"
            aria-label="Command"
            placeholder="npx -y @modelcontextprotocol/server-filesystem ."
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <span className="mt-1 block text-fg-subtle">The program and what it is given, as you would type it. It runs on this computer as you.</span>
        </label>
      ) : (
        <label className="mt-3 block text-xs text-fg-muted">
          Address
          <Input
            size="sm"
            className="mt-1 font-mono"
            aria-label="Address"
            placeholder="https://mcp.example.com/mcp"
            value={url}
            invalid={url !== "" && !targetOk}
            onChange={(e) => setUrl(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
      )}

      <label className="mt-3 block text-xs text-fg-muted">
        {kind === "stdio" ? "Environment variables (optional)" : "Headers (optional)"}
        <textarea
          aria-label={kind === "stdio" ? "Environment variables" : "Headers"}
          className="focus-ring mt-1 block h-16 w-full resize-y rounded-md border border-border bg-canvas px-2 py-1 font-mono text-xs text-fg"
          placeholder={kind === "stdio" ? "API_KEY=…\nREGION=eu" : "Authorization: Bearer …"}
          value={extra}
          onChange={(e) => setExtra(e.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
        <span className={bad.length ? "mt-1 block text-danger-text" : "mt-1 block text-fg-subtle"}>
          {bad.length
            ? `Not ${kind === "stdio" ? "NAME=value" : "Name: value"}: ${bad.join(", ")}`
            : `One per line, ${kind === "stdio" ? "NAME=value" : "Name: value"}. Handed to ${providerName} and kept nowhere by this app.`}
        </span>
      </label>

      <div className="mt-3 text-xs text-fg-muted">
        For
        <div className="mt-1">
          <SegmentedControl<McpScope>
            size="sm"
            aria-label="Who the server is for"
            value={scope}
            onChange={setScope}
            segments={[
              ...(project
                ? [
                    { value: "local" as const, label: `${project.name}, only me` },
                    { value: "project" as const, label: `${project.name}, everyone` },
                  ]
                : []),
              { value: "user" as const, label: "All my projects" },
            ]}
          />
        </div>
        <span className="mt-1 block text-fg-subtle">
          {scope === "project"
            ? "Written to .mcp.json in the project, to be shared with it. Do not put a secret in a shared server."
            : scope === "local"
              ? "Kept on this computer, for this project."
              : project
                ? "Kept on this computer, for every project."
                : "Kept on this computer, for every project. Pick a project above to add one for it alone."}
        </span>
      </div>

      {error ? (
        <Callout tone="danger" className="mt-3">
          {error}
        </Callout>
      ) : null}

      <div className="mt-3 flex justify-end gap-2">
        <Button size="sm" variant="ghost" type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={!ready}>
          {busy ? "Adding…" : "Add"}
        </Button>
      </div>
    </form>
  );
}
