import { Activity, Play } from "lucide-react";
import { useState } from "react";
import { showRightTab } from "@/app/layout";
import { Button, IconButton, Popover } from "@/components/ui";
import { requestOpen } from "@/features/preview/bus";
import { shortUrl } from "@/features/preview/url";
import { cn } from "@/lib/cn";
import { plural } from "@/lib/format";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { openExternal } from "@/lib/openExternal";
import type { RunningServer } from "@/protocol";
import { useProjects, useRunning } from "@/stores";

/** One row: a program may listen on several ports, and files the app serves itself have no program (pid 0). */
const idOf = (s: RunningServer) => `${s.pid}:${s.port}`;

/** A long command, cut for a row; the whole of it is the row's title. */
function shortCommand(command: string, max = 44): string {
  const c = command.trim().replace(/\s+/g, " ");
  return c.length > max ? `${c.slice(0, max - 1)}…` : c;
}

/**
 * The top bar's "Running" button: the servers the app's agents started that are still going,
 * with a count for the project in view. Opens to the list, where each can be opened in the
 * preview or stopped.
 */
export function RunningButton({ projectId, threadId, className }: { projectId?: string | null; threadId?: string | null; className?: string }) {
  const [open, setOpen] = useState(false);
  const { servers, stop, refresh } = useRunning();
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const { projects } = useProjects();
  /** What the engine said when a stop failed, by pid. */
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [stopping, setStopping] = useState<Record<string, boolean>>({});

  const here = projectId ? servers.filter((s) => s.project_id === projectId) : servers;
  const others = projectId ? servers.filter((s) => s.project_id !== projectId) : [];
  const count = here.length;
  const label = count > 0 ? `Running, ${plural(count, "server")}` : "Running";

  const show = (s: RunningServer) => {
    setOpen(false);
    if (threadId) {
      requestOpen(threadId, s.url);
      showRightTab("preview", { toggle: false });
    } else openExternal(s.url);
  };

  // The project's own app, started from its folder the way its setup says.
  const project = projectId ? projects.find((p) => p.id === projectId) : undefined;
  const start = async () => {
    if (!project) return;
    setStarting(true);
    setStartError(null);
    try {
      const { url } = await call("running.start", { project_id: project.id, restart: false });
      await refresh();
      setOpen(false);
      if (threadId) {
        requestOpen(threadId, url);
        showRightTab("preview", { toggle: false });
      } else openExternal(url);
    } catch (e) {
      setStartError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  };

  const end = async (s: RunningServer) => {
    setErrors(({ [idOf(s)]: _, ...rest }) => rest);
    setStopping((m) => ({ ...m, [idOf(s)]: true }));
    try {
      await stop(s.pid, s.port);
    } catch (e) {
      setErrors((m) => ({ ...m, [idOf(s)]: e instanceof Error ? e.message : "It could not be stopped." }));
    } finally {
      setStopping(({ [idOf(s)]: _, ...rest }) => rest);
    }
  };

  const row = (s: RunningServer) => {
    const project = s.project_id && s.project_id !== projectId ? projects.find((p) => p.id === s.project_id) : undefined;
    const address = shortUrl(s.url);
    return (
      <li key={`${s.pid}:${s.port}`} data-running={s.pid} className="border-t border-border py-1.5 first:border-t-0">
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 truncate font-mono text-sm text-fg">{address}</span>
              {project ? <span className="shrink-0 rounded-sm bg-subtle px-1 text-2xs text-fg-muted">{project.name}</span> : null}
            </div>
            <div className="truncate text-xs text-fg-muted" title={s.command}>
              {s.name}
              {s.command ? ` · ${shortCommand(s.command)}` : ""}
            </div>
          </div>
          <Button size="sm" aria-label={`Open ${address}`} title={threadId ? "Open it in the preview" : "Open it in your browser"} onClick={() => show(s)}>
            Open
          </Button>
          <Button size="sm" variant="outline" aria-label={`Stop ${address}`} loading={!!stopping[idOf(s)]} onClick={() => void end(s)}>
            Stop
          </Button>
        </div>
        {errors[idOf(s)] ? (
          <p role="alert" className="mt-1 text-xs text-danger-text">
            {errors[idOf(s)]}
          </p>
        ) : null}
      </li>
    );
  };

  return (
    <span className={cn("relative inline-flex", className)}>
      {count > 0 ? (
        <span
          aria-hidden
          data-running-count
          className="pointer-events-none absolute -right-0.5 -top-0.5 z-10 flex h-3 min-w-3 items-center justify-center rounded-full bg-accent px-0.5 text-[9px] font-semibold leading-none tabular-nums text-on-accent"
        >
          {count > 9 ? "9+" : count}
        </span>
      ) : null}
      <Popover open={open} onOpenChange={setOpen} align="end" className="w-96 max-w-[calc(100vw-16px)] p-3" trigger={<IconButton label={label} icon={<Activity />} />}>
      <div className="text-sm font-medium text-fg">Running now</div>
      {servers.length === 0 ? (
        <p className="mt-1 text-xs text-fg-muted">Nothing is running. Servers your agents start show up here.</p>
      ) : (
        <>
          {here.length > 0 ? (
            <ul aria-label="Running now" className="mt-1 flex flex-col">
              {here.map(row)}
            </ul>
          ) : null}
          {others.length > 0 ? (
            <>
              <div className="mt-2 text-2xs text-fg-subtle">Other projects</div>
              <ul aria-label="Other projects" className="flex flex-col">
                {others.map(row)}
              </ul>
            </>
          ) : null}
        </>
      )}
      {project?.setup?.done ? (
        <div className="mt-2 border-t border-border pt-2">
          <Button size="sm" loading={starting} onClick={() => void start()}>
            <Play />
            Run {project.name}
          </Button>
          <span className="ml-2 text-2xs text-fg-subtle">{project.setup.run_command ? "Starts it with the project's start command." : "Serves the folder's page, or set a start command in the project's setup."}</span>
          {startError ? (
            <p role="alert" className="mt-1 text-xs text-danger-text">
              {startError}
            </p>
          ) : null}
        </div>
      ) : null}
      <p className="mt-2 border-t border-border pt-2 text-2xs text-fg-subtle">These keep running until you stop them or quit the app.</p>
      </Popover>
    </span>
  );
}
