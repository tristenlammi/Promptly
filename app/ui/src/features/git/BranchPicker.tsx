import { Check, ChevronDown, GitBranch, Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { Button, Input, Popover, Select } from "@/components/ui";
import { call } from "@/lib/engine";
import type { GitBranch as Branch, GitBranchesResult } from "@/protocol";
import { putGitStatus } from "@/stores";
import { useGitCommand } from "./commandBus";
import { useGit } from "./useGit";

/** Remote branches that have no local branch of the same name yet. */
function listBranches(data: GitBranchesResult | null): { local: Branch[]; remote: Branch[] } {
  const all = data?.branches ?? [];
  const local = all.filter((b) => !b.remote);
  const names = new Set(local.map((b) => b.name));
  const remote = all.filter((b) => b.remote && !names.has(b.name.replace(/^[^/]+\//, "")));
  return { local, remote };
}

export function BranchPicker({ data, reload, disabled }: { data: GitBranchesResult | null; reload: () => Promise<void>; disabled?: boolean }) {
  const { workspace, git, running, run } = useGit();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"list" | "create">("list");
  const [query, setQuery] = useState("");
  const [newName, setNewName] = useState("");
  const [from, setFrom] = useState("");
  const [error, setError] = useState<string | null>(null);

  const { local, remote } = useMemo(() => listBranches(data), [data]);
  const q = query.trim().toLowerCase();
  const matches = (b: Branch) => !q || b.name.toLowerCase().includes(q);
  const shownLocal = local.filter(matches);
  const shownRemote = remote.filter(matches);
  const current = git.branch ?? "";
  const startPoint = from || current || data?.default_branch || "";

  const openPicker = (next: boolean, nextMode: "list" | "create" = "list") => {
    setOpen(next);
    if (next) {
      setMode(nextMode);
      setQuery("");
      setNewName("");
      setFrom("");
      setError(null);
      void reload();
    }
  };

  useGitCommand("branch", () => openPicker(true, "create"));

  const switchTo = async (branch: string) => {
    setError(null);
    const out = await run("checkout", async () => putGitStatus(await call("git.checkout", { workspace, branch, create: false })));
    if (out.ok) setOpen(false);
    else setError(out.message);
  };

  const create = async () => {
    const branch = newName.trim();
    setError(null);
    const out = await run("checkout", async () =>
      putGitStatus(await call("git.checkout", { workspace, branch, create: true, from: startPoint || null })),
    );
    if (out.ok) setOpen(false);
    else setError(out.message);
  };

  const row = (b: Branch) => {
    const taken = !!b.worktree_path;
    const isCurrent = b.current && !b.remote;
    return (
      <li key={`${b.remote}:${b.name}`}>
        <button
          type="button"
          disabled={taken || !!running}
          aria-current={isCurrent || undefined}
          onClick={() => (isCurrent ? setOpen(false) : void switchTo(b.name))}
          className="focus-ring flex w-full items-start gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-hover disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
        >
          <span className="mt-0.5 flex size-3.5 shrink-0 items-center justify-center">{isCurrent ? <Check className="size-3.5 text-accent-text" /> : null}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-mono text-xs">{b.name}</span>
            {taken ? <span className="block text-2xs text-fg-subtle">Checked out in another worktree: {b.worktree_path}</span> : null}
          </span>
        </button>
      </li>
    );
  };

  return (
    <Popover
      open={open}
      onOpenChange={(o) => openPicker(o)}
      className="w-[min(20rem,calc(100vw-1rem))]"
      trigger={
        <button
          type="button"
          disabled={disabled || !!running}
          aria-label={`Branch: ${git.branch ?? "detached"}. Switch or create a branch`}
          className="focus-ring inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border bg-surface px-2 text-sm shadow-xs hover:bg-subtle disabled:opacity-60"
        >
          <GitBranch className="size-3.5 shrink-0 text-fg-subtle" />
          <span className="min-w-0 truncate font-mono text-xs">{git.branch ?? `detached at ${git.head ?? "?"}`}</span>
          <ChevronDown className="size-3.5 shrink-0 text-fg-subtle" />
        </button>
      }
    >
      {mode === "list" ? (
        <div className="flex flex-col gap-1.5">
          <Input
            size="sm"
            autoFocus
            aria-label="Search branches"
            placeholder="Search branches"
            leading={<Search />}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              const first = [...shownLocal, ...shownRemote].find((b) => !b.worktree_path && !(b.current && !b.remote));
              if (first) void switchTo(first.name);
            }}
          />
          <ul aria-label="Branches" className="max-h-64 overflow-y-auto">
            {shownLocal.map(row)}
            {shownRemote.length ? <li className="px-2 pb-0.5 pt-1.5 text-2xs font-medium uppercase tracking-wide text-fg-subtle">On the remote</li> : null}
            {shownRemote.map(row)}
            {!shownLocal.length && !shownRemote.length ? <li className="px-2 py-2 text-xs text-fg-subtle">No branch matches.</li> : null}
          </ul>
          {error ? <p role="alert" className="px-1 text-xs text-danger-text">{error}</p> : null}
          <Button
            size="sm"
            variant="ghost"
            icon={<Plus />}
            className="justify-start"
            onClick={() => {
              setMode("create");
              setNewName(query.trim());
              setError(null);
            }}
          >
            New branch{query.trim() ? ` “${query.trim()}”` : ""}…
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (newName.trim()) void create();
          }}
        >
          <label className="flex flex-col gap-1 text-xs text-fg-muted">
            New branch name
            <Input size="sm" autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="feature/my-change" className="font-mono" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-fg-muted">
            Start from
            <Select
              size="sm"
              aria-label="Start from"
              value={startPoint}
              onChange={setFrom}
              options={local.map((b) => ({ value: b.name, label: b.current ? `${b.name} (current)` : b.name }))}
            />
          </label>
          {error ? <p role="alert" className="text-xs text-danger-text">{error}</p> : null}
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => { setMode("list"); setError(null); }}>
              Back
            </Button>
            <Button size="sm" variant="primary" type="submit" disabled={!newName.trim()} loading={running === "checkout"}>
              Create and switch
            </Button>
          </div>
        </form>
      )}
    </Popover>
  );
}
