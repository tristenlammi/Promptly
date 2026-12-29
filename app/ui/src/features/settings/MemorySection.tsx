import { BookOpenText, RotateCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Button, Callout, EmptyState, IconButton, Select, Spinner, toast } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { MemoryFile, MemoryScope } from "@/protocol";
import { navigate } from "@/app/router";
import { upsertThread, useProjects } from "@/stores";
import { SectionTitle } from "./ui";

const EVERY_PROJECT = "*";

const SCOPE: Record<MemoryScope, string> = {
  project: "This project, shared",
  project_private: "This project, only you",
  user: "All your projects",
};

/** The last part of a path, whichever way its slashes lean. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/**
 * What the project's orchestrator is asked when the person wants an instruction file drafted:
 * read the project, write the file from what is really there, and show it before it is kept.
 */
export function draftRequest(name: string, readers: readonly string[], others: readonly string[]): string {
  const who = readers.length ? readers.join(", ") : "the agents";
  const agree = others.length ? ` ${others.join(" and ")} ${others.length === 1 ? "is" : "are"} already there: keep what ${others.length === 1 ? "it says" : "they say"} and make the new file agree with ${others.length === 1 ? "it" : "them"}.` : "";
  return [
    `Draft the instruction file ${name} at the top of this project. It is what ${who} read at the start of every conversation here.`,
    "Have the project read first (its map, its build and package files, its README, its tests), then write the file from what is found there:",
    "- what the project is, in two or three sentences;",
    "- how to install, build, run and test it, with the exact commands;",
    "- how the code is laid out, and where a change of each common kind goes;",
    "- the conventions the code follows;",
    "- what is easy to break, and anything that must not be touched.",
    `Keep it under 80 lines of plain markdown. Write only what was read in the files: no guesses, and nothing about one agent in particular.${agree}`,
    "Do not commit it. When it is written, tell me what it says so I can read it first.",
  ].join("\n");
}

/**
 * Memory: the instruction files agents read when a conversation starts (CLAUDE.md,
 * AGENTS.md and the like). The page lists the ones each installed agent reads, says who
 * reads which, and lets the person write them.
 */
export function MemorySection() {
  const { projects } = useProjects();
  const [projectId, setProjectId] = useState(EVERY_PROJECT);
  const [files, setFiles] = useState<MemoryFile[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const round = useRef(0);
  const realProject = projectId === EVERY_PROJECT ? null : projectId;

  const load = useCallback(async () => {
    const mine = ++round.current;
    setLoading(true);
    setError(null);
    try {
      const got = await call("memory.list", { project_id: realProject });
      if (mine === round.current) setFiles(got.files);
    } catch (e) {
      if (mine === round.current) {
        setError(errorMessage(e));
        setFiles(null);
      }
    } finally {
      if (mine === round.current) setLoading(false);
    }
  }, [realProject]);

  useEffect(() => {
    setFiles(null);
    setOpen(null);
    void load();
  }, [load]);

  const project = projects.find((p) => p.id === projectId) ?? null;
  const [drafting, setDrafting] = useState<string | null>(null);
  // Ask the project's orchestrator, in its Main chat, to write the file; the person reads it there.
  const draft = async (f: MemoryFile) => {
    if (!project || drafting) return;
    setDrafting(f.path);
    try {
      const main = await call("projects.main", { project_id: project.id });
      upsertThread(main);
      const others = (files ?? []).filter((x) => x.scope === "project" && x.exists && x.path !== f.path).map((x) => fileName(x.path));
      await call("turns.start", { thread_id: main.id, input: [{ type: "text", text: draftRequest(fileName(f.path), f.readers, others) }] });
      navigate({ name: "thread", threadId: main.id });
    } catch (e) {
      toast.error("Couldn't ask for a draft", { description: errorMessage(e) });
    } finally {
      setDrafting(null);
    }
  };

  return (
    <section>
      <SectionTitle
        title="Memory"
        intro="What your agents are told at the start of every conversation: how the project is built, what to avoid, how you like things done. Each agent reads its own file; write the same thing in each for the agents you use. A thread already open sees a change when its agent next starts."
        action={<IconButton size="sm" label="Read the files again" icon={<RotateCw />} disabled={loading} onClick={() => void load()} />}
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select
          size="sm"
          aria-label="Project"
          value={projectId}
          onChange={setProjectId}
          options={[{ value: EVERY_PROJECT, label: "All your projects" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
        />
        <span className="text-xs text-fg-subtle">{project ? `Files in ${project.name}, and the ones for all your projects.` : "Pick a project to see its own files too."}</span>
        {loading ? <Spinner size="sm" label="Reading the files" /> : null}
      </div>

      {error ? (
        <Callout tone="danger" title="The files couldn't be listed" action={<Button size="sm" onClick={() => void load()}>Try again</Button>}>
          {error}
        </Callout>
      ) : files && files.length === 0 ? (
        <EmptyState compact icon={<BookOpenText />} title="No agent here has an instruction file" description="Install an agent, or pick a project." />
      ) : files ? (
        <ul className="flex flex-col gap-2" aria-label="Instruction files">
          {files.map((f) => (
            <li key={f.path} className="rounded-card border border-border bg-surface">
              <div className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-mono text-sm font-medium text-fg">{fileName(f.path)}</span>
                    <span className="text-xs text-fg-subtle">{SCOPE[f.scope]}</span>
                    {f.exists ? null : <Badge tone="neutral">Not written yet</Badge>}
                  </div>
                  <div className="truncate text-xs text-fg-muted" title={f.path}>
                    Read by {f.readers.join(", ")}
                  </div>
                </div>
                {project?.setup?.done && f.scope === "project" && !f.exists ? (
                  <Button size="sm" variant="primary" loading={drafting === f.path} disabled={!!drafting} title="The project's orchestrator reads the project and writes this file. You read it in the main chat before it is kept." onClick={() => void draft(f)}>
                    Draft it for me
                  </Button>
                ) : null}
                <Button size="sm" variant={open === f.path ? "ghost" : "secondary"} onClick={() => setOpen(open === f.path ? null : f.path)}>
                  {open === f.path ? "Close" : f.exists ? "Open" : "Write it"}
                </Button>
              </div>
              {open === f.path ? (
                <FileEditor
                  file={f}
                  projectId={realProject}
                  onSaved={(saved) => {
                    setFiles((all) => all?.map((x) => (x.path === saved.path ? saved : x)) ?? null);
                    setOpen(null);
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function FileEditor({ file, projectId, onSaved }: { file: MemoryFile; projectId: string | null; onSaved: (f: MemoryFile) => void }) {
  const [text, setText] = useState<string | null>(null);
  const [was, setWas] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    call("memory.read", { project_id: projectId, path: file.path }).then(
      (r) => {
        if (!live) return;
        setText(r.text);
        setWas(r.text);
      },
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [file.path, projectId]);

  const save = async () => {
    if (text === null) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await call("memory.write", { project_id: projectId, path: file.path, text });
      toast.success(saved.exists ? `${fileName(file.path)} saved` : `${fileName(file.path)} removed`);
      onSaved(saved);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border-t border-border-subtle p-3">
      <p className="mb-1.5 truncate font-mono text-2xs text-fg-subtle" title={file.path}>
        {file.path}
      </p>
      {text === null && !error ? (
        <Spinner size="sm" label="Reading the file" />
      ) : (
        <textarea
          aria-label={`Contents of ${fileName(file.path)}`}
          className="focus-ring block h-64 w-full resize-y rounded-md border border-border bg-canvas px-2 py-1.5 font-mono text-xs leading-relaxed text-fg"
          placeholder={"# Project notes for the agent\n\n- Run the tests with `npm test` before saying you are done.\n- Never edit files under vendor/."}
          value={text ?? ""}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
        />
      )}
      {error ? (
        <Callout tone="danger" className="mt-2">
          {error}
        </Callout>
      ) : null}
      <div className="mt-2 flex items-center justify-end gap-2">
        <span className="mr-auto text-2xs text-fg-subtle">
          {file.scope === "project" ? "A file in the project: commit it to share it." : file.scope === "project_private" ? "A file in the project that is meant for you alone: keep it out of commits." : "A file in the agent's own folder on this computer."}
          {text !== null && text.trim() === "" && file.exists ? " Saved empty, the file is removed." : ""}
        </span>
        <Button size="sm" variant="primary" disabled={busy || text === null || text === was} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
    </div>
  );
}
