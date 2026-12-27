import { FileText, FolderOpen, Pencil, Plus, X } from "lucide-react";
import { useCallback, useEffect, useState, type KeyboardEvent } from "react";
import { href } from "@/app/router";
import { Badge, Button, Checkbox, IconButton, Input, Switch, Textarea, toast } from "@/components/ui";
import { buttonClasses } from "@/components/ui/Button";
import { PluginIcon } from "@/features/plugins/PluginIcon";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { getShell } from "@/lib/shell";
import type { Connector, Playbook, ProjectBrief, ShelfItem } from "@/protocol";
import { inProject, usePlugins, useProviders, withProject } from "@/stores";

/**
 * What a project's team goes by beside the map: how the person wants things done, the
 * reference files they put on the shelf, and their playbooks. Each change is kept at once.
 */
export function useBrief(projectId: string | null | undefined) {
  const [brief, setBrief] = useState<ProjectBrief | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    if (!projectId) return;
    try {
      setBrief(await call("brief.get", { project_id: projectId }));
    } catch {
      // Shown as nothing kept; a change says what went wrong.
    }
  }, [projectId]);
  useEffect(() => {
    setBrief(null);
    void reload();
  }, [reload]);
  // The orchestrator writes preferences down as the person talks: look again now and then.
  useEffect(() => {
    const timer = window.setInterval(() => void reload(), 20_000);
    return () => window.clearInterval(timer);
  }, [reload]);
  /** Run a change; true when it was kept. */
  const change = useCallback(async (run: () => Promise<ProjectBrief>): Promise<boolean> => {
    setError(null);
    try {
      setBrief(await run());
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    }
  }, []);
  return { brief, error, change, reload };
}

/** Enter in a field of these cards adds the line; it never sends the form around them. */
function onEnter(run: () => void) {
  return (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    run();
  };
}

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/** How the person wants things done: written down by the orchestrator as they say it, or here. */
export function Preferences({ projectId, compact = false, className }: { projectId: string; compact?: boolean; className?: string }) {
  const { brief, error, change } = useBrief(projectId);
  const [text, setText] = useState("");
  const [everywhere, setEverywhere] = useState(false);
  const [busy, setBusy] = useState(false);
  const list = brief?.preferences ?? [];
  const add = async () => {
    const words = text.trim();
    if (!words || busy) return;
    setBusy(true);
    const kept = await change(() => call("brief.remember", { project_id: projectId, text: words, everywhere }));
    setBusy(false);
    if (kept) setText("");
  };
  return (
    <section aria-label="Preferences" className={cn("flex flex-col gap-2", compact ? "text-xs" : "text-sm", className)}>
      {list.length === 0 ? (
        <p className="text-xs text-fg-subtle">Nothing yet. Tell the orchestrator how you like things done ("use pnpm", "never touch the billing folder") and it writes it down here.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {list.slice(0, compact ? 6 : 100).map((p) => (
            <li key={p.at} className="group flex items-start gap-2 text-xs">
              <span className="w-12 shrink-0 text-fg-subtle">{day(p.at)}</span>
              <span className="min-w-0 flex-1 text-fg-muted">
                {p.text}
                {p.everywhere ? (
                  <Badge tone="neutral" className="ml-1.5 align-middle">
                    Every project
                  </Badge>
                ) : null}
              </span>
              <IconButton
                label="Forget this preference"
                size="sm"
                icon={<X />}
                className="opacity-0 focus:opacity-100 group-hover:opacity-100"
                onClick={() => void change(() => call("brief.forget", { project_id: projectId, at: p.at }))}
              />
            </li>
          ))}
        </ul>
      )}
      {compact ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="A new preference"
            className="min-w-[14rem] flex-1"
            placeholder="Always run the formatter before committing"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onEnter(() => void add())}
          />
          <Checkbox label="Every project" checked={everywhere} onChange={setEverywhere} />
          <Button size="md" loading={busy} disabled={!text.trim()} onClick={() => void add()}>
            Add
          </Button>
        </div>
      )}
      {error ? (
        <p role="alert" className="text-xs text-danger-text">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function shelfKind(i: ShelfItem): string {
  if (!i.exists) return "Not there now";
  if (i.is_dir) return "Folder";
  return `${Math.max(1, Math.ceil(i.bytes / 1024)).toLocaleString()} KB`;
}

/** Reference files and folders, from anywhere on this computer, that the team may read. */
export function Shelf({ projectId, className }: { projectId: string; className?: string }) {
  const { brief, error, change } = useBrief(projectId);
  const [path, setPath] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const shell = getShell();
  const list = brief?.shelf ?? [];
  const set = (shelf: ShelfItem[]) => change(() => call("brief.set_shelf", { project_id: projectId, shelf }));
  const add = async () => {
    const p = path.trim();
    if (!p || busy) return;
    setBusy(true);
    const kept = await set([...list, { path: p, note: note.trim(), exists: false, is_dir: false, bytes: 0 }]);
    setBusy(false);
    if (kept) {
      setPath("");
      setNote("");
    }
  };
  const browse = async (what: "folder" | "file") => {
    try {
      const picked = what === "file" ? await shell?.pickFile?.() : await shell?.pickFolder();
      if (picked) setPath(picked);
    } catch {
      // A dialog is open already.
    }
  };
  return (
    <section aria-label="Shelf" className={cn("flex flex-col gap-2 text-sm", className)}>
      {list.length === 0 ? (
        <p className="text-xs text-fg-subtle">Nothing on the shelf. Add a spec, a design folder or notes, and every helper can read them, wherever they are on this computer.</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {list.map((i) => (
            <li key={i.path} className="group flex items-start gap-2 text-xs">
              <span className="min-w-0 flex-1">
                <span className={cn("block truncate font-mono", i.exists ? "text-fg" : "text-danger-text")} title={i.path}>
                  {i.path}
                </span>
                <span className="text-fg-subtle">
                  {shelfKind(i)}
                  {i.note ? ` · ${i.note}` : ""}
                </span>
              </span>
              <IconButton label={`Take ${i.path} off the shelf`} size="sm" icon={<X />} className="opacity-0 focus:opacity-100 group-hover:opacity-100" onClick={() => void set(list.filter((x) => x.path !== i.path))} />
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="File or folder to add to the shelf"
          className="min-w-[14rem] flex-[2] font-mono"
          placeholder="C:\Work\specs or /home/me/specs/api.md"
          spellCheck={false}
          autoComplete="off"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={onEnter(() => void add())}
        />
        {shell?.pickFile ? (
          <Button size="md" variant="ghost" onClick={() => void browse("file")}>
            <FileText />
            File…
          </Button>
        ) : null}
        {shell ? (
          <Button size="md" variant="ghost" onClick={() => void browse("folder")}>
            <FolderOpen />
            Folder…
          </Button>
        ) : null}
        <Input aria-label="What it is" className="min-w-[10rem] flex-1" placeholder="What it is (optional)" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={onEnter(() => void add())} />
        <Button size="md" loading={busy} disabled={!path.trim()} onClick={() => void add()}>
          Add
        </Button>
      </div>
      <p className="text-xs text-fg-subtle">Agents can read what is here and nothing else outside the project. They cannot change it, and files that usually hold secrets (.env, keys) are never read.</p>
      {error ? (
        <p role="alert" className="text-xs text-danger-text">
          {error}
        </p>
      ) : null}
    </section>
  );
}

const EMPTY: Playbook = { name: "", when: "", text: "" };

/** How the person wants a kind of job done, for any helper on any agent. */
export function Playbooks({ projectId, className }: { projectId: string; className?: string }) {
  const { brief, error, change } = useBrief(projectId);
  // The playbook being written: its place in the list, or the list's length for a new one.
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState<Playbook>(EMPTY);
  const [busy, setBusy] = useState(false);
  const list = brief?.playbooks ?? [];
  const set = (playbooks: Playbook[]) => change(() => call("brief.set_playbooks", { project_id: projectId, playbooks }));
  const open = (i: number) => {
    setDraft(list[i] ?? EMPTY);
    setEditing(i);
  };
  const save = async () => {
    if (editing === null || busy) return;
    setBusy(true);
    const next = [...list];
    next[editing] = draft;
    const kept = await set(next);
    setBusy(false);
    if (kept) setEditing(null);
  };
  return (
    <section aria-label="Playbooks" className={cn("flex flex-col gap-2 text-sm", className)}>
      {list.length === 0 && editing === null ? (
        <p className="text-xs text-fg-subtle">None yet. A playbook is a way of working you write once, such as a review checklist; the orchestrator tells helpers to follow it, whichever agent they run on.</p>
      ) : null}
      <ul className="flex flex-col gap-1.5">
        {list.map((p, i) =>
          editing === i ? null : (
            <li key={p.name} className="group flex items-start gap-2 text-xs">
              <span className="min-w-0 flex-1">
                <span className="font-mono text-fg">{p.name}</span>
                <span className="block text-fg-subtle">{p.when}</span>
              </span>
              <IconButton label={`Change the playbook ${p.name}`} size="sm" icon={<Pencil />} className="opacity-0 focus:opacity-100 group-hover:opacity-100" onClick={() => open(i)} />
              <IconButton label={`Remove the playbook ${p.name}`} size="sm" icon={<X />} className="opacity-0 focus:opacity-100 group-hover:opacity-100" onClick={() => void set(list.filter((_, j) => j !== i))} />
            </li>
          ),
        )}
      </ul>
      {editing === null ? (
        <div>
          <Button size="md" onClick={() => open(list.length)}>
            <Plus />
            New playbook
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2 rounded-md border border-border bg-surface p-2.5">
          <div className="flex flex-wrap gap-2">
            <Input
              aria-label="Playbook name"
              className="w-48 font-mono"
              placeholder="review-checklist"
              spellCheck={false}
              autoComplete="off"
              value={draft.name}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              onKeyDown={onEnter(() => {})}
            />
            <Input
              aria-label="When to use it"
              className="min-w-[14rem] flex-1"
              placeholder="When to use it: before any work is merged"
              value={draft.when}
              onChange={(e) => setDraft((d) => ({ ...d, when: e.target.value }))}
              onKeyDown={onEnter(() => {})}
            />
          </div>
          <Textarea aria-label="What to do" minRows={4} maxRows={16} placeholder={"1. Read the whole diff.\n2. Run the tests.\n3. Say what you could not check."} value={draft.text} onChange={(e) => setDraft((d) => ({ ...d, text: e.target.value }))} />
          <div className="flex items-center gap-2">
            <Button variant="primary" size="md" loading={busy} onClick={() => void save()}>
              Keep
            </Button>
            <Button variant="ghost" size="md" disabled={busy} onClick={() => setEditing(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {error ? (
        <p role="alert" className="text-xs text-danger-text">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/**
 * The skills found on this computer for the project: each is offered to the helpers whose
 * own program does not already load it, unless the person turns it off here.
 */
export function Skills({ projectId, className }: { projectId: string; className?: string }) {
  const { brief, error, change } = useBrief(projectId);
  const providers = useProviders();
  const list = brief?.skills ?? [];
  const agent = (id: string) => providers.find((p) => p.id === id)?.name ?? id;
  return (
    <section aria-label="Skills" className={cn("flex flex-col gap-2 text-sm", className)}>
      {list.length === 0 ? (
        <p className="text-xs text-fg-subtle">
          None found. A skill is a folder with a SKILL.md in <span className="font-mono">.claude/skills</span> or <span className="font-mono">.agents/skills</span>, in this project or in your home folder.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.map((s) => (
            <li key={s.name} className="flex items-start gap-3 text-xs">
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-fg">{s.name}</span>
                  <Badge tone="neutral">{s.source === "project" ? "This project" : "Yours, every project"}</Badge>
                </span>
                <span className="block text-fg-muted">{s.description || "No description."}</span>
                <span className="block truncate text-fg-subtle" title={s.path}>
                  {s.native_to.length ? `${s.native_to.map(agent).join(" and ")} ${s.native_to.length === 1 ? "loads" : "load"} it already; the app gives it to the other agents.` : "The app gives it to every agent."}
                </span>
              </span>
              <Switch
                aria-label={`Offer the skill ${s.name} to this project's helpers`}
                checked={s.on}
                onChange={(on) => void change(() => call("brief.set_skill", { project_id: projectId, name: s.name, on }))}
              />
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-fg-subtle">Skills are read from where they are, each time. A skill that comes with scripts tells the helper to run them, and the helper asks you first as it would for any command.</p>
      {error ? (
        <p role="alert" className="text-xs text-danger-text">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/** A connector's command as one line again, for showing. */
export function commandLine(c: Pick<Connector, "command" | "args">): string {
  return [c.command, ...c.args].map((w) => (/\s/.test(w) || w === "" ? `"${w}"` : w)).join(" ");
}

/**
 * Which of the person's plugins this project's agents get. What was set up here before there
 * were plugins stays until it is removed.
 */
export function Connectors({ projectId, className }: { projectId: string; className?: string }) {
  const { brief, error, change } = useBrief(projectId);
  const { plugins } = usePlugins();
  const list = brief?.connectors ?? [];
  const set = (connectors: Connector[]) => change(() => call("brief.set_connectors", { project_id: projectId, connectors }));
  const on = plugins.filter((p) => p.on);
  return (
    <section aria-label="Plugins" className={cn("flex flex-col gap-3 text-sm", className)}>
      {on.length || list.length ? (
        <ul className="flex flex-col gap-2.5">
          {on.map((p) => (
            <li key={p.id} className="flex items-center gap-3">
              <PluginIcon offer={p.offer} />
              <span className="min-w-0 flex-1 truncate text-fg">{p.name}</span>
              <Switch
                aria-label={`Use ${p.name} in this project`}
                checked={inProject(p, projectId)}
                onChange={(yes) => void call("plugins.update", { id: p.id, projects: withProject(p, projectId, yes), says: {}, values: {} }).catch((e) => toast.error(errorMessage(e)))}
              />
            </li>
          ))}
          {list.map((c) => (
            <li key={c.name} className="group flex items-center gap-3">
              <PluginIcon />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-fg">{c.name}</span>
                <span className="block truncate font-mono text-xs text-fg-subtle" title={commandLine(c)}>
                  {commandLine(c)}
                </span>
              </span>
              <IconButton label={`Remove the connector ${c.name}`} size="sm" icon={<X />} className="opacity-0 focus:opacity-100 group-hover:opacity-100" onClick={() => void set(list.filter((x) => x.name !== c.name))} />
              <Switch aria-label={`Hand the connector ${c.name} to this project's agents`} checked={c.on} onChange={(yes) => void set(list.map((x) => (x.name === c.name ? { ...x, on: yes } : x)))} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-fg-subtle">None yet. A plugin lets agents work in your other apps, like Blender or GitHub.</p>
      )}
      {error ? (
        <p role="alert" className="text-xs text-danger-text">
          {error}
        </p>
      ) : null}
      <a href={href({ name: "plugins" })} className={cn(buttonClasses("secondary", "sm"), "self-start")}>
        {on.length ? "Manage plugins" : "Connect one"}
      </a>
    </section>
  );
}
