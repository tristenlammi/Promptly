import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Boxes, ExternalLink, FolderOpen, Maximize2, Minimize2, Play, RefreshCw, Square } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";

import { apiClient } from "@/api/client";
import { Button } from "@/components/shared/Button";
import { Skeleton } from "@/components/shared/Skeleton";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { ServicesList } from "./services";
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
 *
 * **An address of its own.** Boxed like that, the app has no storage, no
 * cookies and no sign-in of its own either. Where it can, the preview is
 * shown at an origin of its own instead (``ownOrigin``):
 * ``http://<label>.localhost:<port>`` when Promptly itself is open on this
 * computer, ``https://<label>.<the preview domain>`` when an admin has set
 * one. There the app is at the root, with its own storage and cookies, and
 * the browser keeps it apart from Promptly because it is another origin. The
 * label is only an address: this page asks the server for a one-time ticket
 * and opens ``/__promptly/enter`` with it, which is what lets the browser in.
 * Promptly's own content policy lets its pages frame and call only Promptly,
 * so the frame here holds a small page of Promptly's own
 * (``/api/projects/preview-frame``, ``frameAddress``) whose policy names that
 * one preview host and which frames the preview inside itself; the ticket
 * goes to it in the address's fragment, which no server sees.
 * When that address can't be used (a phone on the home network, no preview
 * domain, a browser that blocks it), the boxed preview is shown and the pane
 * says what will not work in it.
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
  /** Its address of its own: the first label of the host, and the path the app is at there. */
  own?: { label: string; path: string } | null;
}

/** Where previews can have an address of their own, as the server tells it. */
export interface PreviewAddress {
  /** ``*.preview.example.org`` when an admin set one. */
  domain: string | null;
  /** Plain words when the server refuses the own-address mode. */
  problem: string | null;
  /** For trying an address from this browser: a label nobody has, and what this server answers to the nonce. */
  probe: { label: string; nonce: string; proof: string };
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
  address: () => apiClient.get<PreviewAddress>("/projects/preview-address").then((r) => r.data),
  /** A one-time way in to the preview's own address. Used once, within a minute. */
  ticket: (projectId: string) => apiClient.post<{ ticket: string }>(`/projects/${projectId}/preview/ticket`).then((r) => r.data.ticket),
};

/**
 * What the frame may do at an address of its own. ``allow-same-origin`` is
 * right here and only here: the page's origin is the preview's, not this
 * site's, so it gives the app its own storage and cookies and nothing of
 * Promptly's (a sandboxed frame can only undo its own sandbox when it shares
 * an origin with the page around it, and this one never does). What stays
 * out: navigating the tab around it away, and popups that shed the sandbox.
 */
export const OWN_FRAME_SANDBOX = "allow-same-origin allow-scripts allow-forms allow-popups allow-modals allow-downloads";

type Here = { protocol: string; hostname: string; port: string };

/** Whether Promptly itself is open on this computer (so ``*.localhost`` comes back here). */
export function isLocal(here: Here): boolean {
  return here.hostname === "localhost" || here.hostname === "127.0.0.1" || here.hostname === "[::1]";
}

/**
 * The origin a preview with this label has, from where this page is: under
 * ``localhost`` on this computer, under the preview domain over https. null:
 * there is none from here.
 */
export function ownOrigin(label: string, here: Here, domain: string | null): string | null {
  if (!/^pv[a-z2-7]{52}$/.test(label)) return null;
  if (isLocal(here)) return `${here.protocol}//${label}.localhost${here.port ? `:${here.port}` : ""}`;
  if (domain && /^\*\.[a-z0-9.-]+(:\d{1,5})?$/.test(domain) && here.protocol === "https:") return `https://${label}.${domain.slice(2)}`;
  return null;
}

const CANT = "This app can't save sign-ins or data in this preview.";

/** Why the preview is boxed, in plain words (what will not work, and what would lift it). */
export function whyBoxed(here: Here, address: PreviewAddress | null, tried: "unreachable" | "blocked" | "chosen" | "unknown" | null): string {
  if (tried === "chosen") return `${CANT} It is boxed because that was chosen on this browser.`;
  if (tried === "unknown") return `${CANT} Whether it could have an address of its own couldn't be worked out just now.`;
  if (address?.problem) return `${CANT} ${address.problem}`;
  if (tried === "blocked") return `${CANT} This browser would not let it keep its own address inside this page.`;
  if (isLocal(here)) return `${CANT} This browser doesn't open addresses ending in .localhost, which a preview on this computer uses.`;
  if (!address?.domain) return `${CANT} Set a preview address in Admin, Projects to lift that.`;
  if (here.protocol !== "https:") return `${CANT} Open Promptly at its https address to lift that.`;
  return `${CANT} The preview address (${address.domain}) couldn't be reached from this browser. Check it in Admin, Projects.`;
}

/**
 * The page of Promptly's own that frames (or only asks, with ``trying``) the
 * preview at this origin. This site's content policy allows framing it, and
 * its own policy names the one preview host.
 */
export function frameAddress(origin: string, trying = false): string {
  return `/api/projects/preview-frame?h=${encodeURIComponent(new URL(origin).host)}${trying ? "&try=1" : ""}`;
}

/**
 * Whether an origin under a preview address really is this Promptly: a tiny
 * well-known answer from it, compared with what the server said it would be.
 * Also fails when the name does not resolve or its certificate is not valid.
 * Asked by the small page above in a frame nobody sees (this page's own
 * policy would not let it ask another origin itself). ``trying``: an address
 * that is not saved yet.
 */
export function reaches(origin: string, probe: PreviewAddress["probe"], ms = 6000, trying = false): Promise<boolean> {
  return new Promise((resolve) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.cssText = "position:absolute;width:0;height:0;border:0;visibility:hidden";
    const heard = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.source !== frame.contentWindow) return;
      const said = e.data as { promptlyPreview?: string; nonce?: string; proof?: string | null } | null;
      if (said?.promptlyPreview === "ping" && said.nonce === probe.nonce) done(said.proof === probe.proof);
    };
    const done = (ok: boolean) => {
      clearTimeout(timer);
      window.removeEventListener("message", heard);
      frame.remove();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), ms);
    window.addEventListener("message", heard);
    frame.src = `${frameAddress(origin, trying)}#ping=${probe.nonce}`;
    document.body.appendChild(frame);
  });
}

/** Set ``promptly.preview.mode`` to ``boxed`` in this browser's storage to keep previews boxed here. */
function boxedChosen(): boolean {
  try {
    return window.localStorage.getItem("promptly.preview.mode") === "boxed";
  } catch {
    return false;
  }
}

// What this browser was found able to do, by the address tried (it does not change while the page is open).
const reached = new Map<string, Promise<boolean>>();
let frameBlocked = false;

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

/** Below this width the preview's bar shows icons only (each still named, for a screen reader and on hover). */
export const PREVIEW_BAR_NARROW = 430;

/** Whether the element is narrower than ``px`` (watched as it is resized). */
export function useNarrow(ref: RefObject<HTMLElement | null>, px: number): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setNarrow(e.contentRect.width < px));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, px]);
  return narrow;
}

/** The words beside Stop: hiding the pane doesn't end the app, Stop does. */
export const STOP_HINT = "Switching to another tab only hides the preview: the app keeps running in the sandbox. Stop ends it.";

/** The frame itself, apart from the bar around it. ``own``: the page is at an origin of its own. */
export function PreviewFrame({ src, title, own = false }: { src: string; title: string; own?: boolean }) {
  return (
    <iframe
      data-testid="preview-frame"
      title={title}
      src={src}
      sandbox={own ? OWN_FRAME_SANDBOX : FRAME_SANDBOX}
      referrerPolicy="no-referrer"
      allow=""
      className="h-full w-full border-0 bg-white"
    />
  );
}

export type StartWhat = { port: number } | { static_dir: string };

/** Where a project's preview state is kept (the pane and whoever starts one share it). */
export const previewKey = (projectId: string) => ["projects", "preview", projectId];

/**
 * Start a preview from the page: a port something listens on in the sandbox
 * (a compose service's published port is one), or a folder of pages. Opening
 * one replaces whatever was open, so this is also how the pane is switched
 * from one service to another.
 */
export function usePreviewStart(projectId: string, onStarted?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (what: StartWhat) => previewApi.start(projectId, what),
    onSuccess: (p) => {
      qc.setQueryData<PreviewState>(previewKey(projectId), (old) => ({ computer_online: true, ports: (old?.ports ?? []).filter((n) => n !== p.port), preview: p }));
      onStarted?.();
    },
    onError: (e) => toast.error(apiErrorMessage(e, "The preview couldn't be started. Try again.")),
  });
}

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
  address,
  frameSrc,
  onOpenTab,
  services,
  hidden = false,
  narrow: narrowGiven,
  widened,
  onWiden,
}: {
  /** Icons only in the bar (worked out from its own width when left out). */
  narrow?: boolean;
  /** On a wide screen: whether the pane has been widened to nearly the whole width, and the way to widen it and back. */
  widened?: boolean;
  onWiden?: () => void;
  /**
   * The pane is not on screen: the app is not kept running in a frame nobody
   * sees (its scripts, timers and live-reload socket stop). Shown again, it is
   * loaded afresh.
   */
  hidden?: boolean;
  /** A Docker project's compose services (``ServicesList``), drawn by the caller: offered where nothing runs, and behind "Services" while something does. */
  services?: ReactNode;
  /**
   * How it is shown: at an address of its own, or boxed (and why). Left out:
   * boxed, with nothing said (the address is still being worked out).
   */
  address?: { mode: "own" } | { mode: "boxed"; why: string };
  /** At an address of its own: what the frame loads (null until its way in is ready). */
  frameSrc?: string | null;
  /** At an address of its own: open it in a tab (it needs a way in of its own). */
  onOpenTab?: () => void;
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
  const [showServices, setShowServices] = useState(false);
  const bar = useRef<HTMLFormElement | null>(null);
  const measured = useNarrow(bar, PREVIEW_BAR_NARROW);
  const narrow = narrowGiven ?? measured;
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
        {services && (
          <div className="w-full max-w-sm text-left" data-testid="preview-services">
            {services}
          </div>
        )}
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
  const own = address?.mode === "own";
  const shown = own ? (frameSrc ?? null) : src;
  const tabClass = "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--hover)]";
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="preview" data-mode={preview.mode}>
      <form ref={bar} onSubmit={onGo} data-narrow={narrow ? "yes" : "no"} data-testid="preview-bar" className="flex min-w-0 shrink-0 items-center gap-1 border-b border-[var(--border)] px-1.5 py-1.5">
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
          className="h-9 w-0 min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 font-mono text-[16px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none md:text-xs"
        />
        {address && (
          <span
            data-testid="preview-address"
            data-address={address.mode}
            tabIndex={0}
            title={
              own
                ? "This preview has an address of its own, so the app's sign-ins, saved data and cookies work. It is still kept apart from Promptly. If something only works outside this page, use Open in a new tab: inside it, a browser may treat the app's cookies as another site's."
                : address.why
            }
            aria-label={own ? "Own address" : "Boxed"}
            className="shrink-0 cursor-help rounded-full border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]"
          >
            {narrow ? (own ? "Own" : "Box") : own ? "Own address" : "Boxed"}
          </span>
        )}
        {own ? (
          <button type="button" onClick={onOpenTab} aria-label="Open in a new tab" title="Open in a new tab" data-testid="preview-open" className={tabClass}>
            <ExternalLink className="h-4 w-4" />
          </button>
        ) : (
          <a href={src} target="_blank" rel="noopener noreferrer" aria-label="Open in a new tab" title="Open in a new tab" data-testid="preview-open" className={tabClass}>
            <ExternalLink className="h-4 w-4" />
          </a>
        )}
        {onWiden && (
          <button
            type="button"
            onClick={onWiden}
            aria-pressed={!!widened}
            aria-label={widened ? "Back to the panel's width" : "Widen the preview"}
            title={widened ? "Back to the panel's width" : "Widen the preview"}
            data-testid="preview-widen"
            className={tabClass}
          >
            {widened ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
        )}
        {services && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={showServices}
            aria-label="Services"
            title="Services"
            onClick={() => setShowServices((v) => !v)}
            leftIcon={<Boxes className="h-3.5 w-3.5" />}
            data-testid="preview-services-toggle"
            className="shrink-0"
          >
            {narrow ? null : "Services"}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={onStop}
          aria-label="Stop the preview"
          title={STOP_HINT}
          leftIcon={<Square className="h-3 w-3" />}
          data-testid="preview-stop"
          className="shrink-0"
        >
          {narrow ? null : "Stop"}
        </Button>
      </form>
      {services && showServices && (
        <div className="max-h-[45%] shrink-0 overflow-y-auto border-b border-[var(--border)] p-3" data-testid="preview-services">
          {services}
          <p className="mt-2 text-xs text-[var(--text-muted)]">One service is shown at a time: choosing another stops this preview and opens that one.</p>
        </div>
      )}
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
        {hidden ? (
          <div data-testid="preview-hidden" className="h-full w-full" aria-hidden />
        ) : shown ? (
          <PreviewFrame key={`${shown}#${turn}`} src={shown} own={own} title={`Preview of ${projectName}`} />
        ) : (
          <Skeleton className="h-full w-full" />
        )}
      </div>
      <div className="shrink-0 border-t border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-muted)]">
        <p>
          {showing(preview)}, on {computerName ?? "your computer"}. On your phone: open this project in Promptly there and choose Preview.
        </p>
        <p className="mt-1" data-testid="preview-stop-hint">
          {STOP_HINT}
        </p>
        {address?.mode === "boxed" && (
          <p className="mt-1" data-testid="preview-boxed-why">
            {address.why}
          </p>
        )}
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
  usesDocker = false,
  widened,
  onWiden,
}: {
  /** On a wide screen: the pane is widened to nearly the whole width, and the way to widen it and back. */
  widened?: boolean;
  onWiden?: () => void;
  /** A Docker project: its compose services are listed here, each published port one press from being shown. */
  usesDocker?: boolean;
  projectId: string;
  projectName: string;
  folderName: string;
  online: boolean;
  computerName: string | null;
  /** Whether the pane is on screen: nothing is asked of the computer while it is not. */
  active: boolean;
}) {
  const qc = useQueryClient();
  const key = previewKey(projectId);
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

  // ---- an address of its own, when this browser can reach one
  const here = window.location;
  const address = useQuery({ queryKey: ["projects", "preview-address"], queryFn: previewApi.address, enabled: active, staleTime: 5 * 60_000, retry: false });
  const own = state.data?.preview?.own ?? null;
  const origin = own && address.data && !address.data.problem ? ownOrigin(own.label, here, address.data.domain) : null;
  // Whether addresses like that come back to this Promptly, tried once with a label nobody has.
  const [can, setCan] = useState<boolean | null>(null);
  const [blocked, setBlocked] = useState(frameBlocked);
  const probe = address.data?.probe;
  const tryAt = probe && address.data && !address.data.problem ? ownOrigin(probe.label, here, address.data.domain) : null;
  useEffect(() => {
    if (!probe || !tryAt) return;
    let live = true;
    const suffix = tryAt.replace(probe.label, "*");
    if (!reached.has(suffix)) reached.set(suffix, reaches(tryAt, probe));
    void reached.get(suffix)!.then((ok) => live && setCan(ok));
    return () => {
      live = false;
    };
  }, [probe, tryAt]);
  const chosen = boxedChosen();
  const deciding = !chosen && !blocked && (address.isLoading || (tryAt !== null && can === null));
  const useOwn = !chosen && !blocked && origin !== null && can === true;
  const shownAs: { mode: "own" } | { mode: "boxed"; why: string } | undefined = deciding
    ? undefined
    : useOwn
      ? { mode: "own" }
      : { mode: "boxed", why: whyBoxed(here, address.data ?? null, chosen ? "chosen" : blocked ? "blocked" : address.isError ? "unknown" : tryAt !== null ? "unreachable" : null) };

  // Each load of the frame goes in with a ticket of its own.
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const entered = useRef(0);
  const retries = useRef(0);
  const goTo = `${own?.path ?? "/"}${path}`;
  useEffect(() => {
    setFrameSrc(null);
    // Off screen there is no frame: a way in is asked for again (each is good once) when the pane is shown.
    if (!active || !useOwn || !origin || !own) return;
    let live = true;
    previewApi
      .ticket(projectId)
      .then((ticket) => {
        if (!live) return;
        entered.current = Date.now();
        // The ticket rides in the fragment: it goes to the framing page's script and to no server on the way.
        setFrameSrc(`${frameAddress(origin)}#t=${encodeURIComponent(ticket)}&to=${encodeURIComponent(goTo)}`);
      })
      .catch(() => live && void qc.invalidateQueries({ queryKey: key }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, useOwn, origin, own?.label, own?.path, path, turn, projectId]);
  // The server's own page at that address says when it is not showing the app
  // (it says nothing else). Straight after going in, that means this browser
  // would not keep the way in inside a frame: the boxed preview is shown instead.
  useEffect(() => {
    if (!useOwn || !origin) return;
    const heard = (e: MessageEvent) => {
      // Passed on by the framing page (a page of this site's own), from the preview's address and no other.
      if (e.origin !== window.location.origin) return;
      const what = (e.data as { promptlyPreview?: string } | null)?.promptlyPreview;
      if (what === "closed") void qc.invalidateQueries({ queryKey: key });
      else if (what === "cookie" || what === "ticket") {
        // The app's own page could say this too: it only ever costs it its own address, a few times over.
        if (retries.current >= 5) return;
        const soon = Date.now() - entered.current < 20_000;
        if (what === "cookie" && soon && retries.current >= 1) {
          frameBlocked = true;
          setBlocked(true);
        } else {
          retries.current += 1;
          setTurn((n) => n + 1);
        }
      }
    };
    window.addEventListener("message", heard);
    return () => window.removeEventListener("message", heard);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useOwn, origin]);
  const openTab = () => {
    // Opened now, while the click allows it; it is sent on once its way in has come.
    const tab = window.open("", "_blank");
    if (!tab) return;
    tab.opener = null;
    previewApi
      .ticket(projectId)
      .then((ticket) => tab.location.replace(`${origin}/__promptly/enter?t=${encodeURIComponent(ticket)}&to=${encodeURIComponent(goTo)}`))
      .catch(() => {
        tab.close();
        toast.error("The preview couldn't be opened. Try again.");
      });
  };
  // A new preview starts at its front page.
  useEffect(() => {
    setTyped("/");
    setPath("");
  }, [url]);

  const start = usePreviewStart(projectId, () => setTurn((n) => n + 1));
  const shownPort = state.data?.preview?.mode === "port" ? state.data.preview.port : null;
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
      address={shownAs}
      frameSrc={frameSrc}
      onOpenTab={openTab}
      widened={widened}
      onWiden={onWiden}
      hidden={!active}
      // Asked of the computer only while the pane is on screen (it runs a command there).
      services={usesDocker && active && online ? <ServicesList projectId={projectId} current={shownPort} busy={start.isPending || stop.isPending} onPreview={(port) => start.mutate({ port })} /> : undefined}
    />
  );
}
