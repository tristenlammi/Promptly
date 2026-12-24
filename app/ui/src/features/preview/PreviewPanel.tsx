import { ArrowLeft, ArrowRight, ExternalLink, Globe, MousePointerClick, RotateCw, SquareTerminal } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useCurrentThreadId } from "@/app/context";
import { setLayout, showRightTab, useLayout } from "@/app/layout";
import { Button, Callout, EmptyState, IconButton, Input, SegmentedControl, Spinner } from "@/components/ui";
import { addElement } from "@/features/composer/draftStore";
import { readPicked } from "@/features/composer/elements";
import { call, inDesktopShell } from "@/lib/engine";
import { openExternal } from "@/lib/openExternal";
import { useRunning, useThread, useThreadSummary } from "@/stores";
import { answerPreview, describeCommand, takeToShow } from "./agent";
import { usePreviewBus } from "./bus";
import { useDetectedUrls } from "./useDetectedUrls";
import { back, canBack, canForward, current, emptyHistory, forward, visit, type NavHistory } from "./history";
import { useReachability } from "./probe";
import { rememberUrl, useRememberedUrl } from "./remember";
import { getShell } from "@/lib/shell";
import { COMMON_PORTS, checkPreviewUrl, isWebUrl, localUrl, shortUrl, webAddress } from "./url";
import { VIEWPORTS, fitScale, type ViewportId } from "./viewport";

/** The panel. One per thread: switching threads starts it afresh with that thread's address. */
export function PreviewPanel({ threadId }: { threadId: string | null }) {
  if (!threadId) return <EmptyState compact icon={<Globe />} title="No thread open" description="Open a thread to preview the app it is building." />;
  return <ThreadPreview key={threadId} threadId={threadId} />;
}

/**
 * The previews agents use while their thread is not on screen, or its preview is not: each a
 * panel of its own, as large as a desktop page needs, out of sight. When the person comes to a
 * thread whose agent opened something, its preview is shown.
 */
export function BehindPreviews() {
  const behind = usePreviewBus((s) => s.behind);
  const current = useCurrentThreadId();
  const layout = useLayout();
  const inView = layout.rightOpen && layout.rightTab === "preview" ? current : null;
  useEffect(() => {
    if (current && takeToShow(current)) showRightTab("preview", { toggle: false });
  }, [current]);
  return behind
    .filter((t) => t !== inView)
    .map((t) => (
      <div key={t} aria-hidden inert data-testid="behind-preview" className="pointer-events-none fixed top-0 h-[900px] w-[1296px]" style={{ left: -20000 }}>
        <ThreadPreview threadId={t} behind />
      </div>
    ));
}

/** What agents asked for and a panel has taken: one that is drawn again must not do it twice. */
const taken = new Set<string>();

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function openTerminal() {
  setLayout({ terminalOpen: true });
}

function ThreadPreview({ threadId, behind = false }: { threadId: string; behind?: boolean }) {
  const remembered = useRememberedUrl(threadId);
  const detected = useDetectedUrls(threadId);

  const [history, setHistory] = useState<NavHistory>(() => (remembered ? visit(emptyHistory, remembered) : emptyHistory));
  const [draft, setDraft] = useState(remembered ?? "");
  const [refusal, setRefusal] = useState<string | null>(null);
  /** A web address the person sent to the app's browser window from here. */
  const [onTheWeb, setOnTheWeb] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [viewport, setViewport] = useState<ViewportId>("responsive");
  const touched = useRef(!!remembered);
  const addressRef = useRef<HTMLInputElement>(null);

  // The settings may arrive after the panel: offer the remembered address then, unless the
  // person has already chosen something.
  useEffect(() => {
    if (touched.current || !remembered) return;
    touched.current = true;
    setHistory(visit(emptyHistory, remembered));
    setDraft(remembered);
  }, [remembered]);

  const url = current(history);
  const reach = useReachability(url);

  // The page is framed through the engine's own door onto that dev server, which adds the
  // element picker to it. Where there is no door (the engine could not open one), the page
  // is framed as it is and nothing can be picked.
  const devOrigin = url ? new URL(url).origin : null;
  const [door, setDoor] = useState<{ of: string; src: string; origin: string | null } | null>(null);
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    call("preview.open", { url }).then(
      (d) => !cancelled && setDoor({ of: url, src: d.url, origin: d.origin === new URL(url).origin ? null : d.origin }),
      () => !cancelled && setDoor({ of: url, src: url, origin: null }),
    );
    return () => {
      cancelled = true;
    };
  }, [url]);
  const framed = door && door.of === url ? door : null;

  const [picking, setPicking] = useState(false);
  const [pickerReady, setPickerReady] = useState(false);
  useEffect(() => {
    setPicking(false);
    setPickerReady(false);
  }, [url, nonce]);
  const canPick = !!framed?.origin && pickerReady && reach.state === "up";

  // ----- what an agent asks of this preview (it was given tools for it) -----
  // The page does the work; this carries the request to it and the answer back.
  const driver = useRef<FrameDriver | null>(null);
  const now = useRef({ url, ready: false, doorless: false, reach: reach.state });
  now.current = { url, ready: pickerReady, doorless: !!framed && !framed.origin, reach: reach.state };
  const goRef = useRef(go);
  goRef.current = go;
  const [agentDid, setAgentDid] = useState<string | null>(null);
  const asked = usePreviewBus((s) => s.agent);
  // Those who wait for the page look again whenever something here changes. (Not on a timer
  // alone: a window out of sight has its timers held back for up to a minute.)
  const waits = useRef(new Set<() => void>());
  useEffect(() => {
    for (const look of [...waits.current]) look();
  });
  const chain = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    for (const e of asked) {
      if (e.thread_id !== threadId || taken.has(e.request_id)) continue;
      taken.add(e.request_id);
      // One at a time, in the order asked.
      chain.current = chain.current.then(async () => {
        const origin = () => (now.current.url ? new URL(now.current.url).origin : "");
        const page = (text: string) => text.split("{origin}").join(origin());
        const untilReady = (ms: number) =>
          new Promise<string | null>((resolve) => {
            const done = (why: string | null) => {
              waits.current.delete(look);
              clearTimeout(timer);
              resolve(why);
            };
            const look = () => {
              if (now.current.doorless) done("The preview could not be opened in a way the tools can use (the engine's door for it did not open).");
              else if (now.current.ready && driver.current) done(null);
            };
            const timer = setTimeout(
              () =>
                done(
                  now.current.reach === "down"
                    ? "Nothing is answering at that address. Start the dev server first, and give it a moment."
                    : "The page did not finish loading in time.",
                ),
              ms,
            );
            waits.current.add(look);
            look();
          });
        try {
          const c = e.command;
          if (c.op === "open") {
            const check = checkPreviewUrl(c.url);
            if (!check.ok) return answerPreview(e.request_id, false, check.reason);
            if (c.size) setViewport(c.size === "fit" ? "responsive" : (c.size as ViewportId));
            now.current.ready = false;
            goRef.current(check.url);
            // The frame is made again for the new address; wait for its page to say it is there.
            await new Promise((r) => setTimeout(r, 300));
            const late = await untilReady(20_000);
            if (late) return answerPreview(e.request_id, false, late);
          } else if (!now.current.url || !now.current.ready || !driver.current) {
            return answerPreview(e.request_id, false, "Nothing is open in the preview yet. Use preview_open with the address of the dev server first.");
          }
          if (c.op === "back") return answerPreview(e.request_id, false, "The preview has no tool for going back.");
          const op = c.op === "open" ? "snapshot" : c.op;
          const args =
            c.op === "click" || (c.op === "screenshot" && c.target)
              ? { target: c.target }
              : c.op === "type"
                ? { target: c.target, text: c.text, submit: c.submit }
                : {};
          const framedPage = driver.current!;
          const seen = c.op === "screenshot" && !behind ? await asSeen(framedPage, c.target) : null;
          const done = seen ?? (await framedPage.drive(op, args));
          setAgentDid(describeCommand(c));
          answerPreview(e.request_id, done.ok, page(done.text));
        } catch (err) {
          answerPreview(e.request_id, false, err instanceof Error ? err.message : "The preview could not do that.");
        }
      });
    }
    // The commands for this thread are taken once each; `go` and the page's state are read
    // through refs, so nothing else restarts this.
  }, [asked, threadId, behind]);
  const pickNonce = usePreviewBus((s) => s.pickNonce);
  const pickSeen = useRef(pickNonce);
  useEffect(() => {
    if (pickNonce === pickSeen.current) return;
    pickSeen.current = pickNonce;
    if (behind) return;
    if (canPick) setPicking((p) => !p);
  }, [pickNonce, canPick, behind]);
  // Esc stops picking from the app's side too (inside the page, the picker hears it itself).
  useEffect(() => {
    if (!picking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPicking(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picking]);

  function go(raw: string) {
    touched.current = true;
    const check = checkPreviewUrl(raw);
    if (!check.ok) {
      // An address on the web goes to the app's browser window, where the desktop app has one.
      const web = webAddress(raw);
      const browser = getShell()?.browser;
      if (web && browser) {
        setRefusal(null);
        setOnTheWeb(web);
        browser.open(web).then(
          () => void browser.show(),
          (why: unknown) => {
            setOnTheWeb(null);
            setRefusal(typeof why === "string" ? why : "The browser could not open that address.");
          },
        );
        return;
      }
      setOnTheWeb(null);
      setRefusal(check.reason);
      return;
    }
    setOnTheWeb(null);
    setRefusal(null);
    setDraft(check.url);
    setHistory((h) => visit(h, check.url));
    rememberUrl(threadId, check.url);
    if (check.url === url) reload();
  }

  function reload() {
    setNonce((n) => n + 1);
    if (reach.state === "down") reach.retry();
  }

  function step(next: NavHistory) {
    setHistory(next);
    setRefusal(null);
    const u = current(next);
    if (u) {
      setDraft(u);
      rememberUrl(threadId, u);
    }
  }

  // Commands ("Preview: open address…", "Preview: reload") reach the panel through the bus.
  const focusNonce = usePreviewBus((s) => s.focusNonce);
  const reloadNonce = usePreviewBus((s) => s.reloadNonce);
  const focusSeen = useRef(0);
  const reloadSeen = useRef(reloadNonce);
  useEffect(() => {
    if (focusNonce === focusSeen.current) return;
    focusSeen.current = focusNonce;
    addressRef.current?.focus();
    addressRef.current?.select();
  }, [focusNonce]);
  useEffect(() => {
    if (reloadNonce === reloadSeen.current) return;
    reloadSeen.current = reloadNonce;
    setNonce((n) => n + 1);
    if (url) reach.retry();
    // `reach.retry` is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadNonce]);

  // An address asked for from elsewhere in the app (a running server's "Open"), taken once.
  const wanted = usePreviewBus((s) => s.open);
  useEffect(() => {
    if (behind || !wanted || wanted.threadId !== threadId) return;
    usePreviewBus.setState({ open: null });
    goRef.current(wanted.url);
  }, [wanted, threadId, behind]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    go(draft);
  };

  // With nothing chosen yet the empty state already lists them.
  // Nor is the dev server being shown offered again because another of its pages is open.
  const others = url ? detected.filter((d) => d !== url && originOf(d) !== devOrigin) : [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b border-border-subtle p-1.5">
        <IconButton size="sm" label="Back" icon={<ArrowLeft />} disabled={!canBack(history)} onClick={() => step(back(history))} />
        <IconButton size="sm" label="Forward" icon={<ArrowRight />} disabled={!canForward(history)} onClick={() => step(forward(history))} />
        <IconButton size="sm" label="Reload" icon={<RotateCw />} disabled={!url} onClick={reload} />
        <form className="min-w-0 flex-1" onSubmit={onSubmit}>
          <Input
            ref={addressRef}
            size="sm"
            aria-label="Address"
            placeholder="http://localhost:5173"
            spellCheck={false}
            autoComplete="off"
            value={draft}
            invalid={!!refusal}
            aria-describedby={refusal ? "preview-refusal" : undefined}
            onChange={(e) => {
              setDraft(e.target.value);
              if (refusal) setRefusal(null);
            }}
          />
        </form>
        <IconButton
          size="sm"
          label={
            picking
              ? "Stop picking (Esc)"
              : canPick
                ? "Pick an element to tell the agent about"
                : url && framed && !framed.origin
                  ? "Picking an element needs the engine's preview door, which could not be opened"
                  : "Pick an element (when the page has loaded)"
          }
          icon={<MousePointerClick />}
          aria-pressed={picking}
          className={picking ? "bg-accent-soft text-accent-text" : undefined}
          disabled={!canPick}
          onClick={() => setPicking((p) => !p)}
        />
        <IconButton
          size="sm"
          label="Open in browser"
          icon={<ExternalLink />}
          disabled={!url}
          onClick={() => url && openExternal(url)}
        />
      </div>

      {refusal ? (
        <div id="preview-refusal" className="border-b border-border-subtle p-1.5">
          <Callout
            tone="warning"
            action={
              isWebUrl(draft) ? (
                <Button size="sm" variant="outline" onClick={() => openExternal(draft.trim())}>
                  Open in browser
                </Button>
              ) : undefined
            }
          >
            {refusal}
          </Callout>
        </div>
      ) : null}

      {onTheWeb ? (
        <div className="border-b border-border-subtle p-1.5">
          <Callout
            tone="info"
            action={
              <Button size="sm" variant="outline" onClick={() => void getShell()?.browser?.show()}>
                Show the browser
              </Button>
            }
          >
            <span className="font-mono">{shortUrl(onTheWeb).replace(/^https:\/\//, "")}</span> is open in the app's browser window. This panel shows the app you are building.
          </Callout>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle px-2 py-1">
        <SegmentedControl<ViewportId>
          size="sm"
          aria-label="Screen size"
          value={viewport}
          onChange={setViewport}
          segments={VIEWPORTS.map((v) => ({ value: v.id, label: v.label }))}
        />
        {others.slice(0, 2).map((d) => (
          <button
            key={d}
            type="button"
            onClick={() => go(d)}
            className="focus-ring inline-flex h-5 items-center gap-1 rounded-full border border-accent-border bg-accent-soft px-2 text-xs text-accent-text hover:brightness-95"
          >
            Detected: {shortUrl(d)}
          </button>
        ))}
      </div>

      <div className="relative min-h-0 flex-1">
        {!url ? (
          <NothingChosen threadId={threadId} onPick={go} detected={detected} />
        ) : reach.state === "checking" ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-fg-muted">
            <Spinner size="sm" label="Looking for your app" /> Looking for your app…
          </div>
        ) : reach.state === "down" ? (
          <NotAnswering url={url} giveUp={reach.giveUp} onRetry={reach.retry} onPick={go} detected={detected} />
        ) : !framed ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-fg-muted">
            <Spinner size="sm" label="Opening the page" /> Opening the page…
          </div>
        ) : (
          <Frame
            key={`${url}|${nonce}`}
            url={url}
            src={framed.src}
            doorOrigin={framed.origin}
            viewport={viewport}
            picking={picking}
            driver={driver}
            agentDid={agentDid}
            onReady={(page) => {
              setPickerReady(true);
              // A link followed inside the page: the address shows where the page is now,
              // unless the person is typing one.
              if (!devOrigin || !page?.startsWith("/") || document.activeElement === addressRef.current) return;
              const now = devOrigin + page;
              if (checkPreviewUrl(now).ok && now !== url) {
                setDraft(now);
                rememberUrl(threadId, now);
              }
            }}
            onCancelled={() => setPicking(false)}
            onPicked={(raw) => {
              setPicking(false);
              const element = devOrigin ? readPicked(raw, devOrigin) : null;
              if (!element) return;
              addElement(threadId, element);
              // The person says what they want done with it next.
              document.querySelector<HTMLTextAreaElement>("[data-thread-main] textarea[aria-label='Message']")?.focus();
            }}
          />
        )}
      </div>
    </div>
  );
}

function Chips({ onPick, detected }: { onPick: (url: string) => void; detected: string[] }) {
  return (
    <div className="flex flex-wrap justify-center gap-1.5" role="group" aria-label="Addresses to try">
      {detected.map((d) => (
        <button
          key={d}
          type="button"
          onClick={() => onPick(d)}
          className="focus-ring h-6 rounded-full border border-accent-border bg-accent-soft px-2.5 text-xs text-accent-text hover:brightness-95"
        >
          Detected: {shortUrl(d)}
        </button>
      ))}
      {COMMON_PORTS.map((p) => (
        <button
          key={p}
          type="button"
          onClick={() => onPick(localUrl(p))}
          className="focus-ring h-6 rounded-full border border-border bg-surface px-2.5 text-xs text-fg-muted hover:bg-hover hover:text-fg"
        >
          localhost:{p}
        </button>
      ))}
    </div>
  );
}

function TerminalButton() {
  return (
    <Button size="sm" variant="outline" icon={<SquareTerminal />} onClick={openTerminal}>
      Open terminal
    </Button>
  );
}

/** The servers the app's agents left running for this thread's project, to open with a click. */
function RunningNow({ threadId, onPick }: { threadId: string; onPick: (url: string) => void }) {
  const detail = useThread(threadId);
  const summary = useThreadSummary(threadId);
  const projectId = detail?.project_id ?? summary?.project_id ?? null;
  const { servers } = useRunning();
  const mine = projectId ? servers.filter((s) => s.project_id === projectId) : [];
  if (mine.length === 0) return null;
  return (
    <div className="flex flex-col items-center gap-1.5" role="group" aria-label="Running now">
      <span className="text-xs text-fg-muted">Running now</span>
      <div className="flex flex-wrap justify-center gap-1.5">
        {mine.map((s) => (
          <button
            key={s.pid}
            type="button"
            title={s.command}
            aria-label={`Open ${shortUrl(s.url)}, running now`}
            onClick={() => onPick(s.url)}
            className="focus-ring inline-flex h-6 items-center gap-1.5 rounded-full border border-accent-border bg-accent-soft px-2.5 text-xs text-accent-text hover:brightness-95"
          >
            <span aria-hidden className="size-1.5 rounded-full bg-accent" />
            <span className="font-mono">{shortUrl(s.url)}</span>
            <span className="text-fg-muted">{s.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function NothingChosen({ threadId, onPick, detected }: { threadId: string; onPick: (url: string) => void; detected: string[] }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 overflow-auto p-4">
      <EmptyState
        compact
        icon={<Globe />}
        title="Preview the app being built"
        description="Start your dev server in the terminal, then open its address here."
        action={<TerminalButton />}
      />
      <RunningNow threadId={threadId} onPick={onPick} />
      <Chips onPick={onPick} detected={detected} />
    </div>
  );
}

function NotAnswering({
  url,
  giveUp,
  onRetry,
  onPick,
  detected,
}: {
  url: string;
  giveUp: boolean;
  onRetry: () => void;
  onPick: (url: string) => void;
  detected: string[];
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 overflow-auto p-4">
      <EmptyState
        compact
        icon={<Globe />}
        title="Nothing is answering on that address yet"
        description={
          <>
            <span className="font-mono">{shortUrl(url)}</span>
            <br />
            {giveUp ? "Stopped looking after a minute. Start your dev server, then retry." : "Looking again every 2 seconds. Start your dev server in the terminal."}
          </>
        }
        action={
          <>
            <Button size="sm" variant="primary" icon={<RotateCw />} onClick={onRetry}>
              Retry
            </Button>
            <TerminalButton />
          </>
        }
      />
      <Chips onPick={onPick} detected={detected} />
    </div>
  );
}

const PICKER = "promptly-picker";
/** What the framed page may do. */
const MAY = "allow-scripts allow-forms allow-same-origin";
/** How long the page has to do one thing an agent asked. */
const DRIVE_WAIT_MS = 15_000;
const DRIVE_TEXT_LIMIT = 60_000;

interface DriveResult {
  ok: boolean;
  text: string;
}

/** How the panel asks the framed page to do something for an agent. */
export interface FrameDriver {
  drive: (op: string, args: Record<string, unknown>) => Promise<DriveResult>;
  /** Where the framed page is in the window, how much it is shrunk, and the part in view. */
  place: () => { left: number; top: number; scale: number; seen: Box } | null;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The page (or one thing on it) exactly as the person sees it: a picture of that part of the
 * window, which the desktop app can take. `null` when it cannot be had that way, for instance
 * because part of it is out of view; the page then draws itself.
 */
async function asSeen(driver: FrameDriver, target: string | null): Promise<DriveResult | null> {
  const capture = getShell()?.capture;
  if (!capture || document.visibilityState !== "visible") return null;
  let of = null as { x: number; y: number; width: number; height: number } | null;
  if (target) {
    const r = await driver.drive("place", { target });
    if (!r.ok) return r;
    try {
      of = JSON.parse(r.text) as typeof of;
    } catch {
      return null;
    }
  }
  const at = driver.place();
  if (!at) return null;
  const box: Box = of
    ? { left: at.left + of.x * at.scale, top: at.top + of.y * at.scale, right: at.left + (of.x + of.width) * at.scale, bottom: at.top + (of.y + of.height) * at.scale }
    : at.seen;
  const room = 1;
  if (box.left < at.seen.left - room || box.top < at.seen.top - room || box.right > at.seen.right + room || box.bottom > at.seen.bottom + room) return null;
  // One thing on the page is small: twice its size shows its details.
  const larger = of && of.width <= 800 && of.height <= 800 ? 2 : 1;
  try {
    return { ok: true, text: await capture(box.left, box.top, box.right - box.left, box.bottom - box.top, larger / at.scale) };
  } catch {
    return null;
  }
}

function Frame({
  url,
  src,
  doorOrigin,
  viewport,
  picking,
  driver,
  agentDid,
  onReady,
  onPicked,
  onCancelled,
}: {
  url: string;
  /** What is framed: the page through the engine's door, or the page itself. */
  src: string;
  /** The door's origin: only messages from it, and from this frame, are the picker's. */
  doorOrigin: string | null;
  viewport: ViewportId;
  picking: boolean;
  /** Filled with the way to ask the page to do something, while the page can. */
  driver: { current: FrameDriver | null };
  /** The last thing an agent did here, to say so under the page. */
  agentDid: string | null;
  /** The page's picker is there; `page` is the path the page is on now. */
  onReady: (page?: string) => void;
  onPicked: (element: unknown) => void;
  onCancelled: () => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const handlers = useRef({ onReady, onPicked, onCancelled });
  handlers.current = { onReady, onPicked, onCancelled };
  const pickingRef = useRef(picking);
  pickingRef.current = picking;

  useEffect(() => {
    if (!doorOrigin) return;
    const tell = (command: string) => frameRef.current?.contentWindow?.postMessage({ source: PICKER, command }, doorOrigin);
    // What the page was asked to do for an agent and has not answered yet.
    const waiting = new Map<string, { op: string; done: (r: DriveResult) => void }>();
    let serial = 0;
    const ask = (op: string, args: Record<string, unknown>, done: (r: DriveResult) => void) => {
      const id = `d${++serial}`;
      waiting.set(id, { op, done });
      frameRef.current?.contentWindow?.postMessage({ source: PICKER, command: "drive", id, op, args }, doorOrigin);
      return id;
    };
    driver.current = {
      drive: (op, args) =>
        new Promise<DriveResult>((resolve) => {
          const id = ask(op, args, resolve);
          setTimeout(() => {
            if (waiting.delete(id)) resolve({ ok: false, text: "The page did not answer in time." });
          }, DRIVE_WAIT_MS);
        }),
      place: () => {
        const frame = frameRef.current;
        const area = areaRef.current?.getBoundingClientRect();
        if (!frame?.offsetWidth || !area) return null;
        const r = frame.getBoundingClientRect();
        const scale = r.width / frame.offsetWidth;
        // Inside its border.
        const left = r.left + frame.clientLeft * scale;
        const top = r.top + frame.clientTop * scale;
        const seen = {
          left: Math.max(left, area.left, 0),
          top: Math.max(top, area.top, 0),
          right: Math.min(left + frame.clientWidth * scale, area.right, window.innerWidth),
          bottom: Math.min(top + frame.clientHeight * scale, area.bottom, window.innerHeight),
        };
        return seen.right - seen.left >= 1 && seen.bottom - seen.top >= 1 ? { left, top, scale, seen } : null;
      },
    };
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== doorOrigin || e.source !== frameRef.current?.contentWindow) return;
      const data = e.data as { source?: unknown; event?: unknown; element?: unknown; page?: unknown; id?: unknown; ok?: unknown; text?: unknown } | null;
      if (!data || data.source !== PICKER) return;
      if (data.event === "drove" && typeof data.id === "string") {
        const w = waiting.get(data.id);
        if (w) {
          waiting.delete(data.id);
          w.done({ ok: data.ok === true, text: typeof data.text === "string" ? data.text.slice(0, DRIVE_TEXT_LIMIT) : "" });
        }
        return;
      }
      if (data.event === "ready") {
        // A click or a sent form took the page to a new one before it could answer: the
        // new page says what it holds instead.
        for (const [id, w] of [...waiting]) {
          if (w.op === "snapshot" || w.op === "console") continue;
          waiting.delete(id);
          ask("snapshot", {}, (r) => w.done({ ok: r.ok, text: r.ok ? `That took the page to a new one.\n\n${r.text}` : r.text }));
        }
        handlers.current.onReady(typeof data.page === "string" ? data.page.slice(0, 2000) : undefined);
        // A page the person moved to while picking takes up the picking.
        if (pickingRef.current) tell("start");
      } else if (data.event === "picked") handlers.current.onPicked(data.element);
      else if (data.event === "cancelled") handlers.current.onCancelled();
    };
    window.addEventListener("message", onMessage);
    // The page may have loaded before this was listening.
    tell("hello");
    return () => {
      window.removeEventListener("message", onMessage);
      driver.current = null;
      for (const w of waiting.values()) w.done({ ok: false, text: "The preview was closed or moved to another page." });
      waiting.clear();
    };
    // `driver` is a ref the panel owns.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doorOrigin]);

  useEffect(() => {
    if (!doorOrigin) return;
    frameRef.current?.contentWindow?.postMessage({ source: PICKER, command: picking ? "start" : "stop" }, doorOrigin);
  }, [picking, doorOrigin]);

  const areaRef = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const measure = () => setArea({ w: Math.round(el.clientWidth), h: Math.round(el.clientHeight) });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const preset = VIEWPORTS.find((v) => v.id === viewport);
  const fixed = preset?.width && preset.height ? { w: preset.width, h: preset.height } : null;
  const scale = fixed ? fitScale(fixed.w, area.w - 16) : 1;
  const size = fixed ? `${fixed.w} × ${fixed.h}${scale < 1 ? ` · ${Math.round(scale * 100)}%` : ""}` : area.w ? `${area.w} × ${area.h}` : "";
  const desktopShell = inDesktopShell();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={areaRef} className="min-h-0 flex-1 overflow-auto bg-subtle">
        {fixed ? (
          <div className="mx-auto my-2 shrink-0" style={{ width: fixed.w * scale, height: fixed.h * scale }}>
            <iframe
              ref={frameRef}
              title={`Preview of ${shortUrl(url)}`}
              src={src}
              sandbox={MAY}
              allow="clipboard-write; fullscreen"
              referrerPolicy="no-referrer"
              className="block border border-border"
              // A page expects a white canvas whatever the app's theme is.
              style={{ width: fixed.w, height: fixed.h, transform: `scale(${scale})`, transformOrigin: "top left", background: "#fff" }}
            />
          </div>
        ) : (
          <iframe
            ref={frameRef}
            title={`Preview of ${shortUrl(url)}`}
            src={src}
            sandbox={MAY}
            allow="clipboard-write; fullscreen"
            referrerPolicy="no-referrer"
            className="block size-full border-0"
            style={{ background: "#fff" }}
          />
        )}
      </div>
      <div className="flex items-center gap-2 border-t border-border-subtle px-2 py-1 text-xs text-fg-subtle">
        <span className="font-mono" aria-live="polite" data-testid="preview-size">
          {size}
        </span>
        {picking ? <span className="text-accent-text">Click an element in the page. Esc to stop.</span> : null}
        {agentDid && !picking ? (
          <span className="truncate text-accent-text" role="status" title="The agent was given tools for this preview. Turn them off in Settings, General.">
            The agent {agentDid}
          </span>
        ) : null}
        {desktopShell ? (
          <span className="ml-auto truncate" title="The desktop app's security policy has to allow framing local addresses, and the page itself must allow being framed.">
            Blank? Open it in your browser.
          </span>
        ) : null}
      </div>
    </div>
  );
}
