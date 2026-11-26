import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, FolderOpen, Play, RefreshCw, Square } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

import { apiClient } from "@/api/client";
import { Button } from "@/components/shared/Button";
import { Skeleton } from "@/components/shared/Skeleton";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { Away } from "./work";

/**
 * The Preview tab of a project: the project's app, running in its sandbox on
 * the owner's computer, shown here like a page in a browser.
 *
 * The app is somebody's code. It is served from this site's own address, so
 * it must never be able to act as Promptly. Two things see to that, and the
 * server does the first whatever this file does:
 *
 * - every answer of the preview address carries a ``sandbox`` policy with no
 *   ``allow-same-origin``: the browser gives the page no origin, so it has no
 *   cookies, no storage and no way to call Promptly as the person signed in,
 *   in this frame or in a tab of its own;
 * - the frame below is sandboxed the same way a second time.
 *
 * Because the page has no origin, this page cannot look inside the frame
 * either: the address box says where to *go*, it does not follow along as the
 * app moves between its own pages. (Watching what happens in the frame, for
 * the model's sake, is a later step. The seam for it is ``PreviewFrame``.)
 *
 * The address has a long random key in it, made when the preview starts and
 * given only to the project's owner. It works until the preview is stopped,
 * replaced, or left unused for two hours.
 */

export interface PreviewInfo {
  /** Where it is shown: a path on this server, with the key in it. */
  url: string;
  mode: "port" | "static";
  port: number | null;
  static_dir: string | null;
  listening: boolean;
  /** Whether the app Promptly started for it is still up (null: it started none). */
  running: boolean | null;
  exit: number | null;
  log: string;
  opened_at: number;
  /** The sandbox rules the server sends with every answer; the frame uses the same. */
  sandbox: string;
}

export interface PreviewState {
  computer_online: boolean;
  preview: PreviewInfo | null;
  /** Ports something is listening on in the sandbox, that could be shown. */
  ports: number[];
}

export const previewApi = {
  state: (projectId: string) => apiClient.get<PreviewState>(`/projects/${projectId}/preview`).then((r) => r.data),
  start: (projectId: string, what: { port: number } | { static_dir: string }) =>
    apiClient.post<{ preview: PreviewInfo }>(`/projects/${projectId}/preview`, what).then((r) => r.data.preview),
  stop: (projectId: string) => apiClient.delete<{ stopped: boolean }>(`/projects/${projectId}/preview`).then((r) => r.data),
};

/** What the frame may do. Never ``allow-same-origin``: with it the page would be Promptly. */
export const FRAME_SANDBOX = "allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock";

/** A path typed into the address box, as the part after the preview's own address. */
export function tidyPath(typed: string): string {
  let path = typed.trim();
  // Someone pastes a whole address from the app's own log: keep the path.
  const whole = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(\/.*)?$/i.exec(path);
  if (whole) path = whole[1] ?? "/";
  path = path.replace(/^\/+/, "");
  return path.replace(/[\s\\]/g, (c) => encodeURIComponent(c));
}

/** The words for what is being shown. */
export function showing(p: PreviewInfo): string {
  if (p.mode === "static") return p.static_dir ? `The folder ${p.static_dir}` : "The project folder, as pages";
  return `Port ${p.port} in the sandbox`;
}

/** The frame itself, apart from the bar around it. */
export function PreviewFrame({ src, title }: { src: string; title: string }) {
  return (
    <iframe
      data-testid="preview-frame"
      title={title}
      src={src}
      sandbox={FRAME_SANDBOX}
      referrerPolicy="no-referrer"
      allow=""
      className="h-full w-full border-0 bg-white"
    />
  );
}

export type StartWhat = { port: number } | { static_dir: string };

/**
 * What the Preview tab shows, given what is known. No fetching here: the
 * same view serves the tests.
 */
export function PreviewView({
  state,
  failed,
  projectName,
  folderName,
  online,
  computerName,
  busy,
  typed,
  path,
  turn,
  onTyped,
  onGo,
  onReload,
  onStart,
  onStop,
}: {
  /** null while it is being read for the first time. */
  state: PreviewState | null;
  failed?: boolean;
  projectName: string;
  folderName: string;
  online: boolean;
  computerName: string | null;
  busy: boolean;
  /** What is in the address box, and the path the frame is on. */
  typed: string;
  path: string;
  /** Goes up by one for "load it again". */
  turn: number;
  onTyped: (text: string) => void;
  onGo: (e: FormEvent) => void;
  onReload: () => void;
  onStart: (what: StartWhat) => void;
  onStop: () => void;
}) {
  const preview = state?.preview ?? null;
  if (!online && !preview) {
    return (
      <div className="flex min-w-0 flex-1 flex-col gap-3 p-3" data-testid="preview">
        <Away name={computerName} working={false} />
        <p className="text-sm text-[var(--text-muted)]">A preview shows the project running on that computer, so it needs the computer to be connected.</p>
      </div>
    );
  }
  if (!state) {
    return (
      <div className="flex min-w-0 flex-1 flex-col gap-3 p-3" data-testid="preview">
        {failed ? (
          <p role="alert" className="text-sm text-[var(--text-muted)]">
            The preview couldn't be read. It is tried again by itself.
          </p>
        ) : (
          <Skeleton className="h-40 rounded-2xl" />
        )}
      </div>
    );
  }

  if (!preview) {
    const ports = state.ports;
    return (
      <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-4 overflow-y-auto p-6 text-center" data-testid="preview" data-mode="none">
        <div className="max-w-sm">
          <p className="text-base font-medium text-[var(--text)]">Nothing is running yet.</p>
          <p className="mt-1 text-sm text-[var(--text-muted)]">Ask for a preview in the conversation, or start one:</p>
        </div>
        <div className="flex w-full max-w-sm flex-col gap-2">
          {ports.map((port) => (
            <Button key={port} variant="secondary" disabled={busy} onClick={() => onStart({ port })} leftIcon={<Play className="h-3.5 w-3.5" />} data-testid={`preview-port-${port}`}>
              Something is listening on {port}: preview it
            </Button>
          ))}
          <Button variant={ports.length ? "ghost" : "secondary"} disabled={busy} onClick={() => onStart({ static_dir: "" })} leftIcon={<FolderOpen className="h-3.5 w-3.5" />} data-testid="preview-folder">
            Serve this folder
          </Button>
        </div>
        <p className="max-w-sm text-xs text-[var(--text-muted)]">
          "Serve this folder" shows the pages in {folderName} as they are (it opens index.html). The app runs in the sandbox on {computerName ?? "your computer"}: nothing is opened on your home network.
        </p>
      </div>
    );
  }

  const src = `${preview.url}${path}`;
  const stopped = preview.running === false;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="preview" data-mode={preview.mode}>
      <form onSubmit={onGo} className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border)] px-2 py-1.5">
        <button
          type="button"
          onClick={onReload}
          aria-label="Load it again"
          title="Load it again"
          data-testid="preview-reload"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--hover)]"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
        <input
          aria-label="Path to show"
          title="Type a path and press Enter. It doesn't follow along as you click around inside the app."
          value={typed}
          onChange={(e) => onTyped(e.target.value)}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          inputMode="url"
          data-testid="preview-path"
          className="h-9 min-w-0 flex-1 basis-32 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 font-mono text-[16px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none md:text-xs"
        />
        <a
          href={src}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Open in a new tab"
          title="Open in a new tab"
          data-testid="preview-open"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--hover)]"
        >
          <ExternalLink className="h-4 w-4" />
        </a>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onStop} leftIcon={<Square className="h-3 w-3" />} data-testid="preview-stop">
          Stop
        </Button>
      </form>
      {(!online || stopped || !preview.listening) && (
        <p role="status" className="shrink-0 border-b border-[var(--border)] bg-[var(--hover)] px-3 py-1.5 text-xs text-[var(--text)]" data-testid="preview-note">
          {!online
            ? `${computerName ?? "Your computer"} is away. The preview comes back when it is connected again.`
            : stopped
              ? `The app has stopped${preview.exit !== null ? ` (exit ${preview.exit})` : ""}. Ask for it to be started again.`
              : `Nothing is answering on port ${preview.port} yet. The page shows by itself as soon as the app is up.`}
        </p>
      )}
      <div className="min-h-0 flex-1 bg-white">
        <PreviewFrame key={`${src}#${turn}`} src={src} title={`Preview of ${projectName}`} />
      </div>
      <div className="shrink-0 border-t border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-muted)]">
        <p>
          {showing(preview)}, on {computerName ?? "your computer"}. On your phone: open this project in Promptly there and choose Preview.
        </p>
        {preview.log && (
          <details className="mt-1">
            <summary className="cursor-pointer select-none">What the app printed</summary>
            <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--hover)] p-2 font-mono text-[11px] text-[var(--text)]">{preview.log}</pre>
          </details>
        )}
      </div>
    </div>
  );
}

export function PreviewPane({
  projectId,
  projectName,
  folderName,
  online,
  computerName,
  active,
}: {
  projectId: string;
  projectName: string;
  folderName: string;
  online: boolean;
  computerName: string | null;
  /** Whether the pane is on screen: nothing is asked of the computer while it is not. */
  active: boolean;
}) {
  const qc = useQueryClient();
  const key = ["projects", "preview", projectId];
  const state = useQuery({
    queryKey: key,
    queryFn: () => previewApi.state(projectId),
    enabled: active,
    // An agent may start one at any moment, and ports come and go.
    refetchInterval: (q) => (active ? (q.state.data?.preview ? 10_000 : 4_000) : false),
    retry: false,
  });
  const url = state.data?.preview?.url ?? null;
  const [typed, setTyped] = useState("/");
  const [path, setPath] = useState("");
  const [turn, setTurn] = useState(0);
  // A new preview starts at its front page.
  useEffect(() => {
    setTyped("/");
    setPath("");
  }, [url]);

  const start = useMutation({
    mutationFn: (what: StartWhat) => previewApi.start(projectId, what),
    onSuccess: (p) => {
      qc.setQueryData<PreviewState>(key, (old) => ({ computer_online: true, ports: (old?.ports ?? []).filter((n) => n !== p.port), preview: p }));
      setTurn((n) => n + 1);
    },
    onError: (e) => toast.error(apiErrorMessage(e, "The preview couldn't be started. Try again.")),
  });
  const stop = useMutation({
    mutationFn: () => previewApi.stop(projectId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: key }),
    onError: (e) => toast.error(apiErrorMessage(e, "The preview couldn't be stopped. Try again.")),
  });

  return (
    <PreviewView
      state={state.data ?? null}
      failed={state.isError}
      projectName={projectName}
      folderName={folderName}
      online={online}
      computerName={computerName}
      busy={start.isPending || stop.isPending}
      typed={typed}
      path={path}
      turn={turn}
      onTyped={setTyped}
      onGo={(e) => {
        e.preventDefault();
        const next = tidyPath(typed);
        setTyped(`/${next}`);
        setPath(next);
        setTurn((n) => n + 1);
      }}
      onReload={() => setTurn((n) => n + 1)}
      onStart={(what) => start.mutate(what)}
      onStop={() => stop.mutate()}
    />
  );
}
